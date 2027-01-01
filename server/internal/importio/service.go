package importio

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
)

// ErrNotFound is returned when an account does not belong to the wallet.
var ErrNotFound = errors.New("importio: account not found in wallet")

// reconcileWindowDays bounds how far a settled row's purchase date may be from a
// pending import's date to be treated as the same movement.
const reconcileWindowDays = 4

// bankReconcileWindowDays bounds how far a bank-sync row's date may be from an
// existing manual/schedule-posted transaction to be treated as the same movement.
// Wider than reconcileWindowDays because hand-entered dates are often approximate.
const bankReconcileWindowDays = 7

// refInfo is an existing imported transaction's id, status and own import ref,
// keyed by an import ref, used to settle a still-pending bank import up to its
// booked form.
type refInfo struct {
	ID     int64
	Status int
	Ref    string
}

// Service previews and commits imports (CSV/QIF/OFX) and exports account data.
type Service struct {
	db    *sql.DB
	q     *db.Queries
	txn   *transaction.Service
	rules *assignment.Service
	accts *account.Service
}

// NewService builds a CSV import/export Service backed by the write pool and the
// transaction, assignment and account services it composes.
func NewService(write *sql.DB, txn *transaction.Service, rules *assignment.Service, accts *account.Service) *Service {
	return &Service{db: write, q: db.New(write), txn: txn, rules: rules, accts: accts}
}

// PreviewRequest configures a preview.
type PreviewRequest struct {
	AccountID    int64
	Content      string
	Dialect      Dialect
	Delimiter    string
	HasHeader    bool
	DateFormat   string
	DecimalChar  string
	Mapping      map[string]int
	InvertAmount bool
	ApplyRules   bool
}

// PreviewRow is a parsed-and-resolved row shown in the wizard. Include defaults
// false for duplicates and parse errors so they are flagged, never silently
// imported.
type PreviewRow struct {
	Line        int      `json:"line"`
	Include     bool     `json:"include"`
	Duplicate   bool     `json:"duplicate"`
	RuleApplied bool     `json:"ruleApplied"`
	Error       string   `json:"error,omitempty"`
	Date        string   `json:"date"`
	Amount      int64    `json:"amount"`
	PaymentMode int      `json:"paymentMode"`
	Info        string   `json:"info"`
	Payee       string   `json:"payee"`
	Memo        string   `json:"memo"`
	Category    string   `json:"category"`
	Tags        []string `json:"tags"`
	Status      int      `json:"status"`
	ImportRef   string   `json:"importRef,omitempty"`
	Pending     bool     `json:"-"` // see Row
	// Match classifies a reconciliation outcome: "" (a plain new/duplicate row),
	// "update" (this settled row is the posted form of the pending txn MatchID —
	// it will update it, not add a duplicate), or "ambiguous" (several possible
	// pending matches — imported as new, not merged).
	Match   string `json:"match,omitempty"`
	MatchID int64  `json:"matchId,omitempty"`
	// Candidates lists the possible pending matches when Match is "ambiguous", so
	// the user can pick one to merge into (or keep the row as new).
	Candidates []MatchCandidate `json:"candidates,omitempty"`
}

// MatchCandidate is a pending transaction an ambiguous settled row might settle.
type MatchCandidate struct {
	ID   int64  `json:"id"`
	Date string `json:"date"`
	Memo string `json:"memo"`
}

// Preview is the wizard's preview payload.
type Preview struct {
	Columns []string     `json:"columns"`
	Rows    []PreviewRow `json:"rows"`
	// Sample is a generic file's first data row, beside its columns (#709).
	Sample []string `json:"sample,omitempty"`
	// Remembered is the wallet's mapping for files with these columns.
	Remembered *CSVMapping `json:"remembered,omitempty"`
}

// Preview parses the CSV, rescales amounts to the account currency, flags
// duplicates against existing transactions and (optionally) applies import
// rules. A generic file with no mapping yet returns only the detected columns.
func (s *Service) Preview(ctx context.Context, walletID int64, req PreviewRequest) (Preview, error) {
	if ok, err := s.txn.AccountInWallet(ctx, walletID, req.AccountID); err != nil {
		return Preview{}, err
	} else if !ok {
		return Preview{}, ErrNotFound
	}

	delimiter := req.Delimiter
	if req.Dialect == DialectHomeBank {
		delimiter = ";"
	} else if delimiter == "" {
		delimiter = ","
	}
	columns, err := detectColumns(req.Content, delimiter, req.HasHeader)
	if err != nil {
		return Preview{}, err
	}
	// Generic file without a mapping: hand back the columns so the UI can map,
	// with the first row and the mapping remembered for them.
	if req.Dialect == DialectGeneric && len(req.Mapping) == 0 {
		out := Preview{Columns: columns, Rows: []PreviewRow{}, Sample: []string{}}
		if _, rows, err := Sample(req.Content, delimiter, req.HasHeader, 1); err == nil && len(rows) > 0 {
			out.Sample = rows[0]
		}
		if req.HasHeader {
			if out.Remembered, err = s.RememberedMapping(ctx, walletID, columns); err != nil {
				return Preview{}, err
			}
		}
		return out, nil
	}

	acc, err := s.accts.Get(ctx, req.AccountID)
	if err != nil {
		return Preview{}, err
	}
	frac := acc.CurrencyFracDigits

	rows, err := Parse(req.Content, ParseOptions{
		Dialect: req.Dialect, Delimiter: req.Delimiter, HasHeader: req.HasHeader,
		DateFormat: req.DateFormat, DecimalChar: req.DecimalChar, Mapping: req.Mapping,
		InvertAmount: req.InvertAmount,
	})
	if err != nil {
		return Preview{}, err
	}

	out, err := s.processRows(ctx, walletID, req.AccountID, frac, rows, req.ApplyRules, false)
	if err != nil {
		return Preview{}, err
	}
	return Preview{Columns: columns, Rows: out}, nil
}

// PreviewParsed runs the shared preview pipeline (rescale, duplicate flagging,
// import-rule application) over rows produced by a non-CSV parser (QIF/OFX).
// reconcileExisting enables bank-sync reconciliation: matching an incoming row
// against an existing manual/schedule-posted transaction (by amount + date
// window) and settling a previously-imported pending row up to its booked form,
// instead of only the exact-ref / same-date duplicate check used for file
// imports. File imports pass false so their behaviour is unchanged.
func (s *Service) PreviewParsed(ctx context.Context, walletID, accountID int64, rows []Row, applyRules, reconcileExisting bool) (Preview, error) {
	if ok, err := s.txn.AccountInWallet(ctx, walletID, accountID); err != nil {
		return Preview{}, err
	} else if !ok {
		return Preview{}, ErrNotFound
	}
	acc, err := s.accts.Get(ctx, accountID)
	if err != nil {
		return Preview{}, err
	}
	out, err := s.processRows(ctx, walletID, accountID, acc.CurrencyFracDigits, rows, applyRules, reconcileExisting)
	if err != nil {
		return Preview{}, err
	}
	return Preview{Columns: []string{}, Rows: out}, nil
}

// processRows is the shared core: it rescales amounts to the account currency,
// applies on-import rules, and flags duplicates — by OFX FITID (against already
// imported refs and earlier rows in this batch) when present, otherwise by
// date+amount. Duplicates and parse errors are excluded by default but never
// dropped.
func (s *Service) processRows(ctx context.Context, walletID, accountID int64, frac int, rows []Row, applyRules, reconcileExisting bool) ([]PreviewRow, error) {
	var idToPayee, idToCat map[int64]string
	var importRules []assignment.Rule
	if applyRules {
		var err error
		if importRules, err = s.rules.ImportRules(ctx, walletID); err != nil {
			return nil, err
		}
		if idToPayee, err = s.payeeNames(ctx, walletID); err != nil {
			return nil, err
		}
		if idToCat, _, err = s.categoryNames(ctx, walletID); err != nil {
			return nil, err
		}
	}

	// refSeen flags refs already imported (for exact-ref dedup); refMeta adds the
	// existing transaction's id + status, used only when reconciling bank rows to
	// settle a still-pending import up to its booked form.
	refSeen := map[string]bool{}
	refMeta := map[string]refInfo{}
	unbooked := map[string]bool{} // the refs the bank last gave as pending
	if reconcileExisting {
		refs, err := s.q.ListPendingImportRefs(ctx, accountID)
		if err != nil {
			return nil, err
		}
		for _, r := range refs {
			unbooked[r] = true
		}
		metas, err := s.q.ListImportRefMetaForAccount(ctx, accountID)
		if err != nil {
			return nil, err
		}
		for _, m := range metas {
			refSeen[m.ImportRef] = true
			refMeta[m.ImportRef] = refInfo{ID: m.ID, Status: int(m.Status), Ref: m.ImportRef}
		}
	} else {
		existingRefs, err := s.q.ListImportRefsForAccount(ctx, accountID)
		if err != nil {
			return nil, err
		}
		for _, r := range existingRefs {
			refSeen[r] = true
		}
	}
	// A ref a merge took off a row (#786) stays imported: its row lives on in
	// the one it was merged into, which the bank's booked row settles.
	merged, err := s.q.ListMergedImportRefs(ctx, accountID)
	if err != nil {
		return nil, err
	}
	for _, m := range merged {
		refSeen[m.ImportRef] = true
		if _, ok := refMeta[m.ImportRef]; !ok && reconcileExisting && m.TransactionID.Valid {
			refMeta[m.ImportRef] = refInfo{ID: m.TransactionID.Int64, Status: int(m.Status), Ref: m.OwnRef}
		}
	}
	matchedIDs := map[int64]bool{} // existing txns already claimed by an earlier row this batch

	out := make([]PreviewRow, 0, len(rows))
	for _, r := range rows {
		pr := PreviewRow{
			Line: r.Line, Date: r.Date, PaymentMode: r.PaymentMode, Info: r.Info,
			Payee: r.Payee, Memo: r.Memo, Category: r.Category, Tags: r.Tags, Status: r.Status,
			ImportRef: r.FITID, Pending: r.Pending,
		}
		// A row without tags is an empty list, never null: the contract says
		// array, and the wizard's tag field reads it as one. A null there took
		// the whole page down (every format sends rows without tags).
		if pr.Tags == nil {
			pr.Tags = []string{}
		}
		if r.Err != "" {
			pr.Error = r.Err
			out = append(out, pr)
			continue
		}
		pr.Amount = RescaleAmount(r.Amount, frac)

		if applyRules {
			subj := assignment.Subject{Memo: r.Memo, Payee: r.Payee, Tags: pr.Tags, AccountID: accountID}
			if res, ok := assignment.MatchRow(importRules, subj); ok {
				pr.RuleApplied = true
				if res.PayeeID != nil {
					if n, ok := idToPayee[*res.PayeeID]; ok {
						pr.Payee = n
					}
				}
				if res.CategoryID != nil {
					if n, ok := idToCat[*res.CategoryID]; ok {
						pr.Category = n
					}
				}
				if res.PaymentMode != nil {
					pr.PaymentMode = *res.PaymentMode
				}
				if res.Info != nil {
					pr.Info = *res.Info
				}
				pr.Tags = assignment.AddTags(pr.Tags, res.Tags)
			}
		}

		// Exact re-import of the same row (by import ref).
		if r.FITID != "" {
			if refSeen[r.FITID] {
				// When reconciling bank rows, a still-pending import that now arrives
				// booked is settled up to its booked form instead of being dropped as
				// a duplicate. What counts is what the bank last said of it, not its
				// status, which a person can change. A ref merged into another row
				// settles that one, unless it has a booked ref of its own.
				if reconcileExisting && !r.Pending && isEnableBanking(r.FITID) {
					if m, ok := refMeta[r.FITID]; ok &&
						m.Status < transaction.StatusReconciled && !matchedIDs[m.ID] &&
						(unbooked[m.Ref] || (unbooked[r.FITID] && !isEnableBanking(m.Ref))) {
						pr.Match = "update"
						pr.MatchID = m.ID
						matchedIDs[m.ID] = true
						pr.Include = true
						out = append(out, pr)
						continue
					}
				}
				pr.Duplicate = true
				pr.Match = "imported" // exact match (grey), vs the date+amount heuristic (yellow)
			}
			refSeen[r.FITID] = true
		}
		if pr.Duplicate {
			pr.Include = false
			out = append(out, pr)
			continue
		}

		// Reconciliation: a settled row (MatchDate set) may be the posted form of
		// a previously-imported pending row. Match on exact amount within a small
		// date window against pending imports. A unique match updates it (no
		// duplicate); several candidates are left ambiguous and imported as new.
		if r.MatchDate != "" {
			cands, err := s.txn.FindReconcileCandidates(ctx, accountID, r.MatchDate, pr.Amount, reconcileWindowDays)
			if err != nil {
				return nil, err
			}
			var pending []transaction.ReconcileCandidate
			for _, c := range cands {
				if strings.Contains(c.ImportRef, ":pending:") && !matchedIDs[c.ID] {
					pending = append(pending, c)
				}
			}
			switch {
			case len(pending) == 1:
				pr.Match = "update"
				pr.MatchID = pending[0].ID
				matchedIDs[pending[0].ID] = true
			case len(pending) > 1:
				pr.Match = "ambiguous"
				for _, c := range pending {
					pr.Candidates = append(pr.Candidates, MatchCandidate{ID: c.ID, Date: c.Date, Memo: c.Memo})
				}
			}
			pr.Include = true
			out = append(out, pr)
			continue
		}

		// Bank-sync reconciliation: match this row against an existing manual or
		// schedule-posted transaction (no import ref) by exact amount within a date
		// window. A unique match merges into it — attaching the bank ref, upgrading
		// its status, fixing its date and taking the bank's description as the memo;
		// the user's info and payment mode are kept only when the bank supplies none
		// (category/tags/payee are never touched). One already reconciled is
		// matched too, but Commit gives it only the bank ref. Several candidates
		// are left ambiguous and imported as new for later review.
		if reconcileExisting {
			cands, err := s.txn.FindReconcileCandidates(ctx, accountID, pr.Date, pr.Amount, bankReconcileWindowDays)
			if err != nil {
				return nil, err
			}
			var refless []transaction.ReconcileCandidate
			for _, c := range cands {
				if bankless(c.ImportRef) && !matchedIDs[c.ID] {
					refless = append(refless, c)
				}
			}
			switch {
			case len(refless) == 1:
				c := refless[0]
				pr.Match = "update"
				pr.MatchID = c.ID
				// pr.Memo stays the bank description (it replaces the old memo). Keep
				// the existing info when the bank supplies none, and the existing
				// payment mode when it has one, so a user's / schedule's note or mode
				// is not overwritten by the import default.
				if strings.TrimSpace(pr.Info) == "" {
					pr.Info = c.Info
				}
				if c.PaymentMode != 0 {
					pr.PaymentMode = c.PaymentMode
				}
				matchedIDs[c.ID] = true
			case len(refless) > 1:
				pr.Match = "ambiguous"
				for _, c := range refless {
					pr.Candidates = append(pr.Candidates, MatchCandidate{ID: c.ID, Date: c.Date, Memo: c.Memo})
				}
			}
			pr.Include = true
			out = append(out, pr)
			continue
		}

		// Otherwise fall back to the date+amount duplicate heuristic, also on the
		// bank's day of a reconciled row that keeps its own date.
		dups, err := s.txn.FindDuplicates(ctx, accountID, pr.Date, pr.Amount, 0)
		if err != nil {
			return nil, err
		}
		onBankDay, err := s.q.CountTransactionsOnBankDay(ctx, db.CountTransactionsOnBankDayParams{
			AccountID: accountID, Day: pr.Date, Amount: pr.Amount,
		})
		if err != nil {
			return nil, err
		}
		pr.Duplicate = len(dups) > 0 || onBankDay > 0
		pr.Include = !pr.Duplicate
		out = append(out, pr)
	}
	return out, nil
}

// MailRefPrefix starts the import ref of a transaction read from a bank mail
// (#657). The bank has not booked it yet, so bank sync may still merge its own
// row into it, as into one entered by hand.
const MailRefPrefix = transaction.MailRefPrefix

// bankless says no bank booking stands behind a transaction yet: entered by
// hand, posted by a schedule, or read from a bank mail.
func bankless(ref string) bool { return ref == "" || strings.HasPrefix(ref, MailRefPrefix) }

func isEnableBanking(ref string) bool {
	return strings.HasPrefix(ref, transaction.EnableBankingRefPrefix)
}

// CommitRow is a resolved row to persist (the wizard sends back only the rows
// the user kept, with any edits applied).
type CommitRow struct {
	Date        string   `json:"date"`
	Amount      int64    `json:"amount"`
	PaymentMode int      `json:"paymentMode"`
	Info        string   `json:"info"`
	Payee       string   `json:"payee"`
	Memo        string   `json:"memo"`
	Category    string   `json:"category"`
	Tags        []string `json:"tags"`
	Status      int      `json:"status"`
	ImportRef   string   `json:"importRef"`
	// UpdateID > 0 reconciles: update that existing transaction to this settled
	// row instead of inserting a new one. A reconciled one takes only ImportRef.
	UpdateID int64 `json:"updateId,omitempty"`
	Pending  bool  `json:"-"` // see Row
}

// CommitResult reports how many transactions were created and reconciled.
type CommitResult struct {
	Created int `json:"created"`
	Updated int `json:"updated"`
}

// Commit creates a transaction for every row in one database transaction,
// creating any missing payees, categories (two-level) and tags by name.
func (s *Service) Commit(ctx context.Context, walletID, accountID int64, rows []CommitRow) (CommitResult, error) {
	if ok, err := s.txn.AccountInWallet(ctx, walletID, accountID); err != nil {
		return CommitResult{}, err
	} else if !ok {
		return CommitResult{}, ErrNotFound
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CommitResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := db.New(tx)

	// Existing payees and categories, keyed case-insensitively for reuse.
	payeeByName := map[string]int64{}
	pays, err := qtx.ListPayeesForWallet(ctx, walletID)
	if err != nil {
		return CommitResult{}, err
	}
	for _, p := range pays {
		payeeByName[strings.ToLower(p.Name)] = p.ID
	}
	catByFull := map[string]int64{}
	cats, err := qtx.ListCategoriesForWallet(ctx, walletID)
	if err != nil {
		return CommitResult{}, err
	}
	catName := map[int64]db.Category{}
	for _, c := range cats {
		catName[c.ID] = c
	}
	for _, c := range cats {
		catByFull[strings.ToLower(fullCategoryName(c, catName))] = c.ID
	}

	ensurePayee := func(name string) (*int64, error) {
		name = strings.TrimSpace(name)
		if name == "" {
			return nil, nil
		}
		if id, ok := payeeByName[strings.ToLower(name)]; ok {
			return &id, nil
		}
		row, err := qtx.InsertPayee(ctx, db.InsertPayeeParams{WalletID: walletID, Name: name})
		if err != nil {
			return nil, err
		}
		payeeByName[strings.ToLower(name)] = row.ID
		return &row.ID, nil
	}
	ensureTop := func(name string) (int64, error) {
		if id, ok := catByFull[strings.ToLower(name)]; ok {
			return id, nil
		}
		row, err := qtx.InsertCategory(ctx, db.InsertCategoryParams{WalletID: walletID, Name: name})
		if err != nil {
			return 0, err
		}
		catByFull[strings.ToLower(name)] = row.ID
		return row.ID, nil
	}
	ensureCategory := func(full string) (*int64, error) {
		full = strings.TrimSpace(full)
		if full == "" {
			return nil, nil
		}
		if id, ok := catByFull[strings.ToLower(full)]; ok {
			return &id, nil
		}
		parts := strings.SplitN(full, CategorySep, 2)
		parent := strings.TrimSpace(parts[0])
		if len(parts) == 2 && strings.TrimSpace(parts[1]) != "" {
			pid, err := ensureTop(parent)
			if err != nil {
				return nil, err
			}
			child := strings.TrimSpace(parts[1])
			row, err := qtx.InsertCategory(ctx, db.InsertCategoryParams{
				WalletID: walletID, ParentID: sql.NullInt64{Int64: pid, Valid: true}, Name: child,
			})
			if err != nil {
				return nil, err
			}
			catByFull[strings.ToLower(full)] = row.ID
			return &row.ID, nil
		}
		id, err := ensureTop(parent)
		if err != nil {
			return nil, err
		}
		return &id, nil
	}

	created, updated := 0, 0
	for _, r := range rows {
		if !isISODate(r.Date) {
			continue
		}
		// Reconcile: update an existing transaction to its settled form, touching
		// only bank-owned fields so user edits (category/tags/payee) stay.
		if r.UpdateID > 0 {
			mode := r.PaymentMode
			if mode < 0 {
				mode = 0
			} else if mode > 11 {
				mode = 11
			}
			status := r.Status
			if status < 0 || status > 2 {
				status = 0
			}
			// The ref the row loses still counts as imported (a merged row
			// settled through the ref of the row merged into it, #786). A moved
			// row's is recorded already, for the account it came from.
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO merged_import_refs (account_id, import_ref, transaction_id)
				 SELECT account_id, import_ref, id FROM transactions
				 WHERE id = ? AND wallet_id = ? AND import_ref NOT IN ('', ?)
				   AND NOT EXISTS (SELECT 1 FROM merged_import_refs m
				     WHERE m.transaction_id = transactions.id AND m.import_ref = transactions.import_ref)
				 ON CONFLICT DO NOTHING`,
				r.UpdateID, walletID, r.ImportRef,
			); err != nil {
				return CommitResult{}, err
			}
			// A row moved to another account keeps its new ref for this one too.
			if _, err := qtx.RecordMovedImportRef(ctx, db.RecordMovedImportRefParams{
				AccountID: accountID, ImportRef: r.ImportRef, TransactionID: r.UpdateID, WalletID: walletID,
			}); err != nil {
				return CommitResult{}, err
			}
			// A reconciled row, as it is now and not at the preview, was checked
			// against a statement: it takes only the ref. Its date is then not the
			// bank's, whose day is kept with the ref for ebRekeyChangedRefs. Any
			// other row takes the bank's date, and a day kept before goes. The day
			// belongs to the account the bank sends it for, not the one the row
			// may have been moved to.
			if _, err := tx.ExecContext(ctx,
				`DELETE FROM import_ref_days
				 WHERE account_id = (SELECT id FROM accounts WHERE id = ?4 AND wallet_id = ?2)
				   AND import_ref IN (?3, (SELECT import_ref FROM transactions WHERE id = ?1 AND wallet_id = ?2))`,
				r.UpdateID, walletID, r.ImportRef, accountID,
			); err != nil {
				return CommitResult{}, err
			}
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO import_ref_days (account_id, import_ref, day)
				 SELECT ?6, ?3, ?4 FROM transactions
				 WHERE id = ?1 AND wallet_id = ?2 AND status = ?5 AND ?3 <> ''`,
				r.UpdateID, walletID, r.ImportRef, r.Date, transaction.StatusReconciled, accountID,
			); err != nil {
				return CommitResult{}, err
			}
			if err := setPending(ctx, qtx, accountID, r); err != nil {
				return CommitResult{}, err
			}
			// A row the person had cleared does not go back to no status. One moved
			// to another account stops at cleared: nobody has checked it there.
			if _, err := tx.ExecContext(ctx,
				`UPDATE transactions SET import_ref = ?1,
				   date         = CASE status WHEN ?2 THEN date         ELSE ?3 END,
				   memo         = CASE status WHEN ?2 THEN memo         ELSE ?4 END,
				   info         = CASE status WHEN ?2 THEN info         ELSE ?5 END,
				   payment_mode = CASE status WHEN ?2 THEN payment_mode ELSE ?6 END,
				   status       = CASE WHEN status = ?2 THEN status
				                       WHEN account_id <> ?11 THEN min(max(status, ?7), ?10)
				                       WHEN status = ?10 THEN max(status, ?7) ELSE ?7 END
				 WHERE id = ?8 AND wallet_id = ?9`,
				r.ImportRef, transaction.StatusReconciled, r.Date, r.Memo, r.Info, mode, status, r.UpdateID, walletID, transaction.StatusCleared, accountID,
			); err != nil {
				return CommitResult{}, err
			}
			updated++
			continue
		}
		pid, err := ensurePayee(r.Payee)
		if err != nil {
			return CommitResult{}, err
		}
		cid, err := ensureCategory(r.Category)
		if err != nil {
			return CommitResult{}, err
		}
		mode := r.PaymentMode
		if mode < 0 {
			mode = 0
		} else if mode > 11 {
			mode = 11
		}
		status := r.Status
		if status < 0 || status > 2 {
			status = 0
		}
		in := transaction.Input{
			AccountID: accountID, Date: r.Date, Amount: r.Amount, PaymentMode: mode,
			Status: status, Info: r.Info, PayeeID: pid, CategoryID: cid, Memo: r.Memo, Tags: r.Tags,
			ImportRef: r.ImportRef,
		}
		// A deleted transaction can have left the bank's day behind.
		if r.ImportRef != "" {
			if err := qtx.DeleteImportRefDay(ctx, db.DeleteImportRefDayParams{AccountID: accountID, ImportRef: r.ImportRef}); err != nil {
				return CommitResult{}, err
			}
		}
		if err := setPending(ctx, qtx, accountID, r); err != nil {
			return CommitResult{}, err
		}
		if _, err := s.txn.CreateInTx(ctx, qtx, walletID, in); err != nil {
			return CommitResult{}, err
		}
		created++
	}

	if err := tx.Commit(); err != nil {
		return CommitResult{}, err
	}
	return CommitResult{Created: created, Updated: updated}, nil
}

// setPending records whether the bank still gives a row's ref as pending.
func setPending(ctx context.Context, qtx *db.Queries, accountID int64, r CommitRow) error {
	if r.Pending && r.ImportRef != "" {
		return qtx.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: accountID, ImportRef: r.ImportRef})
	}
	return qtx.DeletePendingImportRef(ctx, db.DeletePendingImportRefParams{AccountID: accountID, ImportRef: r.ImportRef})
}

// exportContext loads an account, its transactions (oldest-first) and the
// wallet's category id→full-name map, shared by the CSV and QIF exporters.
func (s *Service) exportContext(ctx context.Context, walletID, accountID int64) (account.Account, []transaction.Transaction, map[int64]string, error) {
	if ok, err := s.txn.AccountInWallet(ctx, walletID, accountID); err != nil {
		return account.Account{}, nil, nil, err
	} else if !ok {
		return account.Account{}, nil, nil, ErrNotFound
	}
	acc, err := s.accts.Get(ctx, accountID)
	if err != nil {
		return account.Account{}, nil, nil, err
	}
	idToCat, _, err := s.categoryNames(ctx, walletID)
	if err != nil {
		return account.Account{}, nil, nil, err
	}
	// The register reads the whole account in one query, oldest first (date,
	// then id), the order the export wants.
	rows, _, err := s.txn.Register(ctx, accountID)
	if err != nil {
		return account.Account{}, nil, nil, err
	}
	txns := make([]transaction.Transaction, len(rows))
	for i := range rows {
		txns[i] = rows[i].Transaction
	}
	return acc, txns, idToCat, nil
}

// ExportAccount renders all of an account's transactions as a HomeBank CSV.
func (s *Service) ExportAccount(ctx context.Context, walletID, accountID int64) (string, error) {
	acc, txns, idToCat, err := s.exportContext(ctx, walletID, accountID)
	if err != nil {
		return "", err
	}
	// Every tag of the account in one query, sorted by name within each
	// transaction, rather than one query per transaction (#541).
	tagRows, err := s.q.ListAccountTransactionTags(ctx, accountID)
	if err != nil {
		return "", err
	}
	tagsOf := make(map[int64][]string)
	for _, r := range tagRows {
		tagsOf[r.TransactionID] = append(tagsOf[r.TransactionID], r.Name)
	}
	rows := make([]ExportRow, 0, len(txns))
	for _, t := range txns {
		cat := ""
		if t.CategoryID != nil {
			cat = idToCat[*t.CategoryID]
		}
		tags := tagsOf[t.ID]
		if tags == nil {
			tags = []string{}
		}
		rows = append(rows, ExportRow{
			Date: t.Date, PaymentMode: t.PaymentMode, Info: t.Info, Payee: t.PayeeName,
			Memo: t.Memo, Amount: t.Amount, FracDigits: acc.CurrencyFracDigits, Category: cat, Tags: tags,
		})
	}
	return FormatHomeBankCSV(rows)
}

// ExportAccountQIF renders all of an account's transactions as a QIF file.
func (s *Service) ExportAccountQIF(ctx context.Context, walletID, accountID int64) (string, error) {
	acc, txns, idToCat, err := s.exportContext(ctx, walletID, accountID)
	if err != nil {
		return "", err
	}
	rows := make([]QIFExportRow, 0, len(txns))
	for _, t := range txns {
		cat := ""
		if t.CategoryID != nil {
			cat = idToCat[*t.CategoryID]
		}
		rows = append(rows, QIFExportRow{
			Date: t.Date, Amount: t.Amount, FracDigits: acc.CurrencyFracDigits,
			Payee: t.PayeeName, Memo: t.Memo, Category: cat, Info: t.Info,
		})
	}
	return FormatQIF(acc.Type, rows), nil
}

// payeeNames returns an id→name map for the wallet's payees.
func (s *Service) payeeNames(ctx context.Context, walletID int64) (map[int64]string, error) {
	pays, err := s.q.ListPayeesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	out := make(map[int64]string, len(pays))
	for _, p := range pays {
		out[p.ID] = p.Name
	}
	return out, nil
}

// categoryNames returns an id→full-name map and the raw category index.
func (s *Service) categoryNames(ctx context.Context, walletID int64) (map[int64]string, map[int64]db.Category, error) {
	cats, err := s.q.ListCategoriesForWallet(ctx, walletID)
	if err != nil {
		return nil, nil, err
	}
	byID := make(map[int64]db.Category, len(cats))
	for _, c := range cats {
		byID[c.ID] = c
	}
	out := make(map[int64]string, len(cats))
	for _, c := range cats {
		out[c.ID] = fullCategoryName(c, byID)
	}
	return out, byID, nil
}

// fullCategoryName joins a sub-category with its parent ("Parent:Sub").
func fullCategoryName(c db.Category, byID map[int64]db.Category) string {
	if c.ParentID.Valid {
		if p, ok := byID[c.ParentID.Int64]; ok {
			return p.Name + CategorySep + c.Name
		}
	}
	return c.Name
}

func isISODate(s string) bool {
	if len(s) != 10 || s[4] != '-' || s[7] != '-' {
		return false
	}
	for i, c := range s {
		if i == 4 || i == 7 {
			continue
		}
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

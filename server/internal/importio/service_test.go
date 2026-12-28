package importio

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
)

func newTestService(t *testing.T) (*Service, *transaction.Service, *assignment.Service, *db.Queries, int64, int64) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	w, err := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	if err != nil {
		t.Fatal(err)
	}
	cur, err := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ".", GroupChar: ",", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	acc, err := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: w.ID, Name: "Checking", Type: "bank", CurrencyID: cur.ID, Position: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	txn := transaction.NewService(st.Write())
	rules := assignment.NewService(st.Write())
	accts := account.NewService(st.Write())
	return NewService(st.Write(), txn, rules, accts), txn, rules, q, w.ID, acc.ID
}

const sampleCSV = "2026-01-15;3;ref;Grocer;shop;-12.34;Food:Groceries;food cash\n" +
	"2026-01-16;0;;Employer;salary;2000.00;Salary;\n"

func TestPreviewAndCommit(t *testing.T) {
	s, txn, _, q, wid, acc := newTestService(t)
	ctx := context.Background()

	pv, err := s.Preview(ctx, wid, PreviewRequest{AccountID: acc, Content: sampleCSV, Dialect: DialectHomeBank})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	if len(pv.Rows) != 2 {
		t.Fatalf("preview rows = %d", len(pv.Rows))
	}
	if pv.Rows[0].Amount != -1234 || pv.Rows[1].Amount != 200000 {
		t.Fatalf("amounts = %d, %d", pv.Rows[0].Amount, pv.Rows[1].Amount)
	}
	for _, r := range pv.Rows {
		if !r.Include || r.Duplicate {
			t.Fatalf("row should be included, not duplicate: %+v", r)
		}
	}

	rows := make([]CommitRow, 0, len(pv.Rows))
	for _, r := range pv.Rows {
		rows = append(rows, CommitRow{
			Date: r.Date, Amount: r.Amount, PaymentMode: r.PaymentMode, Info: r.Info,
			Payee: r.Payee, Memo: r.Memo, Category: r.Category, Tags: r.Tags,
		})
	}
	res, err := s.Commit(ctx, wid, acc, rows)
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}
	if res.Created != 2 {
		t.Fatalf("created = %d, want 2", res.Created)
	}

	// Payee "Grocer" created.
	pays, _ := q.ListPayeesForWallet(ctx, wid)
	if len(pays) != 2 {
		t.Fatalf("payees = %d, want 2 (Grocer, Employer)", len(pays))
	}
	// Category Food → Groceries created as a two-level pair, plus Salary.
	cats, _ := q.ListCategoriesForWallet(ctx, wid)
	var haveFood, haveGroceriesUnderFood bool
	byID := map[int64]db.Category{}
	for _, c := range cats {
		byID[c.ID] = c
	}
	for _, c := range cats {
		if c.Name == "Food" && !c.ParentID.Valid {
			haveFood = true
		}
		if c.Name == "Groceries" && c.ParentID.Valid && byID[c.ParentID.Int64].Name == "Food" {
			haveGroceriesUnderFood = true
		}
	}
	if !haveFood || !haveGroceriesUnderFood {
		t.Fatalf("categories not created two-level: %+v", cats)
	}

	// The expense transaction carries its two tags.
	list, _, _ := txn.List(ctx, acc, 50, 0)
	if len(list) != 2 {
		t.Fatalf("transactions = %d", len(list))
	}
	var tagged int64
	for _, tr := range list {
		if tr.Amount == -1234 {
			tagged = tr.ID
		}
	}
	tags, _ := q.ListTransactionTags(ctx, tagged)
	if len(tags) != 2 {
		t.Fatalf("tags = %v, want 2", tags)
	}
}

func TestPreviewFlagsDuplicates(t *testing.T) {
	s, txn, _, _, wid, acc := newTestService(t)
	ctx := context.Background()
	// Pre-existing transaction matching the first CSV row (same date + amount).
	if _, err := txn.Create(ctx, wid, transaction.Input{
		AccountID: acc, Date: "2026-01-15", Amount: -1234, Memo: "earlier",
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}

	pv, err := s.Preview(ctx, wid, PreviewRequest{AccountID: acc, Content: sampleCSV, Dialect: DialectHomeBank})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	if !pv.Rows[0].Duplicate || pv.Rows[0].Include {
		t.Fatalf("row 0 should be a flagged (excluded) duplicate: %+v", pv.Rows[0])
	}
	if pv.Rows[1].Duplicate {
		t.Fatalf("row 1 should not be a duplicate: %+v", pv.Rows[1])
	}
}

func TestPreviewAppliesImportRules(t *testing.T) {
	s, _, rules, q, wid, acc := newTestService(t)
	ctx := context.Background()
	auto, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Auto"})
	mode := 4
	if _, err := rules.Create(ctx, wid, assignment.Input{
		MatchField: assignment.FieldMemo, MatchType: assignment.TypeContains, Pattern: "fuel",
		SetCategoryID: &auto.ID, SetPaymentMode: &mode, ApplyOnImport: true,
	}); err != nil {
		t.Fatalf("rule: %v", err)
	}

	content := "2026-02-01;0;;Shell;fuel up;-50.00;;\n"
	pv, err := s.Preview(ctx, wid, PreviewRequest{
		AccountID: acc, Content: content, Dialect: DialectHomeBank, ApplyRules: true,
	})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	r := pv.Rows[0]
	if !r.RuleApplied || r.Category != "Auto" || r.PaymentMode != 4 {
		t.Fatalf("rule not applied: %+v", r)
	}
}

// A rule reads an incoming row's tags and adds its own, keeping the row's.
func TestPreviewRulesReadAndAddTags(t *testing.T) {
	s, _, rules, q, wid, acc := newTestService(t)
	ctx := context.Background()
	travel, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Travel"})
	if _, err := rules.Create(ctx, wid, assignment.Input{
		MatchField: assignment.FieldTag, MatchType: assignment.TypeExact, Pattern: "trip",
		SetCategoryID: &travel.ID, SetTags: []string{"work", "trip"}, ApplyOnImport: true,
	}); err != nil {
		t.Fatalf("rule: %v", err)
	}
	content := "2026-02-03;0;;Hotel;stay;-80.00;;trip\n2026-02-04;0;;Bakery;bread;-3.00;;\n"
	pv, err := s.Preview(ctx, wid, PreviewRequest{
		AccountID: acc, Content: content, Dialect: DialectHomeBank, ApplyRules: true,
	})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	r := pv.Rows[0]
	if !r.RuleApplied || r.Category != "Travel" || len(r.Tags) != 2 || r.Tags[0] != "trip" || r.Tags[1] != "work" {
		t.Fatalf("tag rule on the hotel: %+v", r)
	}
	if pv.Rows[1].RuleApplied || len(pv.Rows[1].Tags) != 0 {
		t.Fatalf("tag rule on the bakery: %+v", pv.Rows[1])
	}
}

func TestExportRoundTrip(t *testing.T) {
	s, _, _, _, wid, acc := newTestService(t)
	ctx := context.Background()

	pv, _ := s.Preview(ctx, wid, PreviewRequest{AccountID: acc, Content: sampleCSV, Dialect: DialectHomeBank})
	rows := make([]CommitRow, 0, len(pv.Rows))
	for _, r := range pv.Rows {
		rows = append(rows, CommitRow{
			Date: r.Date, Amount: r.Amount, PaymentMode: r.PaymentMode, Info: r.Info,
			Payee: r.Payee, Memo: r.Memo, Category: r.Category, Tags: r.Tags,
		})
	}
	if _, err := s.Commit(ctx, wid, acc, rows); err != nil {
		t.Fatalf("Commit: %v", err)
	}

	out, err := s.ExportAccount(ctx, wid, acc)
	if err != nil {
		t.Fatalf("ExportAccount: %v", err)
	}
	if !strings.Contains(out, "Food:Groceries") || !strings.Contains(out, "Grocer") {
		t.Fatalf("export missing data:\n%s", out)
	}
	reparsed, err := Parse(out, ParseOptions{Dialect: DialectHomeBank})
	if err != nil {
		t.Fatalf("re-Parse export: %v", err)
	}
	if len(reparsed) != 2 {
		t.Fatalf("re-parsed rows = %d, want 2", len(reparsed))
	}
	// Oldest-first; the -12.34 expense (Jan 15) sorts before salary (Jan 16).
	if RescaleAmount(reparsed[0].Amount, 2) != -1234 || reparsed[0].Category != "Food:Groceries" {
		t.Fatalf("round-trip row0 = %+v", reparsed[0])
	}
}

// A transaction read from a bank mail (#657) is one the bank has not booked
// yet: when bank sync brings the booked row, it merges into it, as into one
// entered by hand, instead of leaving two.
func TestBankSyncMergesIntoATransactionFromAMail(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	fromMail, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2026-10-15", Amount: -643,
		Status: 1, Memo: "Supermercato Demo", ImportRef: MailRefPrefix + "abc",
	})
	if err != nil {
		t.Fatal(err)
	}
	booked := []Row{{Line: 1, Date: "2026-10-16", Amount: -6430000, Memo: "POS SUPERMERCATO DEMO", FITID: "eb:booked:1", Status: 2}}
	pv, err := s.PreviewParsed(ctx, wid, acc, booked, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if r := pv.Rows[0]; r.Match != "update" || r.MatchID != fromMail.ID {
		t.Fatalf("booked row = %+v, want an update of the mail's transaction %d", r, fromMail.ID)
	}
	// A file import still treats it as any other transaction.
	pv, _ = s.PreviewParsed(ctx, wid, acc, booked, false, false)
	if pv.Rows[0].Match != "" {
		t.Fatalf("file import row = %+v", pv.Rows[0])
	}
	// Committed, the bank's ref replaces the mail's: the row is confirmed (#660).
	pv, _ = s.PreviewParsed(ctx, wid, acc, booked, false, true)
	r := pv.Rows[0]
	if _, err := s.Commit(ctx, wid, acc, []CommitRow{{
		Date: r.Date, Amount: r.Amount, Memo: r.Memo, Status: r.Status, ImportRef: r.ImportRef, UpdateID: r.MatchID,
	}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := q.GetTransaction(ctx, fromMail.ID); got.ImportRef != "eb:booked:1" {
		t.Fatalf("after the sync the ref is %q, want the bank's", got.ImportRef)
	}
}

// A ref a merge took off a row (#786) counts as imported: neither bank sync
// nor a file import brings the merged-away row back.
func TestAMergedAwayRefIsNotImportedAgain(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: 2, ImportRef: "eb:kept",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{AccountID: acc, ImportRef: "eb:dropped"}); err != nil {
		t.Fatal(err)
	}
	rows := []Row{{Line: 1, Date: "2026-11-29", Amount: -12990000, Memo: "PP*HUMBLEBUNDL", FITID: "eb:dropped", Status: 2}}
	for _, sync := range []bool{true, false} {
		pv, err := s.PreviewParsed(ctx, wid, acc, rows, false, sync)
		if err != nil {
			t.Fatal(err)
		}
		if r := pv.Rows[0]; !r.Duplicate || r.Include {
			t.Fatalf("sync=%v: row = %+v, want a duplicate left out", sync, r)
		}
	}
}

// A pending row merged into another (#786): when the bank books it, its ref
// settles the row it was merged into, and the ref that row loses still counts
// as imported.
func TestABookedRowSettlesTheRowItsPendingFormWasMergedInto(t *testing.T) {
	for _, bookedAs := range []int{transaction.StatusReconciled, transaction.StatusCleared} {
		t.Run(fmt.Sprintf("booked as %d", bookedAs), func(t *testing.T) { checkABookedRowSettlesTheRowItsPendingFormWasMergedInto(t, bookedAs) })
	}
}

func checkABookedRowSettlesTheRowItsPendingFormWasMergedInto(t *testing.T, bookedAs int) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	kept, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: 1, ImportRef: "enablebanking:kept",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
		AccountID: acc, ImportRef: "enablebanking:pending", TransactionID: sql.NullInt64{Int64: kept.ID, Valid: true},
	}); err != nil {
		t.Fatal(err)
	}
	// The bank had the kept row's own ref as pending.
	if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: acc, ImportRef: "enablebanking:kept"}); err != nil {
		t.Fatal(err)
	}
	// Another provider's row merged into it says nothing of that.
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
		AccountID: acc, ImportRef: "simplefin:1", TransactionID: sql.NullInt64{Int64: kept.ID, Valid: true},
	}); err != nil {
		t.Fatal(err)
	}
	other := []Row{{Line: 1, Date: "2026-11-27", Amount: -12990000, FITID: "simplefin:1", Status: 1}}
	if pv, err := s.PreviewParsed(ctx, wid, acc, other, false, true); err != nil || pv.Rows[0].Match == "update" || !pv.Rows[0].Duplicate {
		t.Fatalf("another provider's row = %+v (%v), want it dropped as imported", pv.Rows[0], err)
	}
	booked := []Row{{Line: 1, Date: "2026-11-27", Amount: -12990000, Memo: "PP*HUMBLEBUNDL", FITID: "enablebanking:pending", Status: bookedAs}}
	pv, err := s.PreviewParsed(ctx, wid, acc, booked, false, true)
	if err != nil {
		t.Fatal(err)
	}
	r := pv.Rows[0]
	if r.Match != "update" || r.MatchID != kept.ID {
		t.Fatalf("booked row = %+v, want an update of the kept row %d", r, kept.ID)
	}
	if _, err := s.Commit(ctx, wid, acc, []CommitRow{{
		Date: r.Date, Amount: r.Amount, Memo: r.Memo, Status: r.Status, ImportRef: r.ImportRef, UpdateID: r.MatchID,
	}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := q.GetTransaction(ctx, kept.ID); got.Status != int64(bookedAs) {
		t.Fatalf("kept row status = %d, want %d", got.Status, bookedAs)
	}
	again := []Row{{Line: 1, Date: "2026-11-26", Amount: -12990000, FITID: "enablebanking:kept", Status: bookedAs}}
	if pv, _ = s.PreviewParsed(ctx, wid, acc, again, false, true); !pv.Rows[0].Duplicate {
		t.Fatalf("the kept row's own ref = %+v, want it still imported", pv.Rows[0])
	}
}

// A pending row never takes one the person has cleared back to no status, whatever
// it comes from; one with no status does take the row's.
func TestAPendingRowDoesNotLowerAClearedOne(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	for _, ref := range []string{"simplefin:1", "pluggy:1", ""} { // a file's row can have none
		for status, want := range map[int64]int64{0: 0, 1: 1, 2: 2} {
			row, err := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: wid, AccountID: acc, Date: "2026-10-13", Amount: -643, Status: status})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := s.Commit(ctx, wid, acc, []CommitRow{{Date: "2026-10-14", Amount: -643, ImportRef: ref, UpdateID: row.ID}}); err != nil {
				t.Fatal(err)
			}
			if got, _ := q.GetTransaction(ctx, row.ID); got.Status != want {
				t.Errorf("%q on status %d: %d, want %d", ref, status, got.Status, want)
			}
		}
	}
}

// A row of another provider has no pending ref of its own: the merged one says it.
func TestABookedRowSettlesAnotherProvidersRow(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	kept, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: 1, ImportRef: "simplefin:1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
		AccountID: acc, ImportRef: "enablebanking:1", TransactionID: sql.NullInt64{Int64: kept.ID, Valid: true},
	}); err != nil {
		t.Fatal(err)
	}
	booked := []Row{{Line: 1, Date: "2026-11-27", Amount: -12990000, FITID: "enablebanking:1", Status: 2}}
	for _, pending := range []bool{false, true} {
		if pending {
			if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: acc, ImportRef: "enablebanking:1"}); err != nil {
				t.Fatal(err)
			}
		}
		pv, err := s.PreviewParsed(ctx, wid, acc, booked, false, true)
		if err != nil {
			t.Fatal(err)
		}
		if r := pv.Rows[0]; (r.Match == "update" && r.MatchID == kept.ID) != pending {
			t.Errorf("pending %v: booked row = %+v", pending, r)
		}
	}
}

// syncRows sends rows through the preview and the commit as bank sync does, or
// as the wizard does for a file when sync is false. between runs after the
// preview, for what changes before the commit.
func syncRows(t *testing.T, s *Service, wid, acc int64, sync bool, rows []Row, between func()) CommitResult {
	t.Helper()
	ctx := context.Background()
	pv, err := s.PreviewParsed(ctx, wid, acc, rows, false, sync)
	if err != nil {
		t.Fatal(err)
	}
	if between != nil {
		between()
	}
	var commit []CommitRow
	for _, r := range pv.Rows {
		if r.Duplicate {
			continue
		}
		cr := CommitRow{Date: r.Date, Amount: r.Amount, PaymentMode: r.PaymentMode, Info: r.Info, Memo: r.Memo, Status: r.Status, ImportRef: r.ImportRef, Pending: r.Pending}
		if r.Match == "update" {
			cr.UpdateID = r.MatchID
		}
		commit = append(commit, cr)
	}
	res, err := s.Commit(ctx, wid, acc, commit)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// A bank row is matched to a reconciled transaction, so no double appears, but
// only its import ref is attached: what the user checked against a statement
// stays. Any other transaction takes the bank's date, memo and status.
func TestAReconciledRowKeepsItsFieldsWhenABankRowMatchesIt(t *testing.T) {
	const reconciled = transaction.StatusReconciled
	bank := func(date, ref string, status int) Row {
		return Row{Line: 1, Date: date, Amount: -6430000, Memo: "POS SHOP", Info: "bank info", PaymentMode: 11, FITID: ref, Status: status}
	}
	pending, booked := bank("2026-10-16", "enablebanking:1", 1), bank("2026-10-17", "enablebanking:1", reconciled)
	pending.Pending = true
	// The same two of a connection that imports what is booked as cleared.
	pending0, booked1 := pending, booked
	pending0.Status, booked1.Status = 0, 1
	filePending := bank("2026-10-14", "intesa:pending:1", 1)
	filePosted := bank("2026-10-17", "intesa:posted:1", 1)
	filePosted.MatchDate = "2026-10-14"

	for _, tc := range []struct {
		name    string
		status  int    // of the row when the bank's arrives
		ref     string // it already has
		file    bool   // imported in the wizard, not synced
		syncs   []Row  // one sync each
		between int    // status set between preview and commit; -1 for none
		kept    bool
	}{
		{"by hand, booked", reconciled, "", false, []Row{booked}, -1, true},
		{"by hand, pending", reconciled, "", false, []Row{pending}, -1, true},
		{"by hand, no status from the bank", reconciled, "", false, []Row{bank("2026-10-16", "simplefin:1", 0)}, -1, true},
		{"by hand, pending then booked", reconciled, "", false, []Row{pending, booked}, -1, true},
		{"from a mail, booked", reconciled, MailRefPrefix + "a", false, []Row{booked}, -1, true},
		{"reconciled after the preview", 0, "", false, []Row{booked}, reconciled, true},
		{"a file's pending row, posted", reconciled, filePending.FITID, true, []Row{filePosted}, -1, true},
		{"not reconciled, booked", 1, "", false, []Row{booked}, -1, false},
		{"not reconciled, pending then booked", 0, "", false, []Row{pending, booked}, -1, false},
		{"by hand, booked as cleared", reconciled, "", false, []Row{booked1}, -1, true},
		{"by hand, pending then booked as cleared", reconciled, "", false, []Row{pending0, booked1}, -1, true},
		{"not reconciled, pending then booked as cleared", 0, "", false, []Row{pending0, booked1}, -1, false},
		{"cleared, pending then booked as cleared", 1, "", false, []Row{pending0, booked1}, -1, false},
		{"no longer reconciled at the commit", reconciled, "", false, []Row{booked}, 1, false},
		{"a file's pending row, not reconciled, posted", 1, filePending.FITID, true, []Row{filePosted}, -1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, txn, _, q, wid, acc := newTestService(t)
			ctx := context.Background()
			was, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
				WalletID: wid, AccountID: acc, Date: "2026-10-13", Amount: -643,
				PaymentMode: 3, Status: int64(tc.status), Memo: "Dinner", Info: "with Ann", ImportRef: tc.ref,
			})
			if err != nil {
				t.Fatal(err)
			}
			var last Row
			for i, r := range tc.syncs {
				last = r
				res := syncRows(t, s, wid, acc, !tc.file, []Row{r}, func() {
					if tc.between >= 0 {
						if err := txn.SetStatus(ctx, was.ID, tc.between); err != nil {
							t.Fatal(err)
						}
					}
				})
				if res.Created != 0 || (i == 0 && res.Updated != 1) {
					t.Fatalf("sync %d = %+v, want the row matched and none created", i, res)
				}
			}

			want := was
			want.ImportRef = last.FITID
			if tc.kept {
				want.Status = reconciled
			} else {
				want.Date, want.Memo, want.Info, want.Status = last.Date, last.Memo, last.Info, int64(last.Status)
				if tc.file || len(tc.syncs) > 1 { // settling a pending row takes the bank's
					want.PaymentMode = int64(last.PaymentMode)
				}
			}
			got, err := q.GetTransaction(ctx, was.ID)
			if err != nil {
				t.Fatal(err)
			}
			want.UpdatedAt = got.UpdatedAt
			if got != want {
				t.Fatalf("row  = %+v\nwant = %+v", got, want)
			}
			merged, err := q.ListMergedImportRefs(ctx, acc)
			if err != nil {
				t.Fatal(err)
			}
			if tc.ref == "" && len(merged) != 0 || tc.ref != "" && (len(merged) != 1 || merged[0].ImportRef != tc.ref) {
				t.Fatalf("refs kept as imported = %+v, want %q", merged, tc.ref)
			}
			// The same row again brings nothing.
			if res := syncRows(t, s, wid, acc, !tc.file, []Row{last}, nil); res != (CommitResult{}) {
				t.Fatalf("again = %+v, want nothing", res)
			}
			if _, n, _ := txn.List(ctx, acc, 50, 0); n != 1 {
				t.Fatalf("the account has %d transactions, want 1", n)
			}
		})
	}
}

// An update id of another wallet changes nothing there, its ref included.
func TestCommitLeavesAnotherWalletsRowAlone(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	other, err := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	if err != nil {
		t.Fatal(err)
	}
	cur, err := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: other.ID, IsoCode: "EUR", FracDigits: 2, IsBase: 1, Rate: 1})
	if err != nil {
		t.Fatal(err)
	}
	theirs, err := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: other.ID, Name: "Theirs", Type: "bank", CurrencyID: cur.ID, Position: 1})
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []int64{0, transaction.StatusReconciled} {
		was, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: other.ID, AccountID: theirs.ID, Date: "2026-10-13", Amount: -643, Status: status, Memo: "Dinner", ImportRef: "eb:theirs",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.Commit(ctx, wid, acc, []CommitRow{{
			Date: "2026-10-16", Amount: -643, Memo: "POS SHOP", Status: 1, ImportRef: "eb:mine", UpdateID: was.ID,
		}}); err != nil {
			t.Fatal(err)
		}
		if got, _ := q.GetTransaction(ctx, was.ID); got != was {
			t.Fatalf("status %d: row = %+v, want %+v", status, got, was)
		}
	}
	if merged, _ := q.ListMergedImportRefs(ctx, theirs.ID); len(merged) != 0 {
		t.Fatalf("refs kept for the other wallet = %+v", merged)
	}
	for _, a := range []int64{acc, theirs.ID} {
		if days, _ := q.ListImportRefDays(ctx, a); len(days) != 0 {
			t.Fatalf("bank days on account %d = %+v", a, days)
		}
	}
}

// The bank's day kept for a reconciled row's ref goes where the ref goes: to the
// row it is merged into, back with the undo, and away once a row takes the
// bank's date.
func TestTheBankDayFollowsItsRef(t *testing.T) {
	for _, bookedAs := range []int{transaction.StatusReconciled, transaction.StatusCleared} {
		t.Run(fmt.Sprintf("booked as %d", bookedAs), func(t *testing.T) { checkTheBankDayFollowsItsRef(t, bookedAs) })
	}
}

func checkTheBankDayFollowsItsRef(t *testing.T, bookedAs int) {
	s, txn, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	insert := func(date string) int64 {
		t.Helper()
		row, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: wid, AccountID: acc, Date: date, Amount: -643, Status: transaction.StatusReconciled, Memo: "Dinner",
		})
		if err != nil {
			t.Fatal(err)
		}
		return row.ID
	}
	// found is the row the sync takes for a booked one of that day.
	found := func(day string) int64 {
		t.Helper()
		rows, err := q.FindEBRekeyCandidates(ctx, db.FindEBRekeyCandidatesParams{
			WalletID: wid, AccountID: acc, Amount: -643, BookingDate: day, ValueDate: day, Since: "2026-10-01",
		})
		rows = slices.DeleteFunc(rows, func(r db.FindEBRekeyCandidatesRow) bool { return r.ByOwnDate == 1 })
		if err != nil || len(rows) > 1 {
			t.Fatalf("on %s: %+v, %v", day, rows, err)
		}
		if len(rows) == 0 {
			return 0
		}
		return rows[0].ID
	}
	check := func(when string, bankDay, ownDay, want int64) {
		t.Helper()
		if bankDay != want || ownDay != 0 {
			t.Fatalf("%s: row %d on the bank's day and %d on its own, want %d and none", when, bankDay, ownDay, want)
		}
	}

	row := insert("2026-10-13")
	bank := Row{Line: 1, Date: "2026-10-16", Amount: -6430000, Memo: "POS SHOP", FITID: "enablebanking:1", Status: bookedAs - 1, Pending: true}
	syncRows(t, s, wid, acc, true, []Row{bank}, nil)
	check("matched", found("2026-10-16"), found("2026-10-13"), row)

	other := insert("2026-10-10")
	token, err := txn.MergeRows(ctx, wid, other, row, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	check("merged", found("2026-10-16"), found("2026-10-10"), other)
	if err := txn.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	check("merge undone", found("2026-10-16"), found("2026-10-13"), row)

	// No longer reconciled, the row takes the booked row's date.
	if err := txn.SetStatus(ctx, row, 1); err != nil {
		t.Fatal(err)
	}
	bank.Date, bank.Status, bank.Pending = "2026-10-17", bookedAs, false
	syncRows(t, s, wid, acc, true, []Row{bank}, nil)
	check("settled", found("2026-10-17"), found("2026-10-16"), row)
	if days, _ := q.ListImportRefDays(ctx, acc); len(days) != 0 {
		t.Fatalf("bank days = %+v, want none", days)
	}

	// Another ref takes the first one's place, and its day too. A file's posted
	// row can have no ref: there is nothing to keep a day for.
	if err := txn.SetStatus(ctx, row, transaction.StatusReconciled); err != nil {
		t.Fatal(err)
	}
	for _, ref := range []string{"enablebanking:2", "enablebanking:3"} {
		if _, err := s.Commit(ctx, wid, acc, []CommitRow{{Date: "2026-10-18", Amount: -643, ImportRef: ref, UpdateID: row}}); err != nil {
			t.Fatal(err)
		}
		if days, _ := q.ListImportRefDays(ctx, acc); len(days) != 1 || days[0].ImportRef != ref {
			t.Fatalf("bank days = %+v, want one, for %s", days, ref)
		}
	}
	if _, err := s.Commit(ctx, wid, acc, []CommitRow{{Date: "2026-10-18", Amount: -643, UpdateID: row}}); err != nil {
		t.Fatal(err)
	}
	if days, _ := q.ListImportRefDays(ctx, acc); len(days) != 0 {
		t.Fatalf("without a ref: bank days = %+v, want none", days)
	}
}

// A file without references, over days the bank sync already brought, marks the
// row of a reconciled transaction on the bank's day too. It is only a mark: a
// second payment of that day imports once ticked, and the sync never sees it.
func TestAFileMarksARowOnTheBankDay(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2026-10-13", Amount: -643, Status: transaction.StatusReconciled, Memo: "Dinner",
	}); err != nil {
		t.Fatal(err)
	}
	count := func(when string, want int) {
		t.Helper()
		rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
		if err != nil || len(rows) != want {
			t.Fatalf("%s: %d transactions, want %d (%v)", when, len(rows), want, err)
		}
	}
	bank := Row{Line: 1, Date: "2026-10-16", Amount: -6430000, Memo: "POS SHOP", FITID: "enablebanking:1", Status: 1}
	syncRows(t, s, wid, acc, true, []Row{bank}, nil)
	count("bank row", 1)

	file := bank
	file.FITID = ""
	otherDay, otherAmount := file, file
	otherDay.Date, otherAmount.Amount = "2026-10-15", -6440000
	pv, err := s.PreviewParsed(ctx, wid, acc, []Row{file, otherDay, otherAmount}, false, false)
	if err != nil {
		t.Fatal(err)
	}
	if r := pv.Rows[0]; !r.Duplicate || r.Include || r.Match != "" {
		t.Fatalf("row on the bank's day = %+v, want marked and not ticked", r)
	}
	for _, r := range pv.Rows[1:] {
		if r.Duplicate || !r.Include {
			t.Fatalf("another day or amount = %+v, want ticked", r)
		}
	}
	syncRows(t, s, wid, acc, false, []Row{file}, nil)
	count("file, left as marked", 1)

	// Ticked, it is a second payment.
	r := pv.Rows[0]
	if _, err := s.Commit(ctx, wid, acc, []CommitRow{{Date: r.Date, Amount: r.Amount, Memo: r.Memo, Status: r.Status}}); err != nil {
		t.Fatal(err)
	}
	count("file, ticked", 2)

	// The bank's own second and third payments of that day: one goes to the row
	// just imported, the other is new. None is dropped.
	second, third := bank, bank
	second.FITID, third.FITID = "enablebanking:2", "enablebanking:3"
	if res := syncRows(t, s, wid, acc, true, []Row{second, third}, nil); res.Updated != 1 || res.Created != 1 {
		t.Fatalf("sync = %+v, want one matched and one new", res)
	}
	count("sync", 3)

	// Imported a second time by hand, the bank's row leaves the first one's day.
	if _, err := s.Commit(ctx, wid, acc, []CommitRow{{Date: bank.Date, Amount: -643, Status: 1, ImportRef: bank.FITID}}); err != nil {
		t.Fatal(err)
	}
	count("imported again", 4)
	if n, _ := q.CountTransactionsOnBankDay(ctx, db.CountTransactionsOnBankDayParams{AccountID: acc, Day: bank.Date, Amount: -643}); n == 0 {
		t.Fatal("the bank's day of the first row is gone")
	}
}

// The same mark for a bank row that was dated by hand later.
func TestAFileMarksAnEditedRowOnTheBankDay(t *testing.T) {
	s, txn, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	row := Row{Line: 1, Date: "2026-10-16", Amount: -6430000, Memo: "POS SHOP", FITID: "enablebanking:1", Status: 1}
	syncRows(t, s, wid, acc, true, []Row{row}, nil)
	rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
	if err != nil || len(rows) != 1 {
		t.Fatalf("%d transactions, want 1 (%v)", len(rows), err)
	}
	hand, err := txn.Create(ctx, wid, transaction.Input{AccountID: acc, Date: "2026-10-01", Amount: -100})
	if err != nil {
		t.Fatal(err)
	}
	edit := func(id int64, date string, amount int64) {
		t.Helper()
		if _, err := txn.Update(ctx, wid, id, transaction.Input{AccountID: acc, Date: date, Amount: amount, Status: 1}); err != nil {
			t.Fatal(err)
		}
	}
	// Neither a row without a ref nor an edit that leaves the date keeps a day.
	edit(hand.ID, "2026-10-02", -100)
	edit(rows[0].ID, "2026-10-16", -643)
	if days, err := q.ListImportRefDays(ctx, acc); err != nil || len(days) != 0 {
		t.Fatalf("bank days = %+v, want none (%v)", days, err)
	}
	edit(rows[0].ID, "2026-10-13", -643)
	row.FITID = ""
	other := row
	other.Date = "2026-10-15"
	pv, err := s.PreviewParsed(ctx, wid, acc, []Row{row, other}, false, false)
	if err != nil {
		t.Fatal(err)
	}
	if !pv.Rows[0].Duplicate || pv.Rows[1].Duplicate {
		t.Fatalf("marked = %v and %v, want the bank's day only", pv.Rows[0].Duplicate, pv.Rows[1].Duplicate)
	}
}

// moveFrom puts a row of acc in another account as a move does, and returns it.
func moveFrom(t *testing.T, q *db.Queries, wid, acc int64, row db.InsertTransactionParams) (moved, there int64) {
	t.Helper()
	ctx := context.Background()
	a, err := q.GetAccount(ctx, acc)
	if err != nil {
		t.Fatal(err)
	}
	b, err := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: wid, Name: "There", Type: "savings", CurrencyID: a.CurrencyID, Position: 9})
	if err != nil {
		t.Fatal(err)
	}
	row.WalletID, row.AccountID = wid, b.ID
	r, err := q.InsertTransaction(ctx, row)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
		AccountID: acc, ImportRef: row.ImportRef, TransactionID: sql.NullInt64{Int64: r.ID, Valid: true},
	}); err != nil {
		t.Fatal(err)
	}
	return r.ID, b.ID
}

// A bank's pending row, moved to another account: the row that books it, under
// a ref of its own, settles the moved one where it is, and neither ref brings
// it back to the account it left.
func TestABookedRowSettlesItsPendingFormInTheAccountItMovedTo(t *testing.T) {
	s, _, _, q, wid, acc := newTestService(t)
	ctx := context.Background()
	id, there := moveFrom(t, q, wid, acc, db.InsertTransactionParams{
		Date: "2026-11-26", Amount: -1299, Status: 0, ImportRef: "eb:pending:1",
	})
	booked := []Row{{Line: 1, Date: "2026-11-27", MatchDate: "2026-11-26", Amount: -12990000, Memo: "SHOP", FITID: "eb:9", Status: 1}}
	for range 2 {
		syncRows(t, s, wid, acc, true, booked, nil)
	}
	got, _ := q.GetTransaction(ctx, id)
	if got.AccountID != there || got.ImportRef != "eb:9" || got.Date != "2026-11-27" || got.Status != 1 {
		t.Errorf("moved row = %+v, want it settled where it is", got)
	}
	for _, ref := range []string{"eb:9", "eb:pending:1"} {
		again := []Row{{Line: 1, Date: "2026-11-27", Amount: -12990000, FITID: ref, Status: 1}}
		for _, sync := range []bool{true, false} {
			pv, err := s.PreviewParsed(ctx, wid, acc, again, false, sync)
			if err != nil {
				t.Fatal(err)
			}
			if !pv.Rows[0].Duplicate {
				t.Errorf("%s sync=%v = %+v, want it imported already", ref, sync, pv.Rows[0])
			}
		}
	}
	for _, a := range []int64{acc, there} {
		rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: a, Limit: 100})
		if want := map[int64]int{acc: 0, there: 1}[a]; len(rows) != want {
			t.Errorf("account %d has %d rows, want %d", a, len(rows), want)
		}
	}
}

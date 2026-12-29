package transaction

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// The bank's row and the one entered by hand for the same spending (#786),
// the hand row with a payee, category, memo, tags, a receipt and the mail
// that wrote it.
func mergePair(t *testing.T) (s *Service, q *db.Queries, raw *sql.DB, wid, acc, bank, hand int64) {
	t.Helper()
	s, q, raw, wid, acc = newMailReviewService(t)
	ctx := context.Background()
	cat, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Games"})
	pay, _ := q.InsertPayee(ctx, db.InsertPayeeParams{WalletID: wid, Name: "HUMBLE BUNDLE"})
	b, err := s.Create(ctx, wid, Input{
		AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: StatusCleared, PaymentMode: 6,
		Memo: "PAG SU POS ESTERO PP*HUMBLEBUNDL", Info: "rif 1", ImportRef: "eb:humble",
	})
	if err != nil {
		t.Fatal(err)
	}
	h, err := s.Create(ctx, wid, Input{
		AccountID: acc, Date: "2026-11-29", Amount: -1349, Status: StatusNone,
		PayeeID: iptr(pay.ID), CategoryID: iptr(cat.ID), Memo: "Humble Choice", Tags: []string{"subscriptions", "games"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertAttachment(ctx, db.InsertAttachmentParams{
		WalletID: wid, TransactionID: h.ID, Filename: "receipt.jpg", ContentType: "image/jpeg", Size: 1, StorageKey: "k1",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(ctx, `INSERT INTO mailboxes (wallet_id, provider, address) VALUES (?, 'imap', 'avvisi.demo@example.net')`, wid); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(ctx, `INSERT INTO mail_messages (mailbox_id, uid, message_id, received_at, transaction_id) VALUES (1, 1, '<1@example.net>', '2026-11-29', ?)`, h.ID); err != nil {
		t.Fatal(err)
	}
	return s, q, raw, wid, acc, b.ID, h.ID
}

// links is where the receipt and the mail point.
func links(t *testing.T, raw *sql.DB) (att, mail int64) {
	t.Helper()
	if err := raw.QueryRow(`SELECT transaction_id FROM attachments`).Scan(&att); err != nil {
		t.Fatal(err)
	}
	if err := raw.QueryRow(`SELECT transaction_id FROM mail_messages`).Scan(&mail); err != nil {
		t.Fatal(err)
	}
	return att, mail
}

// refsOf is the account's merged-away refs.
func refsOf(t *testing.T, q *db.Queries, acc int64) []string {
	t.Helper()
	rows, err := q.ListMergedImportRefs(context.Background(), acc)
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, r := range rows {
		out = append(out, r.ImportRef)
	}
	return out
}

func TestMergingRowsTakesTheChosenFieldsAndUndoPutsBothBack(t *testing.T) {
	s, q, raw, wid, acc, bank, hand := mergePair(t)
	ctx := context.Background()
	// What goes with the hand row when it is deleted: its Review snooze and
	// waiting time, and a pair marked "not a duplicate".
	if err := q.UpsertReviewSnooze(ctx, db.UpsertReviewSnoozeParams{TransactionID: hand, WalletID: wid, Until: "2026-12-01"}); err != nil {
		t.Fatal(err)
	}
	if err := q.InsertReviewWaiting(ctx, db.InsertReviewWaitingParams{TransactionID: hand, WalletID: wid, Since: "2026-11-20T10:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := s.DismissDuplicate(ctx, wid, bank, hand); err != nil {
		t.Fatal(err)
	}
	if err := q.InsertIntegrityIgnored(ctx, db.InsertIntegrityIgnoredParams{WalletID: wid, TransactionID: hand, Type: "category_sign"}); err != nil {
		t.Fatal(err)
	}
	// The AI flagged each for a user, one of them for the pair, and the hand row had
	// a bank ref merged into it before.
	var flagged []db.AiUnusual
	for i, name := range []string{"reader", "other"} {
		user, err := q.CreateUser(ctx, db.CreateUserParams{Username: name, Email: name + "@example.test"})
		if err != nil {
			t.Fatal(err)
		}
		f := db.InsertAIUnusualParams{UserID: user.ID, WalletID: wid, TransactionID: hand, Kind: "new", Amount: 1349, Usual: 7, Payments: 3}
		if i == 0 {
			f.TransactionID, f.Kind, f.OtherID = bank, "double", nullID(&hand)
		}
		id, err := q.InsertAIUnusual(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		if i == 1 {
			if _, err := q.SetAIUnusualFine(ctx, db.SetAIUnusualFineParams{ID: id, UserID: user.ID, WalletID: wid}); err != nil {
				t.Fatal(err)
			}
		}
	}
	flags := func() []db.AiUnusual {
		t.Helper()
		rows, err := q.ListAIUnusualFor(ctx, hand)
		if err != nil {
			t.Fatal(err)
		}
		for i := range rows {
			rows[i].ID = 0 // a flag comes back under a new one
		}
		return rows
	}
	if flagged = flags(); len(flagged) != 2 {
		t.Fatalf("flags = %+v, want both", flagged)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{AccountID: acc, ImportRef: "eb:old", TransactionID: nullID(&hand)}); err != nil {
		t.Fatal(err)
	}
	before := map[int64]db.Transaction{}
	tagsBefore := map[int64][]string{}
	for _, id := range []int64{bank, hand} {
		before[id], _ = q.GetTransaction(ctx, id)
		tagsBefore[id], _ = q.ListTransactionTags(ctx, id)
	}

	// Date, amount and status stay the bank's; the rest comes from the hand row.
	token, err := s.MergeRows(ctx, wid, bank, hand, []string{"payee", "category", "memo", "tags"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.Get(ctx, bank)
	if err != nil {
		t.Fatal(err)
	}
	h := before[hand]
	if got.Date != "2026-11-26" || got.Amount != -1299 || got.Status != StatusCleared ||
		*got.PayeeID != h.PayeeID.Int64 || *got.CategoryID != h.CategoryID.Int64 || got.Memo != "Humble Choice" ||
		!slices.Equal(got.Tags, []string{"games", "subscriptions"}) || got.ImportRef != "eb:humble" || got.Info != "rif 1" {
		t.Errorf("merged = %+v", got)
	}
	if _, err := s.Get(ctx, hand); !errors.Is(err, ErrNotFound) {
		t.Errorf("the hand row is still there: %v", err)
	}
	if att, mail := links(t, raw); att != bank || mail != bank {
		t.Errorf("receipt on %d, mail on %d, want both on the kept row %d", att, mail, bank)
	}
	oldRef := func(row int64) {
		t.Helper()
		if refs, err := q.ListMergedImportRefs(ctx, acc); err != nil || len(refs) != 1 || refs[0].TransactionID != nullID(&row) {
			t.Errorf("merged refs = %+v (%v), want the old one on row %d", refs, err, row)
		}
	}
	oldRef(bank)

	if err := s.UndoMerge(ctx, wid, "another"); !errors.Is(err, ErrUndoStale) {
		t.Errorf("undo with another merge's token = %v, want ErrUndoStale", err)
	}
	if err := s.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	if got := flags(); !slices.Equal(got, flagged) {
		t.Errorf("the AI's flags = %+v, want %+v", got, flagged)
	}
	oldRef(hand)
	for _, id := range []int64{bank, hand} {
		row, err := q.GetTransaction(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if row != before[id] {
			t.Errorf("row %d = %+v, want %+v", id, row, before[id])
		}
		tags, _ := q.ListTransactionTags(ctx, id)
		if !slices.Equal(tags, tagsBefore[id]) {
			t.Errorf("row %d tags = %v, want %v", id, tags, tagsBefore[id])
		}
	}
	if att, mail := links(t, raw); att != hand || mail != hand {
		t.Errorf("receipt on %d, mail on %d, want both back on %d", att, mail, hand)
	}
	if until, _ := q.GetReviewSnoozeUntil(ctx, hand); until != "2026-12-01" {
		t.Errorf("snooze = %q, want it back", until)
	}
	if since, _ := q.GetReviewWaitingSince(ctx, hand); since != "2026-11-20T10:00:00Z" {
		t.Errorf("waiting since = %q, want it back", since)
	}
	if d, _ := q.ListDuplicateDismissalsFor(ctx, hand); len(d) != 1 {
		t.Errorf("dismissals = %v, want the pair back", d)
	}
	if ig, _ := q.ListIntegrityIgnoredFor(ctx, hand); !slices.Equal(ig, []string{"category_sign"}) {
		t.Errorf("integrity marks = %v, want the mark back", ig)
	}
	if err := s.UndoMerge(ctx, wid, token); !errors.Is(err, ErrNoMerge) {
		t.Errorf("a second undo = %v, want ErrNoMerge", err)
	}
}

// Undo never overwrites what changed on the kept row after the merge.
func TestUndoIsRefusedOnceTheKeptRowChanged(t *testing.T) {
	for name, change := range map[string]func(s *Service, wid, id int64) error{
		"status": func(s *Service, _, id int64) error { return s.SetStatus(context.Background(), id, StatusReconciled) },
		"tags": func(s *Service, wid, id int64) error {
			_, err := s.BulkSetTags(context.Background(), wid, []int64{id}, []string{"late"}, false)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, _, _, wid, _, bank, hand := mergePair(t)
			token, err := s.MergeRows(context.Background(), wid, bank, hand, []string{"memo"}, nil)
			if err != nil {
				t.Fatal(err)
			}
			if err := change(s, wid, bank); err != nil {
				t.Fatal(err)
			}
			if err := s.UndoMerge(context.Background(), wid, token); !errors.Is(err, ErrUndoChanged) {
				t.Fatalf("undo = %v, want ErrUndoChanged", err)
			}
		})
	}
}

// The Review's merge moves the dropped row's attachments instead of deleting
// their files, and ends the chance to undo the register's last merge.
func TestReviewMergeMovesAttachmentsAndEndsTheRegisterUndo(t *testing.T) {
	s, q, raw, wid, acc, bank, hand := mergePair(t)
	ctx := context.Background()
	x, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-01", Amount: -500})
	y, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-02", Amount: -500})
	token, err := s.MergeRows(ctx, wid, x.ID, y.ID, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Merge(ctx, wid, bank, hand); err != nil {
		t.Fatal(err)
	}
	if att, mail := links(t, raw); att != bank || mail != bank {
		t.Errorf("receipt on %d, mail on %d, want both on the kept row %d", att, mail, bank)
	}
	// The purger finds no attachment left on the dropped row to remove.
	if atts, _ := q.ListAttachmentsForTransaction(ctx, bank); len(atts) != 1 {
		t.Errorf("attachments of the kept row = %v, want the receipt", atts)
	}
	if err := s.UndoMerge(ctx, wid, token); !errors.Is(err, ErrNoMerge) {
		t.Errorf("undo after a Review merge = %v, want ErrNoMerge", err)
	}
}

func TestMergingRowsRefusesWhatItCannotMerge(t *testing.T) {
	s, q, raw, wid, acc, bank, hand := mergePair(t)
	ctx := context.Background()
	if _, err := s.MergeRows(ctx, wid, bank, hand, []string{"color"}, nil); !errors.Is(err, ErrMergeField) {
		t.Errorf("unknown field = %v", err)
	}
	other, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: wid, Name: "Card", Type: "card", CurrencyID: 1, Position: 2})
	elsewhere, _ := s.Create(ctx, wid, Input{AccountID: other.ID, Date: "2026-11-26", Amount: -1299})
	if _, err := s.MergeRows(ctx, wid, bank, elsewhere.ID, nil, nil); !errors.Is(err, ErrMergeAccounts) {
		t.Errorf("different accounts = %v", err)
	}
	split, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299, Splits: []Split{{Amount: -1299}}})
	if _, err := s.MergeRows(ctx, wid, bank, split.ID, nil, nil); !errors.Is(err, ErrMergeKind) {
		t.Errorf("split = %v", err)
	}
	leg, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299})
	if _, err := raw.ExecContext(ctx, `INSERT INTO transfers (txn_from_id, txn_to_id) VALUES (?, ?)`, leg.ID, elsewhere.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MergeRows(ctx, wid, leg.ID, hand, nil, nil); !errors.Is(err, ErrMergeKind) {
		t.Errorf("transfer = %v", err)
	}
	if _, err := s.MergeRows(ctx, wid+1, bank, hand, nil, nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("another wallet = %v", err)
	}
	// Nothing was merged, so nothing is there to undo.
	if err := s.UndoMerge(ctx, wid, "x"); !errors.Is(err, ErrNoMerge) {
		t.Errorf("undo = %v, want ErrNoMerge", err)
	}
}

// Both rows from the bank: the kept row has one ref, and the dropped one is
// recorded so the next sync does not bring the dropped row back; undo forgets
// only what its merge recorded.
func TestMergingTwoBankRowsKeepsTheDroppedRefImported(t *testing.T) {
	s, q, _, wid, acc := newMailReviewService(t)
	ctx := context.Background()
	a, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299, ImportRef: "eb:a"})
	b, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-27", Amount: -1299, ImportRef: "eb:b"})
	token, err := s.MergeRows(ctx, wid, a.ID, b.ID, []string{"date"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if refs := refsOf(t, q, acc); !slices.Equal(refs, []string{"eb:b"}) {
		t.Fatalf("merged refs = %v, want the dropped row's", refs)
	}
	if err := s.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	if refs := refsOf(t, q, acc); len(refs) != 0 {
		t.Fatalf("merged refs after undo = %v, want none", refs)
	}
	// The Review's merge records it too, and it is that merge's: undoing a
	// later merge that drops a row with the same ref leaves it.
	if err := s.Merge(ctx, wid, a.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	c, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-28", Amount: -1299, ImportRef: "eb:b"})
	if token, err = s.MergeRows(ctx, wid, a.ID, c.ID, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	if refs := refsOf(t, q, acc); !slices.Equal(refs, []string{"eb:b"}) {
		t.Fatalf("merged refs = %v, want the Review merge's kept", refs)
	}
}

// When one of the two is reconciled, the merge ends with its date, amount and
// status, whichever of the rows is kept, or it is refused and changes nothing.
func TestMergeKeepsWhatIsReconciled(t *testing.T) {
	const kept, dropped = 0, 1
	for _, tc := range []struct {
		name       string
		reconciled []int // which of the two rows
		take       []string
		want       error
	}{
		{"the kept one", []int{kept}, nil, nil},
		{"the kept one, with words of the other", []int{kept}, []string{"memo", "tags", "payee", "category"}, nil},
		{"the kept one, with the other's date", []int{kept}, []string{"date"}, ErrMergeLocked},
		{"the kept one, with the other's amount", []int{kept}, []string{"amount"}, ErrMergeLocked},
		{"the kept one, with the other's status", []int{kept}, []string{"status"}, ErrMergeLocked},
		{"the dropped one", []int{dropped}, []string{"date", "amount", "status"}, nil},
		{"the dropped one, with words of the kept", []int{dropped}, nil, ErrMergeLocked},
		{"the dropped one, without its date", []int{dropped}, []string{"amount", "status"}, ErrMergeLocked},
		{"the dropped one, without its amount", []int{dropped}, []string{"date", "status"}, ErrMergeLocked},
		{"the dropped one, without its status", []int{dropped}, []string{"date", "amount"}, ErrMergeLocked},
		{"both", []int{kept, dropped}, []string{"date"}, nil},
		{"neither", nil, []string{"date"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, q, _, wid, _, bank, hand := mergePair(t)
			ctx := context.Background()
			ids := []int64{bank, hand}
			var was [2]db.Transaction
			for _, i := range tc.reconciled {
				if err := s.SetStatus(ctx, ids[i], StatusReconciled); err != nil {
					t.Fatal(err)
				}
			}
			for i, id := range ids {
				was[i], _ = q.GetTransaction(ctx, id)
			}
			if _, err := s.MergeRows(ctx, wid, bank, hand, tc.take, nil); !errors.Is(err, tc.want) {
				t.Fatalf("merge = %v, want %v", err, tc.want)
			}
			got, err := q.GetTransaction(ctx, bank)
			if err != nil {
				t.Fatal(err)
			}
			if tc.want != nil {
				if other, err := q.GetTransaction(ctx, hand); err != nil || other != was[dropped] || got != was[kept] {
					t.Errorf("a refused merge left %+v and %+v (%v)", got, other, err)
				}
				return
			}
			if len(tc.reconciled) == 1 {
				one := was[tc.reconciled[0]]
				if got.Date != one.Date || got.Amount != one.Amount || got.Status != StatusReconciled {
					t.Errorf("merged = %+v, want the date, amount and status of %+v", got, one)
				}
			}
			if len(tc.reconciled) == 2 && got.Status != StatusReconciled {
				t.Errorf("status = %d, want reconciled", got.Status)
			}
		})
	}
}

// The merge window leaves out a field equal in both: the values count, not the
// fields named.
func TestMergeLockGoesByTheValues(t *testing.T) {
	s, _, wid, acc := newTestService(t)
	ctx := context.Background()
	keep, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299})
	drop, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: StatusReconciled})
	if _, err := s.MergeRows(ctx, wid, keep.ID, drop.ID, []string{"status"}, nil); err != nil {
		t.Errorf("merge = %v, want it made", err)
	}
}

// A merge on Review that is refused, or that fails at its last step, changes
// nothing.
func TestReviewMergeAllOrNothing(t *testing.T) {
	s, q, raw, wid, acc, _, hand := mergePair(t)
	ctx := context.Background()
	keep, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-29", Amount: -1349})
	if err := q.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{ImportRef: "eb:x", ID: hand, WalletID: wid}); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(ctx, `CREATE TRIGGER stuck BEFORE DELETE ON transactions BEGIN SELECT RAISE(ABORT, 'stuck'); END`); err != nil {
		t.Fatal(err)
	}
	if err := s.Merge(ctx, wid, keep.ID, hand); err == nil {
		t.Fatal("the merge was made")
	}
	if r, err := q.GetTransaction(ctx, keep.ID); err != nil || r.ImportRef != "" {
		t.Errorf("the failed merge gave the kept row %q (%v)", r.ImportRef, err)
	}
	if att, mail := links(t, raw); att != hand || mail != hand {
		t.Errorf("receipt on %d, mail on %d, want both still on %d", att, mail, hand)
	}
}

// A merge on Review that would delete a reconciled row changes nothing, whatever
// the limit.
func TestReviewMergeRefusedForAReconciledRow(t *testing.T) {
	s, q, wid, acc := newTestService(t)
	ctx := context.Background()
	hand, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-26", Amount: -1299, Status: StatusReconciled})
	bank, _ := s.Create(ctx, wid, Input{AccountID: acc, Date: "2026-11-27", Amount: -1299, Status: StatusReconciled, ImportRef: "eb:a"})
	for _, ctx := range []context.Context{ctx, reconciled.WithLimit(ctx, wid, 0), reconciled.WithLimit(ctx, wid, 9)} {
		if err := s.Merge(ctx, wid, hand.ID, bank.ID); !errors.Is(err, ErrMergeReconciled) {
			t.Fatalf("Merge = %v, want ErrMergeReconciled", err)
		}
	}
	if r, err := q.GetTransaction(ctx, hand.ID); err != nil || r.ImportRef != "" {
		t.Errorf("the refused merge gave the kept row %q (%v)", r.ImportRef, err)
	}
	if days, err := q.ListImportRefDays(ctx, acc); err != nil || len(days) != 0 {
		t.Errorf("the refused merge kept a day: %+v (%v)", days, err)
	}
}

// Info, payment mode and vehicle are fields of the merge. A page from before they
// were names none of them: what only one row has stays, and two values are refused
// rather than one lost unseen.
func TestMergeSettlesInfoPaymentModeAndVehicle(t *testing.T) {
	type values struct {
		info string
		mode int
		car  int // 0 is none
		memo string
	}
	all := []string{"info", "paymentMode", "vehicle"}
	const fill = "d=45210 v=38.2"
	for _, tc := range []struct {
		name          string
		kept, dropped values
		take, keep    []string
		want          values
		refused       bool
	}{
		{"taken", values{"a", 6, 1, ""}, values{"b", 4, 2, ""}, all, nil, values{"b", 4, 2, ""}, false},
		{"taken, though empty", values{"a", 6, 1, ""}, values{}, all, nil, values{}, false},
		{"kept", values{"a", 6, 1, ""}, values{"b", 4, 2, ""}, nil, all, values{"a", 6, 1, ""}, false},
		{"kept, though empty", values{}, values{"b", 4, 2, ""}, nil, all, values{}, false},
		{"not named, only the dropped one's", values{}, values{"b", 4, 2, ""}, nil, nil, values{"b", 4, 2, ""}, false},
		{"not named, only the kept one's", values{"a", 6, 1, ""}, values{}, nil, nil, values{"a", 6, 1, ""}, false},
		{"not named, the same", values{"a", 6, 1, ""}, values{" a", 6, 1, ""}, nil, nil, values{"a", 6, 1, ""}, false},
		{"not named, the same but for a byte order mark", values{info: "a"}, values{info: "\ufeffa\u00a0"}, nil, nil, values{info: "a"}, false},
		{"not named, a fill, the same but for a byte order mark", values{memo: fill}, values{car: 1, memo: "\ufeff" + fill}, nil, nil, values{car: 1, memo: fill}, false},
		{"not named, two infos", values{info: "a"}, values{info: "b"}, nil, nil, values{}, true},
		{"not named, two payment modes", values{mode: 6}, values{mode: 4}, nil, nil, values{}, true},
		{"not named, two vehicles", values{car: 1}, values{car: 2}, nil, nil, values{}, true},
		{"a fill and its memo", values{memo: "ENI"}, values{car: 1, memo: fill}, []string{"vehicle", "memo"}, nil, values{car: 1, memo: fill}, false},
		{"a fill without its memo", values{memo: "ENI"}, values{car: 1, memo: fill}, []string{"vehicle"}, nil, values{}, true},
		{"a fill's memo without the vehicle", values{memo: "ENI"}, values{car: 1, memo: fill}, []string{"memo"}, []string{"vehicle"}, values{}, true},
		{"not named, a fill without its memo", values{memo: "ENI"}, values{car: 1, memo: fill}, nil, nil, values{}, true},
		{"not named, a fill and its memo", values{memo: "ENI"}, values{car: 1, memo: fill}, []string{"memo"}, nil, values{car: 1, memo: fill}, false},
		{"not named, a kept fill without its memo", values{car: 1, memo: fill}, values{memo: "ENI"}, []string{"memo"}, nil, values{}, true},
		{"one vehicle, another memo", values{car: 1, memo: fill}, values{car: 1, memo: "ENI"}, []string{"memo"}, nil, values{car: 1, memo: "ENI"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, q, wid, acc := newTestService(t)
			ctx := context.Background()
			cars := []*int64{nil}
			for _, name := range []string{"Car", "Van"} {
				v, err := q.InsertVehicle(ctx, db.InsertVehicleParams{WalletID: wid, Name: name})
				if err != nil {
					t.Fatal(err)
				}
				cars = append(cars, &v.ID)
			}
			var ids [2]int64
			for i, v := range []values{tc.kept, tc.dropped} {
				tx, err := s.Create(ctx, wid, Input{
					AccountID: acc, Date: "2026-05-01", Amount: -4000, Info: v.info, PaymentMode: v.mode, VehicleID: cars[v.car], Memo: v.memo,
				})
				if err != nil {
					t.Fatal(err)
				}
				ids[i] = tx.ID
			}
			_, err := s.MergeRows(ctx, wid, ids[0], ids[1], tc.take, tc.keep)
			if tc.refused {
				if _, gone := s.Get(ctx, ids[1]); !errors.Is(err, ErrMergeUnsettled) || gone != nil {
					t.Fatalf("merge = %v, the other row %v, want it refused", err, gone)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got, err := s.Get(ctx, ids[0])
			if err != nil {
				t.Fatal(err)
			}
			car := slices.IndexFunc(cars, func(id *int64) bool {
				return (id == nil) == (got.VehicleID == nil) && (id == nil || *id == *got.VehicleID)
			})
			if have := (values{got.Info, got.PaymentMode, car, got.Memo}); have != tc.want {
				t.Errorf("merged = %+v, want %+v", have, tc.want)
			}
		})
	}
}

// A merge with one reconciled row counts as an edit of it only when it is one.
func TestMergeCountsAReconciledRowWhenItChanges(t *testing.T) {
	words := []string{"payee", "category", "memo", "tags"}
	for _, tc := range []struct {
		name       string
		reconciled string
		take       []string
		most       int // the reconciled rows it touches
	}{
		{"the kept one, unchanged", "bank", nil, 0},
		{"the kept one, with the other's memo", "bank", []string{"memo"}, 1},
		{"the kept one, with the other's payee", "bank", []string{"payee"}, 1},
		{"the kept one, with the other's category", "bank", []string{"category"}, 1},
		{"the kept one, with the other's tags", "bank", []string{"tags"}, 1},
		{"the kept one, with the other's info", "bank", []string{"info"}, 1},
		{"the kept one, with the other's payment mode", "bank", []string{"paymentMode"}, 1},
		{"the dropped one, whole", "hand", append(words, "date", "amount", "status", "info", "paymentMode"), 0},
		{"the dropped one, without its memo", "hand", []string{"payee", "category", "tags", "date", "amount", "status", "info", "paymentMode"}, 1},
		{"both", "both", nil, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _, _, wid, _, bank, hand := mergePair(t)
			for name, id := range map[string]int64{"bank": bank, "hand": hand} {
				if tc.reconciled == name || tc.reconciled == "both" {
					if err := s.SetStatus(context.Background(), id, StatusReconciled); err != nil {
						t.Fatal(err)
					}
				}
			}
			merge := func(most int) error {
				_, err := s.MergeRows(reconciled.WithLimit(context.Background(), wid, most), wid, bank, hand, tc.take, nil)
				return err
			}
			var refused *reconciled.Refused
			if tc.most > 0 {
				if err := merge(tc.most - 1); !errors.As(err, &refused) || refused.Count != tc.most {
					t.Fatalf("limit %d = %v, want it refused for %d", tc.most-1, err, tc.most)
				}
			}
			if err := merge(tc.most); err != nil {
				t.Errorf("limit %d = %v, want it made", tc.most, err)
			}
		})
	}
}

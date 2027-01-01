package backup

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/importer"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
)

// counts returns the per-wallet entity counts used to compare two wallets.
func counts(t *testing.T, q *db.Queries, walletID int64) map[string]int {
	t.Helper()
	ctx := context.Background()
	m := map[string]int{}
	curs, _ := q.ListCurrenciesForWallet(ctx, walletID)
	m["currencies"] = len(curs)
	accts, _ := q.ListAccountsForWallet(ctx, walletID)
	m["accounts"] = len(accts)
	pays, _ := q.ListPayeesForWallet(ctx, walletID)
	m["payees"] = len(pays)
	cats, _ := q.ListCategoriesForWallet(ctx, walletID)
	m["categories"] = len(cats)
	tags, _ := q.ListTagsForWallet(ctx, walletID)
	m["tags"] = len(tags)
	tpls, _ := q.ListTemplatesForWallet(ctx, walletID)
	m["templates"] = len(tpls)
	scheds, _ := q.ListSchedulesForWallet(ctx, walletID)
	m["schedules"] = len(scheds)
	asgs, _ := q.ListAssignmentsForWallet(ctx, walletID)
	m["assignments"] = len(asgs)
	budgets, _ := q.ListBudgetsForWallet(ctx, walletID)
	m["budgets"] = len(budgets)
	transfers, _ := q.ListTransfersForWallet(ctx, walletID)
	m["transfers"] = len(transfers)
	txns, splits, linked := 0, 0, 0
	for _, a := range accts {
		rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: a.ID, Limit: 1000, Offset: 0})
		txns += len(rows)
		for _, r := range rows {
			if r.TemplateID.Valid {
				linked++
			}
			sp, _ := q.ListSplits(ctx, r.ID)
			splits += len(sp)
		}
	}
	m["transactions"] = txns
	m["splits"] = splits
	m["linked"] = linked
	return m
}

// balancesByName returns future balances keyed by account name.
func balancesByName(t *testing.T, st *store.Store, q *db.Queries, walletID int64) map[string]int64 {
	t.Helper()
	ctx := context.Background()
	txns := transaction.NewService(st.Write())
	accts, _ := q.ListAccountsForWallet(ctx, walletID)
	out := map[string]int64{}
	for _, a := range accts {
		_, summary, err := txns.Register(ctx, a.ID)
		if err != nil {
			t.Fatalf("Register(%s): %v", a.Name, err)
		}
		out[a.Name] = summary.Future
	}
	return out
}

func TestBackupRestoreRoundTrip(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})

	// Populate a wallet with the importer's golden fixture (covers every entity).
	f, err := os.Open("../importer/testdata/sample.xhb")
	if err != nil {
		t.Fatalf("open fixture: %v", err)
	}
	defer func() { _ = f.Close() }()
	x, err := importer.ParseXHB(f)
	if err != nil {
		t.Fatalf("ParseXHB: %v", err)
	}
	imp, err := importer.NewService(st.Write()).ImportXHB(ctx, user.ID, x)
	if err != nil {
		t.Fatalf("ImportXHB: %v", err)
	}
	origID := imp.WalletID

	// A transaction a schedule posted keeps its template (#546); a HomeBank
	// file records no such link, so one is made here.
	tpls, _ := q.ListTemplatesForWallet(ctx, origID)
	accts, _ := q.ListAccountsForWallet(ctx, origID)
	rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: accts[0].ID, Limit: 1, Offset: 0})
	if err := q.SetTransactionTemplate(ctx, db.SetTransactionTemplateParams{
		TemplateID: sql.NullInt64{Int64: tpls[0].ID, Valid: true}, ID: rows[0].ID,
	}); err != nil {
		t.Fatal(err)
	}

	// A rule's account condition, info and tags (#566): HomeBank has none of
	// them, so the first rule gets all three here.
	asgs, _ := q.ListAssignmentsForWallet(ctx, origID)
	a0 := asgs[0]
	if err := q.UpdateAssignment(ctx, db.UpdateAssignmentParams{
		MatchField: a0.MatchField, MatchType: a0.MatchType, Pattern: a0.Pattern, CaseSensitive: a0.CaseSensitive,
		MatchAccountID: sql.NullInt64{Int64: accts[0].ID, Valid: true}, SetPayeeID: a0.SetPayeeID,
		SetCategoryID: a0.SetCategoryID, SetPaymentMode: a0.SetPaymentMode,
		SetInfo:       sql.NullString{String: "0042", Valid: true},
		ApplyOnManual: a0.ApplyOnManual, ApplyOnImport: a0.ApplyOnImport, ID: a0.ID,
	}); err != nil {
		t.Fatal(err)
	}
	// A bank account's BIC (#775), which HomeBank has no field for.
	if _, err := st.Write().ExecContext(ctx, "UPDATE accounts SET bic = 'BPMOIT22XXX' WHERE id = ?", accts[0].ID); err != nil {
		t.Fatal(err)
	}
	tag, _ := q.InsertTag(ctx, db.InsertTagParams{WalletID: origID, Name: "rule-tag"})
	if err := q.AddAssignmentTag(ctx, db.AddAssignmentTagParams{AssignmentID: a0.ID, TagID: tag.ID}); err != nil {
		t.Fatal(err)
	}

	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, origID)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}

	// Round-trip through JSON to simulate a downloaded/uploaded file.
	data, err := json.Marshal(doc)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var restored Document
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	newID, err := svc.Restore(ctx, user.ID, &restored)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if newID == origID {
		t.Fatal("restore must create a new wallet")
	}

	// Identical entity counts.
	origCounts := counts(t, q, origID)
	newCounts := counts(t, q, newID)
	for k, v := range origCounts {
		if newCounts[k] != v {
			t.Fatalf("count[%s] = %d, want %d (orig=%+v new=%+v)", k, newCounts[k], v, origCounts, newCounts)
		}
	}
	// Sanity: the fixture really did exercise every entity type.
	for _, k := range []string{"currencies", "accounts", "payees", "categories", "tags",
		"transactions", "transfers", "templates", "schedules", "assignments", "budgets", "splits", "linked"} {
		if origCounts[k] == 0 {
			t.Fatalf("fixture has no %s; round-trip is not meaningfully testing it", k)
		}
	}

	// The first rule keeps its account (the restored one of the same name),
	// its info and its tag.
	newAsgs, _ := q.ListAssignmentsForWallet(ctx, newID)
	newAccts, _ := q.ListAccountsForWallet(ctx, newID)
	var sameAcc int64
	for _, a := range newAccts {
		if a.Name == accts[0].Name {
			sameAcc = a.ID
		}
	}
	n0 := newAsgs[0]
	if !n0.MatchAccountID.Valid || n0.MatchAccountID.Int64 != sameAcc || n0.SetInfo.String != "0042" {
		t.Fatalf("restored rule = account %v info %v, want %d and 0042", n0.MatchAccountID, n0.SetInfo, sameAcc)
	}
	ruleTags, _ := q.ListAssignmentTagsForWallet(ctx, newID)
	if len(ruleTags) != 1 || ruleTags[0].AssignmentID != n0.ID || ruleTags[0].Name != "rule-tag" {
		t.Fatalf("restored rule tags = %+v", ruleTags)
	}
	for _, a := range newAccts {
		if a.ID == sameAcc && a.Bic != "BPMOIT22XXX" {
			t.Fatalf("restored BIC = %q, want BPMOIT22XXX", a.Bic)
		}
	}

	// Identical per-account balances.
	origBal := balancesByName(t, st, q, origID)
	newBal := balancesByName(t, st, q, newID)
	for name, bal := range origBal {
		if newBal[name] != bal {
			t.Fatalf("balance[%s] = %d, want %d", name, newBal[name], bal)
		}
	}
	// And the known golden balances survive.
	want := map[string]int64{"Checking": 19500, "Savings": 7500, "USD Wallet": 20000}
	for name, bal := range want {
		if newBal[name] != bal {
			t.Fatalf("restored balance[%s] = %d, want %d", name, newBal[name], bal)
		}
	}
}

// TestBackupRestoreAttachments verifies attachment metadata and file bytes
// survive an export → JSON → restore cycle into a fresh wallet.
func TestBackupRestoreAttachments(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ",", GroupChar: ".", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: w.ID, Name: "A", Type: "checking", CurrencyID: cur.ID, Position: 1,
	})
	ts := transaction.NewService(st.Write())
	txn, err := ts.Create(ctx, w.ID, transaction.Input{AccountID: acc.ID, Date: "2026-01-01", Amount: -1000})
	if err != nil {
		t.Fatalf("create txn: %v", err)
	}

	att := attachment.NewService(st.Write(), t.TempDir())
	content := []byte("PDF-bytes-\x00\x01\x02 receipt")
	if _, err := att.Create(ctx, w.ID, txn.ID, "receipt.pdf", "application/pdf", bytes.NewReader(content)); err != nil {
		t.Fatalf("create attachment: %v", err)
	}

	svc := NewService(st.Write())
	svc.SetAttachments(att)
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	if len(doc.Attachments) != 1 || doc.Attachments[0].Filename != "receipt.pdf" ||
		doc.Attachments[0].Size != int64(len(content)) {
		t.Fatalf("exported attachments = %+v", doc.Attachments)
	}

	data, _ := json.Marshal(doc)
	var restored Document
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	newID, err := svc.Restore(ctx, user.ID, &restored)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}

	rows, err := q.ListAttachmentsForWallet(ctx, newID)
	if err != nil {
		t.Fatalf("list restored attachments: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("restored attachments = %d, want 1", len(rows))
	}
	r := rows[0]
	if r.Filename != "receipt.pdf" || r.ContentType != "application/pdf" || r.Size != int64(len(content)) || r.WalletID != newID {
		t.Fatalf("restored metadata = %+v", r)
	}
	got, err := att.Bytes(newID, r.StorageKey)
	if err != nil {
		t.Fatalf("read restored file: %v", err)
	}
	if !bytes.Equal(got, content) {
		t.Fatalf("restored bytes differ: %q vs %q", got, content)
	}
}

// TestExportToWritesWhatExportHolds compares the streamed backup with the
// document encoded whole, byte for byte.
func TestExportToWritesWhatExportHolds(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer func() { _ = st.Close() }()
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := st.Write().Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	w, err := db.New(st.Write()).CreateWallet(ctx, db.CreateWalletParams{Title: "Casa & <più>"})
	if err != nil {
		t.Fatal(err)
	}
	exec(`PRAGMA foreign_keys = OFF`) // attachments without their transactions
	files := t.TempDir()
	att := attachment.NewService(st.Write(), files)
	svc := NewService(st.Write())
	svc.SetAttachments(att)

	same := func(name string) {
		t.Helper()
		var want, got bytes.Buffer
		for range 5 { // both must be made in the same second
			want.Reset()
			got.Reset()
			doc, err := svc.Export(ctx, w.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.NewEncoder(&want).Encode(doc); err != nil {
				t.Fatal(err)
			}
			write, err := svc.ExportTo(ctx, w.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := write(&got); err != nil {
				t.Fatal(err)
			}
			if bytes.Equal(want.Bytes(), got.Bytes()) {
				return
			}
		}
		t.Errorf("%s:\n got %s\nwant %s", name, got.Bytes(), want.Bytes())
	}
	add := func(key, filename string, data []byte) {
		t.Helper()
		if err := att.Put(w.ID, key, data); err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO attachments (wallet_id, transaction_id, filename, content_type, size, storage_key)
			VALUES (?, 1, ?, 'image/png', ?, ?)`, w.ID, filename, len(data), key)
	}
	same("no attachments")
	add("one", `a "b" <c>.png`, []byte{0xfb, 0xff, 0xbf, 0})
	same("one attachment")
	add("two", "empty.png", nil)
	exec(`INSERT INTO vehicles (wallet_id, name) VALUES (?, 'Panda & <co>')`, w.ID)
	same("attachments and a vehicle")

	exec(`INSERT INTO attachments (wallet_id, transaction_id, filename, content_type, size, storage_key)
		VALUES (?, 1, 'gone.pdf', 'application/pdf', 1, 'gone')`, w.ID)
	if _, err := svc.ExportTo(ctx, w.ID); !errors.Is(err, errAttachmentMissing) || strings.Contains(err.Error(), files) {
		t.Errorf("a missing file = %v, want it before the first byte and without its path", err)
	}
}

// TestBackupRestoreGoals verifies savings goals and their signed contributions
// survive an export → JSON → restore cycle, with the optional linked account
// remapped to the restored wallet.
func TestBackupRestoreGoals(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ",", GroupChar: ".", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: w.ID, Name: "Savings", Type: "savings", CurrencyID: cur.ID, Position: 1,
	})

	gs := goal.NewService(st.Write())
	date := "2026-12-31"
	g, err := gs.Create(ctx, w.ID, goal.Input{
		Name: "New laptop", TargetAmount: 150000, TargetDate: &date, AccountID: &acc.ID, Note: "for work",
	})
	if err != nil {
		t.Fatalf("create goal: %v", err)
	}
	if _, err := gs.AddContribution(ctx, w.ID, g.ID, "2026-02-01", 60000, "first"); err != nil {
		t.Fatalf("add contribution: %v", err)
	}
	if _, err := gs.AddContribution(ctx, w.ID, g.ID, "2026-03-01", -10000, "oops"); err != nil {
		t.Fatalf("withdraw contribution: %v", err)
	}
	_, err = gs.CreateRepeat(ctx, w.ID, g.ID, goal.RepeatInput{
		Date: "2099-01-31", Amount: 500, Note: "monthly", Unit: "month", EveryN: 2,
	})
	if err != nil {
		t.Fatalf("create repeat: %v", err)
	}
	// One some way along with an end date, and one until reached.
	end := "2100-12-31"
	for _, in := range []goal.RepeatInput{
		{Date: "2099-02-01", Amount: -100, Unit: "week", EveryN: 1, EndDate: &end},
		{Date: "2099-03-01", Amount: 700, Unit: "day", EveryN: 3, UntilReached: true},
	} {
		if _, err := gs.CreateRepeat(ctx, w.ID, g.ID, in); err != nil {
			t.Fatalf("create repeat: %v", err)
		}
	}
	if _, err := st.Write().ExecContext(ctx, `UPDATE goal_repeats SET done = 4 WHERE amount = -100`); err != nil {
		t.Fatal(err)
	}
	wantRepeats, err := gs.Repeats(ctx, w.ID, g.ID)
	if err != nil || len(wantRepeats) != 3 {
		t.Fatalf("repeats = %+v, %v", wantRepeats, err)
	}
	if _, err := st.Write().ExecContext(ctx, `UPDATE goal_contributions SET scheduled = 1 WHERE amount = 60000`); err != nil {
		t.Fatal(err)
	}
	if _, err := gs.Close(ctx, w.ID, g.ID, "2026-04-01"); err != nil {
		t.Fatalf("close goal: %v", err)
	}

	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	if len(doc.Goals) != 1 || len(doc.Goals[0].Contributions) != 2 {
		t.Fatalf("exported goals = %+v", doc.Goals)
	}

	data, _ := json.Marshal(doc)
	var restored Document
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	newID, err := svc.Restore(ctx, user.ID, &restored)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}

	goals, err := gs.List(ctx, newID)
	if err != nil {
		t.Fatalf("list restored goals: %v", err)
	}
	if len(goals) != 1 {
		t.Fatalf("restored goals = %d, want 1", len(goals))
	}
	rg := goals[0]
	repeats, err := gs.Repeats(ctx, newID, rg.ID)
	if err != nil || len(repeats) != len(wantRepeats) {
		t.Fatalf("restored repeats = %+v, %v", repeats, err)
	}
	for i, want := range wantRepeats {
		want.ID, want.GoalID = repeats[i].ID, rg.ID
		if !reflect.DeepEqual(repeats[i], want) {
			t.Fatalf("restored repeat = %+v, want %+v", repeats[i], want)
		}
	}
	for name, spoil := range map[string]func(*GoalRepeat){
		"date":  func(r *GoalRepeat) { r.StartDate = "abc" },
		"done":  func(r *GoalRepeat) { r.Done = 2e14 },
		"year":  func(r *GoalRepeat) { r.Done = 60_000 },
		"end":   func(r *GoalRepeat) { r.EndDate = "soon" },
		"unit":  func(r *GoalRepeat) { r.Unit = "hour" },
		"every": func(r *GoalRepeat) { r.EveryN = 1001 },
	} {
		var bad Document
		_ = json.Unmarshal(data, &bad)
		spoil(&bad.Goals[0].Repeats[0])
		if _, err := svc.Restore(ctx, user.ID, &bad); !errors.Is(err, goal.ErrBadRepeat) {
			t.Errorf("restore with a bad %s: %v", name, err)
		}
	}
	moved, err := gs.Contributions(ctx, newID, rg.ID)
	if err != nil || len(moved) != 2 || moved[0].Scheduled || !moved[1].Scheduled {
		t.Fatalf("restored contributions = %+v, %v", moved, err)
	}
	if rg.Name != "New laptop" || rg.TargetAmount != 150000 || rg.Note != "for work" {
		t.Fatalf("restored goal = %+v", rg)
	}
	if rg.TargetDate == nil || *rg.TargetDate != date {
		t.Fatalf("restored targetDate = %v, want %s", rg.TargetDate, date)
	}
	if rg.ClosedOn == nil || *rg.ClosedOn != "2026-04-01" {
		t.Fatalf("restored closedOn = %v, want 2026-04-01", rg.ClosedOn)
	}
	// Saved total = 60000 − 10000: both contributions survived with their signs.
	if rg.Saved != 50000 {
		t.Fatalf("restored saved = %d, want 50000", rg.Saved)
	}
	// The optional linked account was remapped into the new wallet.
	newAccts, _ := q.ListAccountsForWallet(ctx, newID)
	if len(newAccts) != 1 || rg.AccountID == nil || *rg.AccountID != newAccts[0].ID {
		t.Fatalf("restored accountId = %v, new accounts = %+v", rg.AccountID, newAccts)
	}
	contribs, err := gs.Contributions(ctx, newID, rg.ID)
	if err != nil {
		t.Fatalf("list restored contributions: %v", err)
	}
	if len(contribs) != 2 {
		t.Fatalf("restored contributions = %d, want 2", len(contribs))
	}
}

// A vehicle and each transaction's link to it survive a round trip (#528): the
// backup used to leave both out, so the restored wallet's vehicle report was empty.
func TestBackupRestoreVehicles(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ",", GroupChar: ".", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: w.ID, Name: "Checking", Type: "bank", CurrencyID: cur.ID, Position: 1,
	})
	car, err := q.InsertVehicle(ctx, db.InsertVehicleParams{WalletID: w.ID, Name: "Car", Plate: "AB123CD", Notes: "blue"})
	if err != nil {
		t.Fatalf("insert vehicle: %v", err)
	}
	if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2026-09-01", Amount: -5000, Memo: "d=1000 v=30",
		VehicleID: sql.NullInt64{Int64: car.ID, Valid: true},
	}); err != nil {
		t.Fatalf("insert fuel: %v", err)
	}
	if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2026-09-02", Amount: -300, Memo: "coffee",
	}); err != nil {
		t.Fatalf("insert coffee: %v", err)
	}

	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	data, _ := json.Marshal(doc)
	var restored Document
	if err := json.Unmarshal(data, &restored); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	newID, err := svc.Restore(ctx, user.ID, &restored)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}

	vehicles, _ := q.ListVehiclesForWallet(ctx, newID)
	if len(vehicles) != 1 || vehicles[0].Name != "Car" || vehicles[0].Plate != "AB123CD" || vehicles[0].Notes != "blue" {
		t.Fatalf("restored vehicles = %+v", vehicles)
	}
	newAccts, _ := q.ListAccountsForWallet(ctx, newID)
	rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{
		AccountID: newAccts[0].ID, Limit: 10,
	})
	linked := map[string]sql.NullInt64{}
	for _, r := range rows {
		linked[r.Memo] = r.VehicleID
	}
	if v := linked["d=1000 v=30"]; !v.Valid || v.Int64 != vehicles[0].ID {
		t.Fatalf("fuel transaction vehicle = %+v, want %d", v, vehicles[0].ID)
	}
	if v := linked["coffee"]; v.Valid {
		t.Fatalf("coffee has a vehicle: %+v", v)
	}
}

// A backup written before vehicles were included still restores.
func TestRestoreBackupWithoutVehicles(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	old := `{"version":1,"wallet":{"title":"Old"},
	  "currencies":[{"id":1,"isoCode":"EUR","name":"Euro","symbol":"€","decimalChar":",","groupChar":".","fracDigits":2,"isBase":true,"rate":1}],
	  "accounts":[{"id":1,"name":"Checking","type":"bank","currencyId":1}],
	  "transactions":[{"id":1,"accountId":1,"date":"2026-09-01","amount":-5000,"memo":"fuel"}]}`
	var doc Document
	if err := json.Unmarshal([]byte(old), &doc); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	newID, err := NewService(st.Write()).Restore(ctx, user.ID, &doc)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if vs, _ := q.ListVehiclesForWallet(ctx, newID); len(vs) != 0 {
		t.Fatalf("vehicles = %+v, want none", vs)
	}
}

// The bank's day of a reconciled row that keeps its own date (import_ref_days)
// comes back with the wallet: the next sync still finds the row by it.
func TestBackupRestoreBankDay(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: w.ID, IsoCode: "EUR", FracDigits: 2, IsBase: 1, Rate: 1})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "Checking", Type: "bank", CurrencyID: cur.ID, Position: 1})
	for _, ref := range []string{"enablebanking:1", ""} {
		if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: w.ID, AccountID: acc.ID, Date: "2026-10-13", Amount: -643, Status: 2, ImportRef: ref,
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{AccountID: acc.ID, ImportRef: "enablebanking:1", Day: "2026-10-16", Booked: 1}); err != nil {
		t.Fatal(err)
	}

	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(doc)
	var again Document
	if err := json.Unmarshal(raw, &again); err != nil {
		t.Fatal(err)
	}
	// Written by hand: a day for no ref, which every row without one would
	// share, and one that is not a day.
	again.Transactions = append(again.Transactions,
		Transaction{ID: 98, AccountID: acc.ID, Date: "2026-10-13", Amount: -643, BankDay: "2026-10-16"},
		Transaction{ID: 99, AccountID: acc.ID, Date: "2026-10-13", Amount: -643, ImportRef: "enablebanking:2", BankDay: "soon"})
	newID, err := svc.Restore(ctx, user.ID, &again)
	if err != nil {
		t.Fatal(err)
	}
	accts, _ := q.ListAccountsForWallet(ctx, newID)
	days, err := q.ListImportRefDays(ctx, accts[0].ID)
	if err != nil || len(days) != 1 || days[0].ImportRef != "enablebanking:1" || days[0].Day != "2026-10-16" {
		t.Fatalf("restored bank days = %+v, %v", days, err)
	}
}

// What the bank had not booked is still so after a restore, whatever the status
// says. A backup from before this was written goes by the status, as then.
func TestBackupRestorePendingRefs(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: w.ID, IsoCode: "EUR", FracDigits: 2, IsBase: 1, Rate: 1})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "Checking", Type: "bank", CurrencyID: cur.ID, Position: 1})
	for ref, status := range map[string]int64{
		"enablebanking:booked": 1, "enablebanking:pending": 0, "enablebanking:pending-reconciled": 2, "enablebanking:reconciled": 2, "simplefin:1": 1, "": 1,
	} {
		if _, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: w.ID, AccountID: acc.ID, Date: "2026-10-13", Amount: -643, Status: status, ImportRef: ref,
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, ref := range []string{"enablebanking:pending", "enablebanking:pending-reconciled"} {
		if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: acc.ID, ImportRef: ref}); err != nil {
			t.Fatal(err)
		}
	}
	// Three were given another date: the bank's is kept, and two had not booked.
	// Of those the reconciled one counts as booked.
	for ref, booked := range map[string]int64{"enablebanking:pending": 0, "enablebanking:pending-reconciled": 1, "enablebanking:booked": 1} {
		if err := q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{AccountID: acc.ID, ImportRef: ref, Day: "2026-10-12", Booked: booked}); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(doc)
	for _, tc := range []struct {
		name string
		old  bool
		want []string
	}{
		{"now", false, []string{"enablebanking:pending", "enablebanking:pending-reconciled"}},
		{"from before", true, []string{"enablebanking:booked", "enablebanking:pending"}},
	} {
		var again Document
		if err := json.Unmarshal(raw, &again); err != nil {
			t.Fatal(err)
		}
		for i := range again.Transactions {
			if tc.old {
				again.Transactions[i].BankPending = nil
			}
		}
		newID, err := svc.Restore(ctx, user.ID, &again)
		if err != nil {
			t.Fatal(err)
		}
		accts, _ := q.ListAccountsForWallet(ctx, newID)
		refs, err := q.ListPendingImportRefs(ctx, accts[0].ID)
		slices.Sort(refs)
		if err != nil || !slices.Equal(refs, tc.want) {
			t.Errorf("%s: pending = %v (%v), want %v", tc.name, refs, err, tc.want)
		}
		days, err := q.ListImportRefDays(ctx, accts[0].ID)
		if err != nil || len(days) != 3 {
			t.Errorf("%s: days = %+v (%v), want three", tc.name, days, err)
		}
		for _, d := range days {
			if booked := tc.old || d.ImportRef != "enablebanking:pending"; (d.Booked == 1) != booked {
				t.Errorf("%s: day %+v, want booked %v", tc.name, d, booked)
			}
		}
	}
}

// A row that was moved or merged still answers, after a restore, for the account
// its bank sends it for: linked again, that bank would add it a second time.
func TestBackupRestoreRefsOfOtherAccounts(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	txns := transaction.NewService(st.Write())
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: w.ID, IsoCode: "EUR", FracDigits: 2, IsBase: 1, Rate: 1})
	var accts []int64
	// The one it is moved to comes first in the file.
	for i, name := range []string{"Savings", "Checking"} {
		a, err := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: name, Type: "bank", CurrencyID: cur.ID, Position: int64(i)})
		if err != nil {
			t.Fatal(err)
		}
		accts = append(accts, a.ID)
	}
	savings, checking := accts[0], accts[1]
	row, err := txns.Create(ctx, w.ID, transaction.Input{AccountID: checking, Date: "2026-10-13", Amount: -643, ImportRef: "enablebanking:p"})
	if err != nil {
		t.Fatal(err)
	}
	if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: checking, ImportRef: "enablebanking:p"}); err != nil {
		t.Fatal(err)
	}
	if err := txns.MoveToAccount(ctx, w.ID, row.ID, savings, 0); err != nil {
		t.Fatal(err)
	}
	// The bank's day is kept when the date is edited.
	if _, err := txns.Update(ctx, w.ID, row.ID, transaction.Input{AccountID: savings, Date: "2026-10-01", Amount: -643}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
		AccountID: savings, ImportRef: "simplefin:merged", TransactionID: sql.NullInt64{Int64: row.ID, Valid: true},
	}); err != nil {
		t.Fatal(err)
	}

	svc := NewService(st.Write())
	doc, err := svc.Export(ctx, w.ID)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(doc)
	var again Document
	if err := json.Unmarshal(raw, &again); err != nil {
		t.Fatal(err)
	}
	// Written by hand: an account that is not in the file, and no ref.
	again.Transactions[0].OtherRefs = append(again.Transactions[0].OtherRefs,
		OtherRef{AccountID: 999, ImportRef: "enablebanking:x"}, OtherRef{AccountID: savings})
	newID, err := svc.Restore(ctx, user.ID, &again)
	if err != nil {
		t.Fatal(err)
	}
	restored, _ := q.ListAccountsForWallet(ctx, newID)
	for _, a := range restored {
		refs, _ := q.ListMergedImportRefs(ctx, a.ID)
		days, _ := q.ListImportRefDays(ctx, a.ID)
		pending, _ := q.ListPendingImportRefs(ctx, a.ID)
		if a.Name == "Savings" {
			if len(refs) != 1 || refs[0].ImportRef != "simplefin:merged" || !refs[0].TransactionID.Valid || len(days) != 0 || len(pending) != 0 {
				t.Errorf("Savings: refs %+v, days %+v, pending %v, want the merged ref only", refs, days, pending)
			}
			continue
		}
		if len(refs) != 1 || refs[0].ImportRef != "enablebanking:p" || refs[0].OwnRef != "enablebanking:p" {
			t.Errorf("Checking: refs %+v, want the moved row's", refs)
		}
		if len(days) != 1 || days[0].Day != "2026-10-13" || days[0].Booked != 0 {
			t.Errorf("Checking: days %+v, want the bank's, not booked", days)
		}
		if !slices.Equal(pending, []string{"enablebanking:p"}) {
			t.Errorf("Checking: pending %v, want the moved row's", pending)
		}
	}
}

func TestRestoreRejectsUnknownVersion(t *testing.T) {
	st, _ := store.Open(t.TempDir())
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	user, _ := q.CreateUser(ctx, db.CreateUserParams{Username: "u", PasswordHash: "x"})

	_, err := NewService(st.Write()).Restore(ctx, user.ID, &Document{Version: 999})
	if err == nil {
		t.Fatal("expected an error for an unsupported version")
	}
}

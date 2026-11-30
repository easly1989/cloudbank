package transaction

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"slices"
	"sort"
	"strings"
	"testing"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// browserRegister is what the register page did in the browser before #844,
// on the whole account: newest first, filtered (registerFilterModel.ts
// applyFilters), then a stable sort by the column (sortRegisterRows). The paged
// query must give the same rows in the same order.
func browserRegister(all []RegisterRow, q RegisterQuery, today string, childOf map[int64]int64) []int64 {
	rows := slices.Clone(all)
	slices.Reverse(rows)
	text := strings.ToLower(strings.TrimSpace(q.Text))
	var kept []RegisterRow
	for _, r := range rows {
		switch {
		case q.HideFuture && r.Date > today,
			q.Transfers == TransfersOnly && r.TransferID == nil,
			q.Transfers == TransfersNone && r.TransferID != nil,
			q.NoFlags && r.Status != 0,
			q.Uncategorised && r.CategoryID != nil,
			q.From != "" && r.Date < q.From,
			q.To != "" && r.Date > q.To,
			q.Status != nil && r.Status != *q.Status,
			q.PayeeID != nil && (r.PayeeID == nil || *r.PayeeID != *q.PayeeID),
			q.AmountMin != nil && r.Amount < *q.AmountMin,
			q.AmountMax != nil && r.Amount > *q.AmountMax:
			continue
		}
		if q.CategoryID != nil {
			if r.CategoryID == nil || (*r.CategoryID != *q.CategoryID && childOf[*r.CategoryID] != *q.CategoryID) {
				continue
			}
		}
		if len(q.Tags) > 0 && !slices.ContainsFunc(q.Tags, func(t string) bool { return slices.Contains(r.Tags, t) }) {
			continue
		}
		if text != "" && !slices.ContainsFunc([]string{r.Memo, r.Info, r.PayeeName, r.CategoryName},
			func(v string) bool { return strings.Contains(strings.ToLower(v), text) }) {
			continue
		}
		kept = append(kept, r)
	}
	if q.Sort != "" {
		col := collate.New(language.Und)
		dir := 1
		if q.Desc {
			dir = -1
		}
		key := map[string]func(RegisterRow) any{
			"date": func(r RegisterRow) any { return r.Date }, "payee": func(r RegisterRow) any { return r.PayeeName },
			"category": func(r RegisterRow) any { return r.CategoryName }, "note": func(r RegisterRow) any { return r.Memo },
			"status": func(r RegisterRow) any { return int64(r.Status) }, "amount": func(r RegisterRow) any { return r.Amount },
			"runningBalance": func(r RegisterRow) any { return r.RunningBalance },
		}[q.Sort]
		sort.SliceStable(kept, func(i, j int) bool {
			a, b := key(kept[i]), key(kept[j])
			if x, ok := a.(int64); ok {
				return (x-b.(int64))*int64(dir) < 0
			}
			sa, sb := a.(string), b.(string)
			if q.Sort == "date" {
				return strings.Compare(sa, sb)*dir < 0
			}
			if sa == "" || sb == "" {
				return sa != "" && sb == ""
			}
			return col.CompareString(sa, sb)*dir < 0
		})
	}
	ids := make([]int64, len(kept))
	for i, r := range kept {
		ids[i] = r.ID
	}
	return ids
}

// An account of mixed rows, then every filter and sort, one at a time and
// combined, paged: the server answers what the browser worked out.
func TestRegisterPageMatchesTheBrowser(t *testing.T) {
	s, q, wid, acc := newTestService(t)
	ctx := context.Background()
	rng := rand.New(rand.NewSource(844))

	food, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Food"})
	groc, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Épicerie", ParentID: nullID(&food.ID)})
	home, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "home"})
	cats := []*int64{nil, &food.ID, &groc.ID, &home.ID}
	childOf := map[int64]int64{groc.ID: food.ID}
	var payees []*int64
	payees = append(payees, nil)
	for _, n := range []string{"Zeta", "Éclair", "alpha", "Bar"} {
		p, _ := q.InsertPayee(ctx, db.InsertPayeeParams{WalletID: wid, Name: n})
		payees = append(payees, &p.ID)
	}
	memos := []string{"", "Caffè", "CAFFÈ latte", "rent", "Ünïcode"}
	tags := [][]string{nil, {"trip"}, {"work"}, {"trip", "work"}}
	other, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: wid, Name: "Other", Type: "checking", CurrencyID: 1, Position: 2})

	for i := 0; i < 120; i++ {
		in := Input{
			AccountID: acc, Date: fmt.Sprintf("2026-%02d-%02d", 1+rng.Intn(3), 1+rng.Intn(5)),
			Amount: int64(rng.Intn(20000) - 12000), Status: rng.Intn(3),
			PayeeID: payees[rng.Intn(len(payees))], CategoryID: cats[rng.Intn(len(cats))],
			Memo: memos[rng.Intn(len(memos))], Info: memos[rng.Intn(len(memos))], Tags: tags[rng.Intn(len(tags))],
		}
		tx, err := s.Create(ctx, wid, in)
		if err != nil {
			t.Fatal(err)
		}
		if i%15 == 0 { // a transfer leg
			leg, err := s.Create(ctx, wid, Input{AccountID: other.ID, Date: in.Date, Amount: -in.Amount})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := q.InsertTransfer(ctx, db.InsertTransferParams{TxnFromID: tx.ID, TxnToID: leg.ID}); err != nil {
				t.Fatal(err)
			}
		}
	}
	all, _, err := s.Register(ctx, acc)
	if err != nil {
		t.Fatal(err)
	}
	today := "2026-02-03"
	st1, st0 := 1, 0
	minAmt, maxAmt := int64(-5000), int64(3000)
	queries := []RegisterQuery{
		{},
		{HideFuture: true}, {Transfers: TransfersOnly}, {Transfers: TransfersNone},
		{NoFlags: true}, {Uncategorised: true}, {From: "2026-02-01", To: "2026-02-28"},
		{Status: &st1}, {Status: &st0}, {PayeeID: payees[2]}, {CategoryID: &food.ID}, {CategoryID: &groc.ID},
		{Tags: []string{"trip"}}, {Tags: []string{"trip", "work"}}, {AmountMin: &minAmt}, {AmountMax: &maxAmt},
		{Text: "caffè"}, {Text: " CAFFÈ "}, {Text: "éclair"}, {Text: "épic"}, {Text: "nothing like it"},
		{Text: "a", Status: &st1, From: "2026-01-02", HideFuture: true},
	}
	for _, sortBy := range []string{"date", "payee", "category", "note", "status", "amount", "runningBalance"} {
		queries = append(queries, RegisterQuery{Sort: sortBy}, RegisterQuery{Sort: sortBy, Desc: true},
			RegisterQuery{Sort: sortBy, Desc: true, Text: "caf", CategoryID: &food.ID})
	}
	balance, date, byID := map[int64]int64{}, map[int64]string{}, map[int64]RegisterRow{}
	for _, r := range all {
		balance[r.ID], date[r.ID], byID[r.ID] = r.RunningBalance, r.Date, r
	}
	for i, rq := range queries {
		want := browserRegister(all, rq, today, childOf)
		rq.Today = today
		rq.Limit = 7
		var got []int64
		for rq.Offset = 0; ; rq.Offset += rq.Limit {
			page, err := s.RegisterPage(ctx, acc, rq)
			if err != nil {
				t.Fatalf("query %d %+v: %v", i, rq, err)
			}
			if page.Total != int64(len(want)) {
				t.Fatalf("query %d %+v: total %d, want %d", i, rq, page.Total, len(want))
			}
			// The notice: rows newer than the newest kept one (hiddenNewerCount).
			var hidden int64
			if len(want) > 0 {
				newest := ""
				for _, id := range want {
					if d := date[id]; d > newest {
						newest = d
					}
				}
				for _, r := range all {
					if r.Date > newest {
						hidden++
					}
				}
			}
			if page.HiddenNewer != hidden {
				t.Fatalf("query %d %+v: hidden newer %d, want %d", i, rq, page.HiddenNewer, hidden)
			}
			for _, r := range page.Rows {
				got = append(got, r.ID)
				if r.RunningBalance != balance[r.ID] {
					t.Fatalf("query %d %+v: row %d balance %d, want %d", i, rq, r.ID, r.RunningBalance, balance[r.ID])
				}
			}
			if len(page.Rows) < rq.Limit {
				break
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("query %d %+v:\n got %v\nwant %v", i, rq, got, want)
		}

		// The selection is the same rows in the same order, whatever the window.
		sel, err := s.RegisterSelection(ctx, acc, rq)
		if err != nil {
			t.Fatalf("query %d %+v: selection: %v", i, rq, err)
		}
		if !slices.Equal(sel.IDs, want) || len(sel.Amounts) != len(want) || len(sel.Statuses) != len(want) {
			t.Fatalf("query %d %+v: selection\n got %v\nwant %v", i, rq, sel.IDs, want)
		}
		for k, id := range sel.IDs {
			r := byID[id]
			tr, isTransfer := sel.Transfers[id]
			if sel.Amounts[k] != r.Amount || sel.Statuses[k] != r.Status || slices.Contains(sel.Splits, id) != r.IsSplit ||
				isTransfer != (r.TransferID != nil) || (isTransfer && tr != *r.TransferID) {
				t.Fatalf("query %d: selection row %d = %d %d %d %v, want %+v", i, id, sel.Amounts[k], sel.Statuses[k], tr, isTransfer, r)
			}
		}

		// A row's position is its place in those pages, or hidden (#847);
		// every ninth row of the account, kept or not.
		for k, r := range all {
			if k%9 != 0 {
				continue
			}
			at, kept, err := s.RegisterPosition(ctx, acc, r.ID, rq)
			if err != nil {
				t.Fatalf("query %d: position of %d: %v", i, r.ID, err)
			}
			if w := slices.Index(want, r.ID); kept != (w >= 0) || (kept && at != w) {
				t.Fatalf("query %d %+v: position of %d = %d %v, want %d", i, rq, r.ID, at, kept, w)
			}
		}
	}

	// A row of another account is not found, kept by the filters or not.
	legs, _, err := s.Register(ctx, other.ID)
	if err != nil || len(legs) == 0 {
		t.Fatalf("other account: %d rows, %v", len(legs), err)
	}
	if _, _, err := s.RegisterPosition(ctx, acc, legs[0].ID, RegisterQuery{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another account's row: %v, want ErrNotFound", err)
	}

	// A row of a page is the register's row, running balance included.
	page, err := s.RegisterPage(ctx, acc, RegisterQuery{Limit: 50, Offset: 10, Today: today})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range page.Rows {
		w := byID[r.ID]
		if r.RunningBalance != w.RunningBalance || r.PayeeName != w.PayeeName || r.CategoryName != w.CategoryName ||
			!slices.Equal(r.Tags, w.Tags) || (r.TransferID == nil) != (w.TransferID == nil) || r.Memo != w.Memo {
			t.Fatalf("row %d = %+v, want %+v", r.ID, r, w)
		}
	}
}

// Text names sort in Unicode order, an accent beside its letter and case
// apart, with empty names last both ways (#844).
func TestRegisterPageSortsNamesLikeTheBrowser(t *testing.T) {
	s, q, wid, acc := newTestService(t)
	ctx := context.Background()
	for i, n := range []string{"Zeta", "", "Éclair", "alpha", "Bar", "eclair"} {
		in := Input{AccountID: acc, Date: fmt.Sprintf("2026-01-%02d", i+1), Amount: -100}
		if n != "" {
			p, _ := q.InsertPayee(ctx, db.InsertPayeeParams{WalletID: wid, Name: n})
			in.PayeeID = &p.ID
		}
		if _, err := s.Create(ctx, wid, in); err != nil {
			t.Fatal(err)
		}
	}
	names := func(desc bool) string {
		page, err := s.RegisterPage(ctx, acc, RegisterQuery{Limit: 10, Sort: "payee", Desc: desc})
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range page.Rows {
			out = append(out, r.PayeeName)
		}
		return strings.Join(out, ",")
	}
	if got := names(false); got != "alpha,Bar,eclair,Éclair,Zeta," {
		t.Errorf("ascending = %q", got)
	}
	if got := names(true); got != "Zeta,Éclair,eclair,Bar,alpha," {
		t.Errorf("descending = %q", got)
	}
}

// The notice's count, the summary as of the reader's today, and a window past
// the end.
func TestRegisterPageNoticeAndSummary(t *testing.T) {
	s, _, wid, acc := newTestService(t)
	ctx := context.Background()
	for _, in := range []Input{
		{Date: "2026-01-01", Amount: 1000, Status: StatusReconciled},
		{Date: "2026-01-05", Amount: -200},
		{Date: "2026-01-09", Amount: -300, Status: StatusReconciled},
		{Date: "2026-01-12", Amount: -400, Status: StatusReconciled},
	} {
		in.AccountID = acc
		if _, err := s.Create(ctx, wid, in); err != nil {
			t.Fatal(err)
		}
	}
	notReconciled := 0
	page, err := s.RegisterPage(ctx, acc, RegisterQuery{Limit: 10, Status: &notReconciled, Today: "2026-01-10"})
	if err != nil {
		t.Fatal(err)
	}
	// Only 01-05 is kept; 01-09 and 01-12 are newer and hidden.
	if page.Total != 1 || page.HiddenNewer != 2 {
		t.Errorf("total %d, hidden newer %d; want 1 and 2", page.Total, page.HiddenNewer)
	}
	// Reconciled counts the reconciled row dated after today, which bank leaves out.
	if page.Summary != (RegisterSummary{Bank: 700, Today: 500, Future: 100, Reconciled: 300}) {
		t.Errorf("summary = %+v, want bank 700, today 500, future 100, reconciled 300", page.Summary)
	}
	page, err = s.RegisterPage(ctx, acc, RegisterQuery{Limit: 10, Offset: 10, Text: "nothing"})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 0 || page.HiddenNewer != 0 || len(page.Rows) != 0 {
		t.Errorf("empty = %+v", page)
	}
}

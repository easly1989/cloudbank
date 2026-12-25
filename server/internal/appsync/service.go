package appsync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

var (
	// ErrFullCopy means that the changes since a cursor cannot be told: the
	// phone has to delete its whole copy, then start without one. What it has
	// may be on no server any more, and nothing would ever say so.
	ErrFullCopy = errors.New("appsync: this database does not have the cursor's history")
	// ErrInvalid means a cursor or an after this server never wrote.
	ErrInvalid = errors.New("appsync: invalid cursor or after")
	// ErrNotFound means the wallet is not one of the user's.
	ErrNotFound = errors.New("appsync: no such wallet")
)

// Service answers phones. It only reads, on the read pool: each answer is one
// read transaction, and nothing is held from one answer to the next.
type Service struct {
	read *sql.DB
	// An answer stops before either is passed; one record with all that
	// belongs to it always goes, whatever its size.
	maxRows, maxBytes int
	chunk             int // records read at once
	slots             chan struct{}
}

// NewService returns a Service on the read pool. Two answers are made at once,
// and the others wait: the pool has at least four connections (store.Open), and
// the web app must find one however many phones ask.
func NewService(read *sql.DB) *Service {
	return &Service{read: read, maxRows: 10_000, maxBytes: 1 << 20, chunk: 500, slots: make(chan struct{}, 2)}
}

// begin waits for its turn and starts an answer's transaction. end ends both.
func (s *Service) begin(ctx context.Context) (tx *sql.Tx, end func(), err error) {
	select {
	case s.slots <- struct{}{}:
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
	if tx, err = s.read.BeginTx(ctx, nil); err != nil {
		<-s.slots
		return nil, nil, err
	}
	return tx, func() { _ = tx.Rollback(); <-s.slots }, nil
}

// Changes is what a phone has to do to its copy.
type Changes struct {
	Cursor string `json:"cursor"`
	// More says that there is more to ask for with Cursor; until then the
	// phone's copy may not hold together.
	More bool `json:"more"`
	// Wallets are the user's: the phone copies one it does not have. If one of
	// its last answer's is missing, it deletes its whole copy and starts without
	// a cursor: it may have rows of that wallet that came as changes and name it
	// only through a parent the phone never got.
	Wallets []int64                    `json:"wallets"`
	Tables  map[string]json.RawMessage `json:"tables"`
	Deleted map[string][]int64         `json:"deleted"`
	Checks  map[string]Sum             `json:"checks,omitempty"`
}

// Copy is a page of one wallet.
type Copy struct {
	Cursor string                     `json:"cursor"`
	Next   string                     `json:"next"`
	Tables map[string]json.RawMessage `json:"tables"`
}

// place is where a phone is. It has every change up to since, and some of what
// came up to seen: rows are sent as they are now, not as they were at since. A
// restore that takes the server back to before seen makes the phone's copy
// wrong, even if since still holds. Its cursor also says the Version it was made
// with: a copy made with another has other columns. The two numbers show how many
// writes the whole server had, of every wallet; that much is accepted.
type place struct {
	epoch       string
	since, seen int64
}

func (p place) String() string { return fmt.Sprintf("%d:%s:%d:%d", Version, p.epoch, p.since, p.seen) }

// find reads a cursor and moves it to the current epoch, which holds all that
// the cursor's own did up to seen. An empty one is now.
func find(ctx context.Context, q *db.Queries, cursor string) (place, error) {
	now, err := q.GetSyncPlace(ctx)
	if err != nil {
		return place{}, err
	}
	at := place{now.Epoch, now.Seq, now.Seq}
	if cursor == "" {
		return at, nil
	}
	// The version first: what follows is another version's own business.
	version, rest, _ := strings.Cut(cursor, ":")
	if v, err := strconv.Atoi(version); err != nil {
		return at, ErrInvalid
	} else if v != Version {
		return at, ErrFullCopy
	}
	parts := strings.Split(rest, ":")
	if len(parts) != 3 {
		return at, ErrInvalid
	}
	since, err1 := strconv.ParseInt(parts[1], 10, 64)
	seen, err2 := strconv.ParseInt(parts[2], 10, 64)
	if err1 != nil || err2 != nil || since < 0 || since > seen {
		return at, ErrInvalid
	}
	end, err := q.GetSyncEpochEnd(ctx, parts[0])
	if errors.Is(err, sql.ErrNoRows) || err == nil && seen > end {
		return at, ErrFullCopy
	}
	at.since = since
	return at, err
}

// Since is the counter up to which whoever holds cursor has every change: what
// requests checked against it may take for known.
func Since(ctx context.Context, q *db.Queries, cursor string) (int64, error) {
	if cursor == "" {
		return 0, ErrInvalid
	}
	at, err := find(ctx, q, cursor)
	return at.since, err
}

// Changes answers what changed for user since cursor. Without one it answers
// where to start: the cursor to keep, the wallets to copy, and what belongs to
// no wallet. check adds the sums to the last answer, over the very state its
// cursor stands for.
func (s *Service) Changes(ctx context.Context, user int64, cursor string, check bool) (Changes, error) {
	tx, end, err := s.begin(ctx)
	if err != nil {
		return Changes{}, err
	}
	defer end()
	q := db.New(tx)
	at, err := find(ctx, q, cursor)
	if err != nil {
		return Changes{}, err
	}
	out := Changes{}
	p := s.newPage(tx, user)
	if cursor == "" {
		if _, err := p.take(ctx, []record{{table: "user_profile", id: user}}); err != nil {
			return Changes{}, err
		}
	}
	for {
		lines, err := q.ListSyncChanges(ctx, db.ListSyncChangesParams{Since: at.since, UserID: user, Max: int64(s.chunk)})
		if err != nil {
			return Changes{}, err
		}
		records := make([]record, len(lines))
		for i, l := range lines {
			records[i] = record{l.Tbl, l.RowID, l.Deleted != 0}
		}
		n, err := p.take(ctx, records)
		if err != nil {
			return Changes{}, err
		}
		if n > 0 {
			at.since = lines[n-1].Seq
		}
		if n < len(lines) {
			out.More = true
			break
		}
		if n < s.chunk {
			at.since = at.seen
			break
		}
	}
	if err := p.everyone(ctx); err != nil {
		return Changes{}, err
	}
	if out.Wallets, err = q.ListSyncWallets(ctx, user); err != nil {
		return Changes{}, err
	}
	if check && !out.More {
		if out.Checks, err = Sums(ctx, tx, user); err != nil {
			return Changes{}, err
		}
	}
	out.Cursor, out.Tables, out.Deleted = at.String(), p.done(), p.deleted
	return out, nil
}

// Copy answers a page of one of user's wallets, from after on, which is empty
// at first and then the last page's Next. What changes in the meantime is in
// the changes since cursor, which stays where it is: a copy that stopped can go
// on whenever it wants.
func (s *Service) Copy(ctx context.Context, user, wallet int64, cursor, after string) (Copy, error) {
	table, last, err := parseAfter(after)
	if err != nil || cursor == "" {
		return Copy{}, ErrInvalid
	}
	tx, end, err := s.begin(ctx)
	if err != nil {
		return Copy{}, err
	}
	defer end()
	q := db.New(tx)
	at, err := find(ctx, q, cursor)
	if err != nil {
		return Copy{}, err
	}
	wallets, err := q.ListSyncWallets(ctx, user)
	if err != nil {
		return Copy{}, err
	}
	if !slices.Contains(wallets, wallet) {
		return Copy{}, ErrNotFound
	}
	out := Copy{Cursor: at.String()}
	p := s.newPage(tx, user)
	for _, t := range Tables[table:] {
		if !t.copied() {
			continue
		}
		for {
			records, err := t.records(ctx, tx, user, wallet, last, s.chunk)
			if err != nil {
				return Copy{}, fmt.Errorf("%s: %w", t.Name, err)
			}
			n, err := p.take(ctx, records)
			if err != nil {
				return Copy{}, err
			}
			if n > 0 {
				last = records[n-1].id
			}
			if n < len(records) {
				out.Next, out.Tables = fmt.Sprintf("%s:%d", t.Name, last), p.done()
				return out, nil
			}
			if n < s.chunk {
				break
			}
		}
		last = 0
	}
	out.Tables = p.done()
	return out, nil
}

// copied says whether a wallet's copy goes through t's rows: its own records.
func (t Table) copied() bool { return t.Name == t.Record && t.Wallet != "" }

func parseAfter(after string) (table int, id int64, err error) {
	if after == "" {
		return 0, 0, nil
	}
	name, rest, _ := strings.Cut(after, ":")
	table = slices.IndexFunc(Tables, func(t Table) bool { return t.Name == name && t.copied() })
	id, err = strconv.ParseInt(rest, 10, 64)
	if table < 0 || err != nil || id < 0 {
		return 0, 0, ErrInvalid
	}
	return table, id, nil
}

// record is a row that changes are recorded for, with all that goes with it.
type record struct {
	table   string
	id      int64
	deleted bool
}

// records lists the next of a wallet's records in t.
func (t Table) records(ctx context.Context, q Querier, user, wallet, after int64, limit int) ([]record, error) {
	rows, err := q.QueryContext(ctx, `SELECT t.id FROM `+t.SQLName()+` t WHERE `+t.scope()+` AND `+t.Wallet+` = ?2 AND t.id > ?3 ORDER BY t.id LIMIT ?4`,
		user, wallet, after, limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []record
	for rows.Next() {
		r := record{table: t.Name}
		if err := rows.Scan(&r.id); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// page is the rows of one answer: for each table a JSON array, without its end.
type page struct {
	s           *Service
	q           Querier
	user        int64
	tables      map[string][]byte
	deleted     map[string][]int64
	rows, bytes int
}

func (s *Service) newPage(q Querier, user int64) *page {
	return &page{s: s, q: q, user: user, tables: map[string][]byte{}, deleted: map[string][]int64{}}
}

var errNoRoom = errors.New("appsync: page full")

// take puts in the first of records, as many as there is room for, and says how
// many those are.
func (p *page) take(ctx context.Context, records []record) (int, error) {
	for n := len(records); n > 0; n /= 2 {
		err := p.add(ctx, records[:n], n == 1 && p.rows == 0)
		if err == nil {
			return n, nil
		}
		if !errors.Is(err, errNoRoom) {
			return 0, err
		}
		if p.rows > 0 {
			break // they start the next page
		}
	}
	return 0, nil
}

// add puts records in, or leaves the page as it was.
func (p *page) add(ctx context.Context, records []record, whatever bool) error {
	rows, bytes := p.rows, p.bytes
	size := make(map[string]int, len(p.tables))
	for name, b := range p.tables {
		size[name] = len(b)
	}
	ids := map[string][]int64{}
	for _, r := range records {
		if r.deleted {
			rows++
		} else {
			ids[r.table] = append(ids[r.table], r.id)
		}
	}
	err := func() error {
		for _, t := range Tables {
			if len(ids[t.Record]) == 0 {
				continue
			}
			list, err := json.Marshal(ids[t.Record])
			if err != nil {
				return err
			}
			if err := t.each(ctx, p.q, p.user, ` AND t.`+t.By+` IN (SELECT value FROM json_each(?2))`, []any{string(list)}, func(row []byte) error {
				p.put(t.Name, row)
				rows, bytes = rows+1, bytes+len(row)+1
				if (rows > p.s.maxRows || bytes > p.s.maxBytes) && !whatever {
					return errNoRoom
				}
				return nil
			}); err != nil {
				return err
			}
		}
		if rows > p.s.maxRows && !whatever {
			return errNoRoom
		}
		return nil
	}()
	if err != nil {
		for name, b := range p.tables {
			if p.tables[name] = b[:size[name]]; size[name] == 0 {
				delete(p.tables, name)
			}
		}
		return err
	}
	p.rows, p.bytes = rows, bytes
	for _, r := range records {
		if r.deleted {
			p.deleted[r.table] = append(p.deleted[r.table], r.id)
		}
	}
	return nil
}

func (p *page) put(table string, row []byte) {
	sep := byte(',')
	if len(p.tables[table]) == 0 {
		sep = '['
	}
	p.tables[table] = append(append(p.tables[table], sep), row...)
}

// everyone adds the people, whole each time and whatever the room: there are
// few, and no line says that a user came to share a wallet with one.
func (p *page) everyone(ctx context.Context) error {
	return Tables[0].each(ctx, p.q, p.user, "", nil, func(row []byte) error {
		p.put(Tables[0].Name, row)
		return nil
	})
}

func (p *page) done() map[string]json.RawMessage {
	out := make(map[string]json.RawMessage, len(p.tables))
	for name, b := range p.tables {
		out[name] = append(b, ']')
	}
	return out
}

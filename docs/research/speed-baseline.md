# How fast is CloudBank? A baseline and targets

**Measured:** 2026-11-28, on CloudBank 3.14.0 (`main` at `2e8f174`), for #808.
**Scripts:** [`speed/`](speed/): `bench_api.py` times the API and samples memory,
`pages.mjs` times the main pages in a browser, `mem_probe.py` and
`mem_probes.sh` measure memory per endpoint. The 100k wallet comes from
[`sqlite-load/seed.py`](sqlite-load/seed.py).

## The question

Carlo wants CloudBank to feel fast, and Mongo and Redis came up. Before
changing anything: where does the time go on the pages people use every day,
how much memory does the server need, and which fixes would the numbers
justify? Mongo and Redis are out of scope, and SQLite stays
([sqlite-load-test.md](sqlite-load-test.md)).

## Conditions

These apply to every number below unless a line says otherwise.

- **Machine:** AMD Ryzen 9 5900X (12 cores), 32 GB RAM, Windows 11 Pro.
  Client and server run on the same machine over 127.0.0.1, so there is no
  network latency unless a profile adds it. Another Claude session was
  working on the same machine at the same time.
- **Server:** the native Windows binary built from this commit (Go 1.27.4,
  `modernc.org/sqlite` v1.62.0, chi v5.5.0). The SPA is embedded, as in the
  image. **No Docker is installed on this machine, so the memory figures are
  the Windows process's working set and private bytes, not a container's
  RSS.** The Go heap behaves the same on Linux, but the absolute numbers
  should be checked in the container before they become a limit.
- **Client:** Python 3.13.17 `urllib` for the API, Playwright 1.63.0 with
  Chromium 153 for the pages, at 1440×900.
- **Data:**
  - **demo**: the `demo` build's own seeded wallet (one year, four accounts),
    started with `POST /api/v1/demo/session`;
  - **100k**: `sqlite-load/seed.py 100000`, which gives 103k rows over ten
    years, six accounts and a first account ("Checking") holding about 57k
    rows. There are no planner statistics, as on a real install.
- **Lighthouse was not used.** It is not installed here, and the DevTools
  Lighthouse audit leaves out performance. `pages.mjs` measures the same
  things in the same browser instead:
  - **ready**: when the last wallet-scoped API response of the load arrived,
    from navigation start. This is when the page has its data;
  - **FCP and LCP**: from the browser's paint entries;
  - **long tasks**: main-thread time past 50 ms per task, summed over the load.
- **Profiles:**
  - **desktop**: this machine as it is;
  - **slow phone**: Lighthouse's mobile throttling, with a 4× CPU slowdown,
    150 ms RTT, 1.6 Mbit/s down and 750 kbit/s up.
- **Cold and warm loads:** a cold load starts from an empty HTTP cache with the
  service worker blocked. A warm load is the same page again in the same
  browser, with the assets cached. Each figure is the median of 3 runs.
- **Server timings:** p50 and p95 over 30 runs after one warm-up, with gzip as
  the SPA gets it.
- **Noise floor:** on this machine, about 1 call in 20 to even the cheapest
  endpoint takes 11–24 ms instead of under 1 ms. The cause is unconfirmed
  (Windows timer granularity is the likely one). A p95 under about 25 ms
  means "fast". Differences of ±15% are noise.
- **Single runs:** the page-to-page navigation and the idle tab figures come
  from one run each. Everything else is a median or a percentile.

## Results: the server

Times are p50 / p95 in ms. Sizes are KB, raw / gzip, on the 100k wallet.

| Endpoint | demo | 100k | 100k size | Called by |
|---|---:|---:|---:|---|
| `dashboard` (all time, 12 months) | 2.6 / 18 | **255 / 274** | 3 / 1 | sidebar header, dashboard (both on every page) |
| `dashboard` (all time, 0 months) | 2.6 / 3 | **393 / 445** | 9 / 2 | dashboard widget |
| `dashboard` (default range) | 2.4 / 12 | **289 / 315** | 8 / 2 | dashboard widget |
| `accounts` | 1.8 / 17 | 76 / 79 | 3 / 1 | dashboard, register, scheduled |
| `transactions/review` | 1.6 / 16 | **246 / 271** | 112 / 14 | dashboard, only for its counts |
| `transactions/register` (first account) | 3.5 / 18 | **920 / 1005** | **19,432 / 2,076** | register |
| `transactions?limit=100` | 5.4 / 18 | 8.7 / 27 | 31 / 4 | (not used by the register page) |
| `budgets/report` (month) | 1.8 / 23 | 95 / 99 | 0 / 0 | dashboard, budget |
| reports: statistics, trend, balance (10 years) | 1–5 / ≤25 | 123–196 / 127–233 | ≤295 / ≤108 | reports (it opens on two one-month statistics calls, about 200 ms each on 100k, in the browser) |
| `search` | 2.4 / 16 | 184 / 204 | 34 / 4 | register search |
| `export/csv` | 2.8 / 19 | 905 / 1016 | 2,911 / 641 | export (not on a page load) |
| `integrity` | 1.3 / 23 | 163 / 206 | 123 / 53 | settings (not on a page load) |
| frame: `setup/status`, `auth/me`, `wallets`, `notifications`, `version` | ≤0.7 / ≤17 | ≤0.8 / ≤24 | <1 | every page (with `admin/updates`, `ai/settings`, `notifications/settings`) |
| bills, goals, schedules, templates, payees, categories, tags, vehicles, budgets, currencies | ≤1.3 / ≤23 | ≤1.3 / ≤27 | ≤12 / ≤2 | various |

**Against September.** `sqlite-load/bench.py`, unchanged, run on the same
100k wallet gives the register 888 ms (September: 1,045) and the export
678 ms (837). Some calls are slower than in September:

| Endpoint | September | Now |
|---|---:|---:|
| `dashboard`, no parameters | 183 ms | 247 ms |
| `budgets/report` | 67 ms | 108 ms |
| statistics by category, 10 years | 209 ms | 255 ms |
| review | 259 ms | 286 ms |

That is +10% to +60%, past the ±15% noise for three of them. Either these
endpoints have regressed since September, or the other session's load on the
machine slowed them (unconfirmed). Rerun on an idle machine before treating
it as a regression. The SPA's own `dashboard` calls carry other parameters
and cost 255–393 ms.

**No conditional responses.** None of the JSON GETs carries an `ETag`,
`Last-Modified` or `Cache-Control` header (only the ICS feed sets
`Cache-Control: private, no-store`), and a GET with `If-None-Match`
answers 200 with the full body. The SPA shell and `sw.js` are `no-cache` but
also carry no validator, so they are downloaded in full every time (2 KB, not
a cost). Hashed assets are `immutable` and are never asked for twice.

### Under load

`bench_api.py` replays a dashboard load (19 calls, 6 at a time as a browser
does) for N simultaneous people, 4 loads each. It also runs September's 8
readers pulling the register for 20 s.

| Load | demo p50 / p95 | 100k p50 / p95 | Peak working set (demo / 100k) |
|---|---:|---:|---:|
| 1 person opens the dashboard | 25 / 30 ms | 630 / 639 ms | 53 / 120 MB |
| 10 people at once | 161 / 278 ms | 4.1 / 4.5 s | 148 / 635 MB |
| 25 people at once | 499 / 739 ms | 10.3 / 11.2 s | 242 / 1,377 MB |
| 8 readers on the register | 5 / 44 ms | 2.9 / 3.8 s | 339 / 1,026 MB |

The server idles at 27 MB right after start and about 100 MB after the first
requests. After the 100k load it held 629 MB for minutes: Go returns freed
memory slowly.

`mem_probes.sh` runs each endpoint alone on a fresh server: 25 clients, 100
calls in all, on the 100k wallet.

| Endpoint | Peak working set | Private | p50 under load | Wall time, 100 calls |
|---|---:|---:|---:|---:|
| `transactions/register` | **2,561 MB** | 2,612 MB | 12.3 s | 48.1 s |
| `dashboard` (all time, 12 months) | 444 MB | 509 MB | 2.1 s | 7.7 s |
| `dashboard` (all time, 0 months) | 440 MB | 515 MB | 4.6 s | 15.5 s |
| `dashboard` (default range) | 402 MB | 483 MB | 3.8 s | 16.7 s |
| `transactions/review` | 303 MB | 356 MB | 2.1 s | 8.2 s |
| `accounts` | 294 MB | 370 MB | 0.4 s | 1.6 s |

Each register response holds all 57k rows in memory, and `writeJSON`
(`internal/httpapi/router.go`) encodes them with `json.Encoder`, which
builds the whole 19 MB encoding before it writes any of it. 25 of them at
once need about 2.5 GB.

One person is a different case. A single client calling every endpoint in
turn, the register and the export included, peaks at 169 MB (100k) and
154 MB (demo). The 25-client figures are a stress case, not a typical
self-hosted load. The read pool has no
connection limit (`internal/store/store.go`), so 25 requests means 25 SQLite
connections running together on 12 cores.

## Results: the pages

Ready times are in ms, cold / warm. "API" is how many API calls a cold load
makes. "Assets" is the JS and CSS fetched on a cold load, gzipped.

| Page | Data | Desktop ready | Slow phone ready | Slow phone LCP (cold) | API | Assets |
|---|---|---:|---:|---:|---:|---:|
| Dashboard | demo | 518 / 468 | 6,840 / 1,730 | 3,964 | 25 | 775 KB |
| Dashboard | 100k | 1,077 / 772 | 6,900 / 1,964 | 6,404 | 27 | 778 KB |
| Register | demo | 493 / 446 | 5,788 / 1,866 | 3,920 | 23 | 544 KB |
| Register | 100k | **1,699 / 1,420** | **17,293 / 13,524** | **17,204** | 25 | 548 KB |
| Reports | demo | 460 / 384 | 5,994 / 1,437 | 3,988 | 16 | 718 KB |
| Reports | 100k | 621 / 407 | 5,927 / 1,447 | 5,696 | 16 | 721 KB |
| Budget | demo | 439 / 365 | 4,813 / 1,319 | 4,680 | 15 | 523 KB |
| Budget | 100k | 595 / 408 | 5,025 / 1,500 | 4,612 | 17 | 527 KB |
| Scheduled | demo | 448 / 382 | 5,203 / 1,532 | 4,852 | 16 | 532 KB |
| Scheduled | 100k | 561 / 430 | 4,975 / 1,279 | 4,752 | 15 | 535 KB |

Other measurements, on the same pages:

- **Long tasks** (slow phone, cold):
  - the 100k register blocks the main thread for 1.4 s, and its JS heap is
    61–69 MB;
  - the dashboard blocks it for 1.1 s (demo) and 1.5 s (100k);
  - the other pages block it for 0.46–0.70 s, with a heap of 12–22 MB.
- **Moving between pages** (100k, desktop, measured by clicking the sidebar):
  - the first load makes 28 API calls;
  - going to the register makes 10 more;
  - coming back to the dashboard makes 18 more.
  - On the demo the figures are 25, 12 and 16.
- **A tab left open for 2 minutes after loading:**

  | Page | Data | API calls | Downloaded |
  |---|---|---:|---:|
  | Dashboard | demo | 34 | 18 KB |
  | Dashboard | 100k | 34 | 80 KB |
  | Register | demo | 18 | 23 KB |
  | Register | 100k | 17 | **6,310 KB** |

  The 100k register downloaded its 2 MB register 3 times in those 2 minutes.

## The suspects

- **"The register sends 18 MB of JSON for 57k rows": confirmed.** It is now
  19.4 MB raw and 2.1 MB gzipped, and takes 920 ms on the server. The page
  filters on the client, so it always loads the whole account.
  - On a slow phone the page is ready after 17 s: the download, then parsing
    19 MB.
  - It is also the biggest memory cost on the server (2.5 GB under 25 clients).
  - The page fetches it again every 30 s while it stays open.
- **"No 304 responses": confirmed.** None of the JSON GETs carries a
  validator, so nothing can answer 304.
  - This matters because of the polling. `queryClient.ts` refetches 14 "live"
    query roots every 30 s: register, accounts, dashboard, review and others.
  - Every poll runs the full query and sends the full body, even when nothing
    changed.
- **"The dashboard fires many requests": confirmed.** A dashboard load makes
  25–28 API calls. Four of them are the `dashboard` endpoint: two identical
  calls and two other variants.
  - The query client sets no `staleTime`, so it is 0 for these queries
    (only `setup-status` in `App.tsx` sets one).
  - The sidebar header's query ends before the dashboard page mounts with the
    same key, and the call runs again. The likely cause is that a stale query
    refetches on mount (unconfirmed). The comment in `SidebarHead.tsx` says
    it "costs nothing", but it runs twice.
  - On 100k the four calls take about 1.2 s of server time. The full review
    list, 246 ms, is loaded only to count rows needing a category.
  - Requests run in parallel, so one person waits 630 ms. Ten at once wait 4 s.
- **"The SPA bundle is too big": partly.** Before any page chunk loads, the
  shell is 1,520 KB raw and 422 KB gzipped.
  - It includes dnd-kit (20 KB gzipped), which only `NavLayoutEditor.tsx`
    imports, and a 144 KB shared chunk.
  - ECharts adds 194 KB gzipped to the dashboard and reports.
  - On top of that, the service worker precaches 118 files, 3.1 MB raw, on
    the first visit. The cold runs blocked it, so a real first visit
    downloads more than the table shows, though after the page has loaded.
  - On a slow phone, first paint takes about 4.0 s on every page, cold. That
    is the assets: the first API call only starts after 3.2 s.
  - Warm, first paint takes 0.9 s.
  - On desktop, assets are not the problem.

Two smaller findings:

- **Two round trips before any data.** Every load runs `setup/status` and
  `auth/me` together, then `wallets`, and only then a wallet query can start.
  That is about 0.35 s on the slow phone profile.
- **On the demo, `/api/v1/ai/settings` answers 404** (AI is off there), and
  TanStack's retry asks again 1 s later on every page.

## Proposed targets

These are for Carlo to confirm. They are measured on the 100k wallet, with the
conditions above and the same scripts.

| What | Now | Target |
|---|---:|---:|
| p95 of every API call a page load makes | 1,005 ms (register), 445 ms (dashboard), about 200 ms (reports' statistics) | **≤ 150 ms** |
| p95 of exports and integrity (not on a page load) | 1,016 ms | ≤ 1,000 ms (unchanged) |
| API calls per dashboard load | 27 | **≤ 12**, none repeated |
| Page ready, desktop, cold / warm, every main page | up to 1,699 / 1,420 ms | **≤ 800 / 500 ms** |
| Page ready, slow phone, cold / warm | up to 17.3 / 13.5 s | **≤ 5 / 2 s** |
| First paint, slow phone, cold | 4.0 s | ≤ 3 s |
| Shell JS + CSS, gzipped | 422 KB | ≤ 300 KB |
| Idle open tab, per minute | 3.2 MB (register) | ≤ 50 KB, with unchanged data answering 304 |
| Server memory, one person using every page | 169 MB | ≤ 256 MB |
| Server memory, 25 people loading pages at once | 1.4 GB (dashboard), 2.6 GB (register) | **≤ 512 MB** |
| Server memory, idle after use | 100 MB, 629 MB after load | ≤ 150 MB |

The memory ceiling is a working-set figure from Windows. It should be checked
with `docker stats` before it becomes the image's documented limit.

## Fixes the numbers justify, ranked by gain

1. **Page the register on the server.** Send a window of rows, with the
   running balance, the filters and the search applied in SQL, instead of the
   whole account (`transactions/register`, `TransactionsPage.tsx`).
   - The register page should drop from 17 s to under 5 s on a slow phone, and
     from 1.7 s to about 0.5 s on desktop.
   - It removes the 2.5 GB memory peak and the 6 MB of polling every
     2 minutes.
   - It is the biggest gain and also the biggest change.
2. **Conditional GETs from a wallet revision.** Keep a counter per wallet,
   bumped on every write, and send it as the `ETag` of wallet-scoped GETs. An
   unchanged `If-None-Match` then answers 304 before any query runs.
   - Polling becomes almost free for the server and the network.
   - It also helps the register before 1 lands.
   - The revision alone is not enough for everything: balances "today",
     the dashboard's ranges and the budget month move with the date, so
     their ETag must also carry the date.
3. **Stop the client refetching what it already has.**
   - Give `queryClient.ts` a `staleTime`: 30 s, the polling interval. The
     sidebar and the dashboard then share one `dashboard` call, and moving
     between pages stops refetching 10–18 calls.
   - Replace the 14 polled roots with one cheap poll of the wallet revision,
     and invalidate only when it changes.
4. **One cheap dashboard.**
   - One `dashboard` call per load instead of four. The sidebar needs only the
     totals and the accounts.
   - Counts for "needs attention" instead of the whole review list.
   - Look at why `dashboard` takes 255–393 ms and `accounts` 76 ms on 100k:
     both compute every balance from all rows, every time.
   - One person's dashboard load should go from 630 ms to about 250 ms, and
     10 people at once from 4 s to about 1.5 s.
   - Check the September comparison above on an idle machine first: if
     `dashboard` and `budgets/report` regressed, find the commit.
5. **Bound the server's memory.**
   - Cap the read pool at about the number of CPUs, so 25 requests queue
     instead of opening 25 connections.
   - Set `GOMEMLIMIT` in the image, from a container limit, so Go collects
     before it grows.
   - Needed for the 512 MB target whatever else lands.
6. **Make the reports' statistics cheaper.** A one-month statistics call
   costs about 200 ms on 100k, about the same as ten years, and the Reports
   page opens on two of them. This one is needed for the 150 ms target.
   Start by looking at its query plan.
7. **Trim the shell.**
   - Load dnd-kit with the navigation layout editor.
   - Find what the 144 KB shared chunk holds.
   - ECharts already comes in through `echarts/core` with only the bar,
     line and pie charts (`Chart.tsx`), and it is not in the shell. It still
     adds 194 KB gzipped to the dashboard and reports, because every chart
     widget imports `Chart` directly. Loading `Chart` lazily would let the
     dashboard draw its figures before the chart code arrives (not measured).
   - First paint on a slow phone, cold, should go from 4 s to about 3 s with
     the shell trimmed. It does nothing for warm loads or desktop.
8. **One bootstrap call** for setup status, user and wallets, instead of two
   steps in a row. It saves about 0.35 s on a slow phone, cold.
9. **Demo only:** don't ask for `ai/settings` when AI is off, or don't retry a
   404. It removes one request per page on the demo.

Rejected or not needed, by these numbers:
- **A different database or a cache server.** Every slow call is slow from
  sending or computing whole data sets. Another store would still do the same
  work.
- **Server-side caching of results.** The wallet revision of fix 2 gives most
  of the gain with none of the invalidation risk.

## Verdict

**Keep SQLite. CloudBank is slow where the app asks it for whole data sets,
too often, or more than once.**
The fixes fall into three groups:
- sending less: the register window and conditional GETs;
- asking less often: `staleTime`, and one revision poll instead of 14;
- asking once: one dashboard call per load.

These fixes would bring every main page under 0.8 s cold on desktop and under
5 s on a slow phone, on a 100k wallet. A memory bound keeps the single
process safe under concurrency. Fixes 1–3 give most of the gain.

## 2026-11-30: the paged register, on for everyone (#849)

Fix 1 shipped in slices (#844 to #848, #855) behind a `cb.pagedRegister`
switch. #849 removes the switch. The register now always asks for 200-row
pages, and the browser no longer filters or sorts.

A first run on 30 November missed both page targets. #849 then took five more
changes, and this section gives the run made with them, on 1 December:
- the page the app opens on (`/` or `/transactions`) starts loading as soon
  as `wallets` has answered, so the lazy page does not wait for its code.
  Started with the main script instead, the page's code took the browser's
  six connections to the server: `wallets` waited about a second for one on
  the slow phone, and first paint went from 2.9 to 3.7 s;
- the first page and its margin (rows 200–399) are asked for together on an
  account's first load, not one after the other;
- `transactions/review`, `goals` and `currencies` start when the register
  mounts, not once the first page is in;
- the query client keeps an answer fresh for 5 s (`staleTime`), so a
  component that mounts after another does not ask again; polling, the
  refresh after a save and the refetch of live data when the reader comes
  back to the tab do not depend on it;
- opened on the register, the app asks for its first page, the margin and
  `review` as soon as the wallet and the account are known, with the keys the
  page uses.

The bootstrap calls (fix 8) had shipped in #863, already in the before build.

**Measured:** 2026-12-01.
- **Before:** `main` at `c5bb3a7` (3.15.0), the register users have, with the
  switch off.
- **After:** the #849 branch, rebased on `c5bb3a7`.
- **Conditions:** the same as above, with each binary built from its own tree.
  - The 100k wallet was seeded once (103k rows, "Checking" holds about 57k)
    and copied, so both servers had the same rows.
  - Servers ran one at a time, on 127.0.0.1:8835 and :8836. Each run started
    a fresh server, timed the pages, then ran `bench_api.py` on the same
    server.
  - This machine's browser reads Italian, so the page runs are an Italian
    reader's unless a line says English.
  - No measured load saw a `focus` or `visibilitychange` event (120 loads),
    so the refetch on coming back to the tab plays no part in these numbers.
  - Another Claude session was working on the machine at the same time.
- **Machine load:** busier than on 28 November, and unevenly.
  - Over the three bench runs, `dashboard` for 12 months took 322–445 ms p50
    (255 ms then), `accounts` 86–92 ms (76) and `review` 244–284 ms (246).
  - The first run, on the before server, was the slowest of the three on
    almost every call.
  - Compare before and after within this section, not with the tables above.

**Server code:** the server is the same in both builds. Paging was already in
`main`; only the page changed. The server's before and after is which call
the page makes:
- before: the whole account;
- after: a window of 200 rows.

The window calls appear in both columns because the server answers them the
same way. The after column is faster on most rows, but that is the order of
the runs, not the build: a third run on the before server (A–B–A) gave about
what the after run did. On "sorted by payee", for example, it gave
152 / 174 ms against 204 / 223 for the first before run and 155 / 179 for
the after run.

### The server

Times are p50 / p95 in ms, 30 runs after one warm-up. Sizes are KB, raw / gzip.

| Call | Before | After | Size | Target p95 ≤ 150 ms |
|---|---:|---:|---:|---|
| whole account, `register?accountId=` (what the page asked for before) | 1,342 / 1,495 | 1,039 / 1,248 | 19,432 / 2,098 | missed (no longer on a page load) |
| **page, newest 200** (`limit=200&offset=0`, what the page asks for now) | 52 / 69 | **41 / 51** | 71 / 8 | **met** |
| page, 200 deep (`offset=20000`) | 48 / 75 | 38 / 54 | 70 / 8 | met |
| page, not reconciled | 62 / 85 | 46 / 60 | 85 / 10 | met |
| page, not reconciled, **last page** (with the reconciled lines, #848) | 38 / 64 | 33 / 50 | 59 / 7 | met |
| page, sorted by payee | 204 / 223 | 155 / 179 | 71 / 8 | **missed** |
| page, sorted by amount | 170 / 180 | 130 / 152 | 64 / 7 | missed, just |
| page, sorted by balance | 157 / 170 | 119 / 146 | 70 / 8 | met in the after run |
| page, search "shop" | 169 / 194 | 115 / 132 | 72 / 8 | met in the after run |
| position of a deep row (#847) | 32 / 52 | 30 / 43 | <1 | met |
| position, not reconciled | 9 / 23 | 9 / 28 | <1 | met |
| selection, every row (#846) | 206 / 229 | 147 / 186 | 821 / 346 | missed (select-all, not a page load) |
| selection, sorted by payee | **2,984 / 3,403** | **2,677 / 2,765** | 821 / 346 | **missed, over 18×** (select-all, not a page load) |

- **The call the page opens on meets the target.** The newest 200 takes
  51–69 ms p95 over the three runs, against 986–1,495 ms for the whole
  account.
- **A sort by payee does not**, by 24–73 ms. Sorting by amount, by balance
  and a search took 132–194 ms p95, under or over 150 ms depending on the
  run. Each sorts or matches every row of the account before it can take 200
  of them.
- **Select-all under a payee sort takes about 3 s** (2.8–3.4 s p95). This is
  not on a page load. It runs when someone ticks the header box or
  Shift-clicks past the loaded rows of a register sorted by payee. The
  selection call (`register/selection`) sorts all 57k rows by payee name, as
  the page call does, and the payee sort is 15–18× slower there than the
  newest-first order. Not looked into further here.

### The page

The register on the 100k wallet's "Checking", 1440×900. Ready times are in ms,
cold / warm, each the median of 3. The after build was run twice for the
register, each time as an Italian and as an English reader: the targets are
close, so all four runs are given.

| | Before | After | Target |
|---|---:|---:|---:|
| **Desktop, ready** | 2,095 / 1,580; English 1,460 / 1,120 | **608 / 589**; 466 / 394; English 603 / 468, 440 / 392 | ≤ 800 / 500: cold met; warm met in 3 runs of 4 |
| Desktop, LCP | 2,136 / 1,596 | 516 / 400 | |
| **Slow phone, ready** | 17,425 / 14,101; English 16,730 / 13,551 | **4,718 / 1,574**; 4,699 / 1,587; English 4,707 / 1,657, 4,696 / 1,495 | ≤ 5,000 / 2,000: **met**, cold by about 300 ms |
| Slow phone, FCP (cold) | 3,040; English 2,864 | **2,812**; 2,872; English 2,892, 2,828 | ≤ 3,000: **met** |
| Slow phone, LCP | 17,368 / 14,012 | 5,192 / 1,952 | |
| Slow phone, long tasks (cold) | 2,001 ms | 1,102 ms | |
| API calls on a cold load (desktop) | 27 | 22 | |
| API data on a load | 2,128 KB | 36 KB | |
| JS heap after the load | 69 MB | 14–28 MB | |
| Idle tab, 2 minutes | 21 calls, 6,377 KB | 22 calls, **95 KB** | ≤ 100 KB (50 KB/min): met |
| Clicking from the dashboard to the register | 11 calls | 4 calls | |
| Clicking back to the dashboard | 18 calls | 0 calls | |

On the slow phone the largest paint lands after ready, cold: 4.9–5.3 s
across the four runs. Which element it is was not looked into.

The dashboard, for comparison (Italian reader): desktop 1,271 / 980 ms before
and 990 / 686 after; slow phone 5,585 / 2,010 before and 5,400 / 1,776 after.
Its first paint on the slow phone, cold, is 2,924 ms before and 2,904 after
(English: 2,792 and 2,956).

**Where the time goes, after.** On a cold desktop load, median run:
- `wallets` answers at 74 ms, and the page's code is in by 103 ms;
- `accounts` and `review` start at 185 ms, once the prefetch has its code;
- the first page and the margin go out together at 330 ms and answer by
  406 ms; `goals` and `currencies` answer at 441;
- what ends last is not the register: the sidebar's `dashboard` call
  (124 to 608 ms) and `review` (185 to 585 ms).
- Warm, the same two decide. `dashboard` ends at 386–617 ms across the four
  runs, and `review` at 343–554, so the 500 ms warm target rests on how long
  those two calls take on the 100k wallet (330–520 ms for `dashboard`).

On the slow phone, cold:
- the shell's files arrive by 2.0 s and the language file by 2.1 s;
- `setup/status` and `auth/me` answer at 2.2 s and `wallets` at 2.44 s, as
  before the change (2.51 s);
- first paint follows at 2.8 s;
- the page's code starts at 2.44 s and arrives between 2.8 and 4.0 s; the
  paging code the prefetch needs, though small, waits behind the rest and
  arrives at 3.7 s;
- `accounts` and `review` start at 3.7 s, the first page and the margin go
  out together at 4.26 s and answer at 4.63–4.66 s;
- `goals` and `currencies` answer at 4.33 s; what ends last is the page's
  other lists (`vehicles`, `bank/connections`), at 4.7 s.

Warm, with the assets cached, the slow phone is ready at 1.5–1.7 s. `wallets`
answers at 0.61 s, `accounts` at 1.10 s, and the two pages end last, at
1.56–1.66 s.

**Requests per cold load.** `accounts`, `review`, `goals`, `currencies` and
each of the two pages are asked for once in every measured load of the
register. Before, `accounts` was asked for twice.

**Verdict for #849.** The register no longer loads the account. Compared
with the old register:
- the slow phone is ready 12.7 s sooner cold and 12.5 s sooner warm;
- the desktop is ready 1.5 s sooner cold;
- the idle tab downloads about 1.5% as much.

Against the targets:
- **Slow phone, ready: met**, cold and warm, in all four runs: 4.70–4.72 s
  cold and 1.50–1.66 s warm.
- **First paint on the slow phone: met** on the register (2.81–2.89 s) and
  the dashboard (2.90–2.96 s).
- **Desktop, cold: met** in all four runs (440–608 ms).
- **Desktop, warm: met in 3 runs of 4** (392, 394, 468 ms; 589 in the
  first). The register's calls end by about 400 ms; the sidebar's
  `dashboard` call and `review` decide it.
- **The page calls: met** for the call a load opens on.

Sorting by payee and select-all under a sort still cost more than 150 ms on
the server.

**Script changes for this run.**
- `pages.mjs` takes `PAGES=register` to time one page and its idle tab.
- `pages.mjs` now waits for API calls still in flight before it calls a load
  quiet. Without that wait, the old register's 2 MB download on the slow
  phone ended after the script had stopped, and a cold load read 5.9 s.
- `bench_api.py` adds the position calls and the last page of "not
  reconciled".
- The waterfall above comes from a copy of `pages.mjs` that also keeps each
  run's resource timings, counts focus events and can set the reader's
  language; the timings are the script's own.

## 2026-12-02: one cheap dashboard load (#832)

Fix 4. A dashboard load asked for `dashboard` three times, and each answer
computed everything: every account's balances, the spending breakdown and the
income/expense series. It also loaded the whole review list (112 KB) only to
count it. Now:
- `dashboard` takes `include=balances,spending,flow`. Without it the answer is
  whole, as before; Home Assistant's `summary` asks for the balances alone.
- The page asks for one part per call, and callers that want the same part
  share it: the sidebar, the dashboard and goals share the balances, and the
  figures at the head of the dashboard share the income/expense series with
  its chart.
- `transactions/review/counts` gives the two numbers "needs attention" shows.
- The queries do less:
  - the balance sums go through the wallet's accounts, so they read
    `idx_transactions_account_date` alone;
  - the category and payee breakdowns are summed in SQL, not in Go (100k rows
    were sent to Go to make about 60);
  - split lines are read from `splits` first: a wallet has few, and finding
    them through its transactions read every one;
  - the month of the income/expense series is `substr(date, 1, 7)`, not
    `strftime`;
  - the budget report reads each account's rows in the month it asks about,
    through `idx_transactions_register`, instead of all the wallet's rows. It
    runs that query twice since the "once a month" figure came in, which is
    likely what made it slower than in September (67 → 106–118 ms).

Reading account by account was also tried for the dashboard's all-time
breakdown and series. It made them three times slower (112 → 654 ms, 173 →
592 ms): over ten years it visits the table out of order. So only the budget
report, which asks for a month or a year, reads that way. A covering index
for the series would halve it again (64 against about 110 ms in the sqlite3
shell), but it needs a migration and the target is met without it.

Two things were tried and left out:
- Loading the entry sheet's lists (payees, categories, tags, vehicles,
  templates) only when it opens would remove 5 calls from a dashboard load.
  It broke the sheet: "Create …" was not offered and editing a split row
  failed. These calls take 1–19 ms each.
- Counting duplicates in SQL took 1.3 s, and keeping only the rows with a
  neighbour within 14 days (a window function) 0.26 s, against 0.08 s for
  reading the candidates as now (sqlite3 shell).

**Measured:** 2026-12-02, under the conditions above.
- **Before:** `main` at `a07b84d` (3.16.0).
- **After:** the #832 branch on `a07b84d`.
- **Runs:** both on the same 100k data, one server at a time, each fresh:
  before, after, before again. Each run listed the calls of one load, timed
  the dashboard page (`PAGES=dashboard`) and ran `bench_api.py`. The before
  runs replay the calls a load made then (`OLD_DASH=1`).
- **Machine:** no other session was working on it.

| | Before (two runs) | After | Target |
|---|---:|---:|---:|
| One person's dashboard load (19 calls, 6 at a time) | 543 / 738 ms | **224 ms** | ≤ 250: met |
| 10 people at once | 4.0 / 4.1 s | **0.97 s** | |
| 25 people at once | 10.9 / 11.2 s | **2.3 s** | |
| Peak working set, 25 people | 1,231 / 1,278 MB | 1,042 MB | |
| Dashboard ready, desktop, cold / warm | 1,038 / 738, 980 / 662 ms | **612 / 289 ms** | ≤ 800 / 500: met |
| Dashboard ready, slow phone, cold / warm | 5,290 / 1,741, 5,189 / 2,071 ms | 5,020 / 1,554 ms | ≤ 5,000 / 2,000 |
| API data per load | 23–24 KB | 7 KB | |
| API calls per load | 22 | 22 | ≤ 12: **not met** |

Each call, p50 / p95 ms:

| Call | Before | After |
|---|---:|---:|
| `dashboard`, sidebar and page (12 months) | 388 / 429, 301 / 337 | balances alone: 68 / 83 |
| `dashboard`, page period "All" (default range) | 392 / 417, 441 / 529 | flow alone, every month: 173 / 195 |
| `dashboard`, income/expense chart (all, 0 months) | 480 / 525, 585 / 689 | the same flow call |
| `dashboard`, spending widget (all time) | in the two above | spending alone: 112 / 135 |
| `transactions/review` (for its counts) | 248 / 279, 241 / 313 | `review/counts`: 175 / 220 |
| `accounts` | 83 / 105, 78 / 95 | 70 / 92 |
| `budgets/report` (month) | 118 / 136, 105 / 129 | **25 / 33** |

- **Server time: met.** One load takes 224 ms, under 250. The full
  `dashboard` answer is cheaper too (224 against 301–388 ms for 12 months).
- **Calls: not met.** A load makes 22, as before. None is repeated, before or
  after: the repeated `auth/me` and notification settings seen first came from
  the measuring script, whose preference PATCH dropped the saved dashboard
  layout so the page wrote it back. `calls.mjs` now keeps the preferences.
  Of the 22, 8 are the frame's (#836) and 14 the wallet's; the 5 entry-sheet
  lists are the ones left to remove.
- **Slow phone, cold: 5.0 s**, at the 5 s line. Assets decide it there (first
  paint 2.8 s), not the server.

**Script changes for this run.**
- `calls.mjs` lists the calls of one cold load, with method and time, and
  marks the repeated ones.
- `bench_api.py` times the dashboard parts and `review/counts`, replays the
  new load (`OLD_DASH=1` for the old one) and takes `ONLY=` to time some calls.

## 2026-12-02: the app frame in one call (#836)

Before the first wallet query could start, the app asked six endpoints in
turn or in pairs: `setup/status`, `version`, `auth/me`, `wallets`,
`ai/settings` and `notifications/settings`. `GET /api/v1/bootstrap` answers
all six at once. It builds its answer from internal sub-requests through the
same router, so each part keeps its handler, auth and errors; signed out, the
user parts are null. If the call fails, the client asks each endpoint as
before.

**Measured:** 2026-12-02, under the conditions above.
- **Before:** `main` at `61b917d` (#832 merged).
- **After:** the #836 branch on `61b917d`.
- **Runs:** the same 100k data, one server at a time, each fresh: before,
  after, before again. Each run listed the calls of one load and timed the
  dashboard and register pages (`PAGES=dashboard,register`).

| | Before (two runs) | After |
|---|---:|---:|
| API calls per load | 22 / 22 | **17** |
| Dashboard ready, desktop, cold / warm | 666 / 353, 706 / 420 ms | 716 / 416 ms |
| Register ready, desktop, cold / warm | 1,004 / 836, 519 / 464 ms | 512 / 452 ms |
| Dashboard ready, slow phone, cold / warm | 5,125 / 1,797, 5,036 / 1,673 ms | 4,986 / 1,500 ms |
| Register ready, slow phone, cold / warm | 4,805 / 1,612, 4,832 / 1,501 ms | 4,735 / 1,315 ms |

- **Calls: 22 → 17**, still above the target of 12. The five entry-sheet
  lists (#876) are the ones left.
- **Desktop: no change.** On the same machine each frame call takes 1–2 ms,
  so saving five of them is lost in the noise. The first before run's
  register (1,004 / 836 ms) was the server warming up; the second matches the
  after run.
- **Slow phone: 100–300 ms faster**, most on warm loads (dashboard 1,673–1,797
  → 1,500 ms, register 1,501–1,612 → 1,315 ms), where the frame's round trips
  are a larger share of the load. Cold loads stay near 5 s: assets decide
  them.

## 2026-12-03: a bounded server (#833)

Fix 5. 25 page loads at once opened 25 read connections, each with its own
SQLite page cache, and the server grew to 1 GB; minutes later it still held
200-400 MB it no longer used. Now:
- the read pool holds as many connections as the server runs threads
  (`GOMAXPROCS`), and at least four; two stay open when idle, as by default,
  and the others close after two minutes. No request holds two read
  connections at once (checked for every read path), so waiting for one
  cannot deadlock. The health check has a connection of its own, so a busy
  pool never makes a container probe fail;
- the server reads the container's memory limit (cgroup v2 or v1) and gives
  Go 80% of it as its memory limit, unless `GOMEMLIMIT` is set; the rest is
  for SQLite's page caches, outside the Go heap. With no limit found it says
  so at start;
- every two minutes, when at least 64 MB that Go freed wait to go back, it
  returns them to the system.

**Measured:** 2026-12-03, on the 100k wallet, `bench_api.py`, one fresh server
per run, as a 4-core NAS with a 512 MB limit would run it: `GOMAXPROCS=4` on
both builds, and Go's limit at the share each build gives it (`460MiB` before,
`409MiB` after). There is no Docker on this machine, so the figures are Windows
working sets of the process, not `docker stats`.
- **Before:** `main` at `af18059`. **After:** the #833 branch on it.
- The machine was not idle (other sessions worked on it), so the times move a
  lot between runs; the memory figures repeat.

| | Before (two runs) | After | Target |
|---|---:|---:|---:|
| Dashboard, 25 people at once, peak | 677 / 771 MB | **453 MB** | ≤ 512 MB: **met** |
| Whole register, 8 readers at once, peak | 578 / 591 MB | 474 MB | |
| Idle after the load, at once | 439 / 440 MB | 315 MB | |
| Idle after the load, 1 minute later | 384 MB | **100 MB** | ≤ 150 MB: **met** |
| Idle after the load, 3 minutes later | 202 MB | 89 MB | |
| Dashboard, 25 people at once, p95 | 13.7 / 6.3 s | 9.5 s | |

- **25 people and the whole register: under 512 MB.** The whole-register test
  pulls an account's whole register, which the app has not asked for since
  the register is paged (#849): it is the September test, kept for
  comparison.
- **Idle: met a minute after the load.** Before the review's changes (more
  idle connections kept, no 64 MB threshold, 90% for Go) the same build held
  233 MB two minutes after without the memory return, and 148 MB with it.
- With the host's 24 threads and no limit, the cap barely bites (24
  connections for 25 people): the dashboard peak went from 934-965 MB to
  588 MB, and the whole register stayed at about 960 MB.

`docker-compose.yml` suggests `mem_limit: 512m` in a comment rather than
setting it: the figure comes from these runs, not from Docker, and a larger
wallet, a big import or a backup needs more.

## 2026-12-03: unchanged answers as 304 (#830)

Fix 2. An open tab asks its queries again every 30 seconds, and each answer
came back in full even when nothing had changed. Now every wallet GET carries
an ETag, and a GET whose `If-None-Match` names it gets `304 Not Modified`
with no body:
- SQLite triggers move a wallet's revision on every write to a table that
  holds wallet data (36 tables, and 14 child tables through their parent),
  and a shared revision on the 8 tables every wallet reads. A test fails when
  a new table is in neither list nor marked as never shown;
- the ETag is a hash of the two revisions, the user, the UTC day, the app
  version and the server's start time, so a new day, an upgrade or a restart
  answers in full, and the tag shows nobody how often others write;
- the check runs after the membership check: a non-member still gets 404,
  and never an ETag;
- the answers that move without a write (mail state, a bank's or mail
  server's live lists, snoozes that run out, backups) always answer in full;
- the web client keeps the last answer and ETag of each wallet GET in memory
  (at most 200), and forgets them at sign-out. Nothing goes to the browser
  cache, which `no-store` keeps out (#883).

**Measured:** 2026-12-03, on the 100k wallet, one fresh server per run.
- **Before:** `main` at `af18059`. **After:** the #830 branch.
- **Open tab:** `pages.mjs` with `ONLY=idle PAGES=dashboard,register`, two
  minutes after the first load. It now counts calls on their response:
  Chromium reports a 304 whose body the app never reads as a failed request.
- **Server time:** curl on the same machine, six requests each.

| | Before | After |
|---|---:|---:|
| Dashboard tab, 2 min: calls (304s), data | 33 (0), 14 KB | 34 (24), **4 KB** |
| Register tab, 2 min: calls (304s), data | 22 (0), 94 KB | 22 (20), **1 KB** |
| Register page of 200 rows, server | 47–67 ms, 72 KB | **1.5–2.4 ms**, 0 KB |
| Dashboard, server | 199–233 ms, 2.5 KB | **1.5–1.9 ms**, 0 KB |
| Accounts, server | 76–96 ms, 3.4 KB | **1.7–2.1 ms**, 0 KB |

- **The tab still asks as often**; how often is #831's question. What
  changed is the answer: an unchanged query costs one revision lookup.
- **Data from an open register: 94 → 1 KB** in two minutes, under 1 KB a
  minute against the target of 50 KB: **met**. (The September 3.2 MB a minute
  was the whole-account register, paged since #849.) The calls left in full
  are notifications and the live answers above.
- On a phone over a slow link the saving is the download; on the server it
  is the query: the dashboard's 200 ms of aggregation is skipped while
  nothing changes.

## 2026-12-03: pages reuse what the last one fetched (#831)

Fix 3. A query's answer counted as fresh for 5 seconds, so a reader who
spent longer than that on a page and moved to the next asked for everything
again. Now:
- an answer stays fresh for 30 seconds, the polling interval of the live
  data, so no live answer on screen is older than it was before;
- every write to a wallet that succeeds (`POST`, `PUT`, `PATCH`, `DELETE`
  on `/api/v1/wallets/{id}` and below) marks every query of the wallet stale,
  so a page opened after a save never reuses an answer from before it: a
  transaction moves the payees' totals, a category deleted moves the payees'
  defaults. The ones on screen ask again at once, and an unchanged one
  answers 304. A user's own settings, saved at every load, are not a wallet
  write, nor are the POSTs that only compute an answer (a rule test, an
  import preview, an AI proposal);
- the separate revision poll the fix first proposed is not built: with #830
  an open tab already stays under the idle target.

**Measured:** 2026-12-03, on the 100k wallet, one fresh server per run.
- **Before:** `main` at `d6e5a9c` (#830 merged). **After:** the #831 branch.
- **Navigation:** `pages.mjs` with `ONLY=nav`: dashboard, register,
  dashboard, register, in one tab, counting the API calls of each step.
  Once clicking at once, once reading each page for 10 s first
  (`NAV_GAP=10000`).

| API calls | Before, at once | Before, 10 s each | After, 10 s each |
|---|---:|---:|---:|
| Load the dashboard | 18 | 18 | 18 |
| Click to the register | 5 | 14 | **5** |
| Click back to the dashboard | 0 | 16 | **0** |
| Click to the register again | 0 | 14 | **0** |
| Open tab, 2 min (dashboard / register) | 34 / 22 | | 34 / 22 |

- **A reader moving between pages: 44 → 5 calls** over three clicks. Clicking
  at once was already cheap; after 10 s it was a full reload each time.
- **The open tab is unchanged**: it polls every 30 s as before, and 304s
  (#830) already make that cheap (4 KB and 1 KB in two minutes).
- A first version marked the live data stale after any save, and the
  settings save every load makes turned 18 calls into 26. Only wallet writes
  count now. A review then found pages outside the live data (the payees',
  categories' and tags' totals) that a transaction moves and no save marked:
  a write now marks the whole wallet.

## 2026-12-03: cheaper report statistics (#834)

Fix 6. Reports opens on two statistics calls, this month and the last, by
category, spending only, transfers left out. Each read every one of the
wallet's 103k rows through the wallet index and kept the month's: the query
plan showed `SEARCH t USING INDEX idx_transactions_wallet (wallet_id=?)` in
both halves of the query, the plain rows and the split lines. Now:
- a partial index, `idx_transactions_wallet_categorised`, holds a wallet's
  categorised plain rows by date, with what the report reads of them
  (category, amount, account, payee). The plain rows of a period come from it
  alone;
- the split lines are read from the splits first (a wallet has few) and then
  their transactions, as the dashboard's flow already does.

The index is partial on purpose: only a query that asks for
`is_split = 0 AND category_id IS NOT NULL` uses it. A first version, a full
`(wallet_id, date, ...)` index, made the month 4 ms but was taken by every
query on a wallet and a date: the dashboard's flow (167 → 470 ms), Review
(233 → 634 ms), search (188 → 618 ms) and the integrity check (133 →
792 ms), which read columns it lacks and visited the table in date order.

**Measured:** 2026-12-03, on the 100k wallet, one fresh server per run, the
same data copied for the after build (the migration changes it).
- **Before:** `main` at `8f5f024`. **After:** the #834 branch.
- **Reports' pair:** curl, both months at once as the page asks, 25 times.
  The 100k data ends in September 2026, so the pair the page asks today
  (December and November) is empty; September and August are the pair with
  rows (about 850 each).
- **The rest:** `bench_api.py` on every call, then the calls in doubt
  alternated three times, before and after, eight runs each.

| | Before | After |
|---|---:|---:|
| Reports' pair (September + August), p95 | 158 / 157 ms | **30 ms** (8 ms with the full index) |
| Reports' pair today (empty months), p95 | 150 / 237 ms | **18 ms** |
| Statistics, one year | 139–171 ms | 43 ms |
| Statistics by category, ten years, median | 213–265 ms | 123–138 ms |
| Statistics by payee, ten years, median | 201–241 ms | 160–162 ms |
| Dashboard, median | 171–182 ms | 122–151 ms |

- **Reports' calls on load: p95 158 → 30 ms**, under the 150 ms target:
  **met**.
- **No other call moved.** Trend, balance, search, export and Review match the
  before runs in two of the three alternated rounds; in the third every call
  of the after server took twice as long, those the index cannot serve
  included, so the machine was busy then.

## 2026-12-03: a register sorted by payee (#873)

The two calls #849 left over the targets, on "Checking" (57k rows, 400
payees). Timing the parts of a page sorted by payee in Go put the time
elsewhere than the collation:
- **the running balances, 100 of the page's 151 ms.** A window sorted by a
  name or an amount is scattered over ten years, and the running sum walked
  every row between its oldest and newest row to keep 200. It now sums
  everything before the window's oldest day at once, then each day up to its
  newest (a few thousand days), and reads only the rows of the window's own
  days: 14 ms;
- **the names, 50 ms.** Rows were counted per payee, then each payee the
  window touched was asked for its rows. A select-all touches all 400, one
  query each: 2.3 s. The rows are now read once, newest first, and put
  under their name's place, which is in Go's collation order as before: 21 ms
  for a page, the same read for a select-all.

The order is unchanged: the register tests compare every sort, page by page
and balance by balance, with the browser's own model.

**Measured:** 2026-12-03, on the 100k wallet, `bench_api.py`, one fresh
server per run, before and after alternated twice. The first before run
went at half speed on every call (the machine was busy); the table uses the
second.
- **Before:** `main` at `7edeb9a`. **After:** the #873 branch.

| p95 | Before | After (two runs) | Target |
|---|---:|---:|---:|
| page, sorted by payee | 168 ms | **81 / 83 ms** | ≤ 150 ms: **met** |
| page, sorted by amount | 139 ms | 73 / 76 ms | |
| page, sorted by balance | 136 ms | 130 / 126 ms | (its own path, unchanged) |
| page, newest 200 | 64 ms | 36 / 47 ms | |
| selection, sorted by payee | 2,626 ms | **163 / 171 ms** | ≤ 500 ms: **met** |
| selection, default order | 158 ms | 156 / 162 ms | |

## 2026-12-03: the entry sheet's lists when it opens (#876)

The overview keeps the entry sheet mounted, closed, for its Add transaction,
and the sheet loaded payees, categories, tags and vehicles, and the quick entry
the templates, on every load. They now load when the sheet first opens. The
register and Review read the same lists for their own filters, so an edit
opened there finds them loaded and shows its payee, category, tags and splits
at once. A payee or category field opened before its list arrives says the
list is loading, and offers to create nothing until it can tell whether the
name exists.

#832 tried the same and four entry-sheet specs failed; on today's code they
pass. The one spec that failed was a race of its own: the quicker overview
reached Ctrl+K before the search dialog had focused its box, and the typing
went nowhere.

**Measured:** 2026-12-03, `calls.mjs` on the 100k wallet's overview, cold.

| | Before (`main`, `626823b`) | After |
|---|---:|---:|
| API calls per overview load | 18 | **12** |

**12 calls: the target of 12 is met.** The calls left are the overview's own
parts, the review counts, the bills, the budget, the goals, the schedules, the
notifications and the update check.

## Running it again

From `docs/research/`, on Windows with Git Bash. Each script writes to its own
`out/`, which git ignores.

```bash
# build both binaries (the demo needs a demo SPA build first)
mkdir -p sqlite-load/out speed/out
(cd ../../web && npm ci && npm run build)
(cd ../../server && go build -o ../docs/research/sqlite-load/out/cloudbank.exe ./cmd/cloudbank)
(cd ../../web && CB_DEMO=1 npm run build)
(cd ../../server && go build -tags demo -o ../docs/research/speed/out/cloudbank-demo.exe ./cmd/cloudbank)
(cd ../../web && npm run build)   # put the normal SPA back
git checkout -- ../../server/internal/webui/dist/.gitkeep   # the SPA build deletes it
(cd ../../e2e && npm ci)          # Playwright for pages.mjs

# the 100k wallet on :8097, the demo on :8098
(cd sqlite-load && CB_DATA_DIR=out/data CB_SECURE_COOKIES=false CB_ADDR=127.0.0.1:8097 out/cloudbank.exe &)
(cd speed && CB_DATA_DIR=out/demo-data CB_SECURE_COOKIES=false CB_DEMO_SESSIONS_PER_HOUR=100 CB_ADDR=127.0.0.1:8098 out/cloudbank-demo.exe &)
(cd sqlite-load && python seed.py 100000)

cd speed
python bench_api.py http://127.0.0.1:8097 100k <pid of :8097> ../sqlite-load/out/creds.json
python bench_api.py http://127.0.0.1:8098 demo <pid of :8098>
node pages.mjs http://127.0.0.1:8097 100k ../sqlite-load/out/creds.json
node pages.mjs http://127.0.0.1:8098 demo
ONLY=idle node pages.mjs http://127.0.0.1:8097 100k-idle ../sqlite-load/out/creds.json
MSYS_NO_PATHCONV=1 node calls.mjs http://127.0.0.1:8097 / ../sqlite-load/out/creds.json
# stop the :8097 server first: this starts its own, once per endpoint
bash mem_probes.sh
```

Get a server's PID in PowerShell with
`(Get-NetTCPConnection -LocalPort 8097 -State Listen).OwningProcess`.
Start each server fresh before `bench_api.py`, so that its idle memory figure
means idle.

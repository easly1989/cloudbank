# Maintainer notes: commands, architecture, design spec

Moved from CLAUDE.md. Read the section that matches the task.

## Targeted commands and Windows notes

```bash
cd server && go test ./internal/httpapi -run TestAccountsCreate -race -count=1
cd server && CB_TEST_OP=1 go test ./internal/httpapi   # each request as one transaction (Ops)
cd server && go test -tags phone ./...         # on the Android app's SQLite; needs a C compiler
cd web && npx vitest run src/money.test.ts     # single file
cd web && npm run typecheck                    # tsc -b --noEmit (plain --noEmit checks nothing: see below)
cd web && npm run check:i18n                   # locale parity, plurals, placeholders (CI gate)
cd web && npm run check:glossary               # warns where a translation drifts from docs/i18n/glossary.md
cd e2e && npm test                             # Playwright; needs the app on E2E_BASE_URL
cd e2e && npm run test:i18n                    # every page in every language; needs a demo build on E2E_BASE_URL
cd e2e && npm run test:phone                   # the server inside the Android app; E2E_PHONE_BINARY is one built with -tags phone
cd e2e && npm run test:mail                    # bank mails end to end against a pretend Microsoft (see docker-compose.ci.yml)
```

Prerequisites: Go 1.27.5+, Node 22+ (CI and the image use 26), Docker. `golangci-lint` v2.14.0 runs in CI but not in `make lint`.

`make` is not available on Windows by default — `CONTRIBUTING.md` lists the direct command behind
each target. Two constraints keep a Windows checkout honest: `.gitattributes` pins line endings to
LF, and **no two source files may differ only in case** (they collide on a case-insensitive
filesystem and resolve to the wrong module, which Linux CI cannot see). `web/tsconfig.json` is a
solution file with `"files": []`, so a bare `tsc --noEmit` against it typechecks *nothing* — build
mode (`tsc -b`) is what actually checks `src/`.

## Architecture

**Backend (`server/`)** — a Go module in three layers:

- `internal/store` owns SQLite. It opens **two pools on the same WAL database**: a write pool
  capped at one connection (SQLite has a single writer; this serializes writes and avoids
  SQLITE_BUSY) and a multi-connection read pool. Services take `NewServiceWithRead(read, write)`
  where they have read paths, `NewService(write)` otherwise. Migrations are **forward-only**:
  `migrations/NNNN_name.sql`, applied in filename order at startup, recorded in
  `schema_migrations`, and **never edited once released** — add a new file instead.
  `Ops` runs a request and its bookkeeping as one transaction, for the Android app's sync:
  services built on `ops.DB()` have their own transactions nested in it. File changes go through
  `OnCommit` and `OnRollback`.
- There are **two SQLite drivers**, chosen when building (`driver_go.go`, `driver_c.go`). Android stops
  the pure-Go one, so Android builds, and any build with the tag `phone`, use the C one
  (`mattn/go-sqlite3`, needs cgo). Servers, the image and the demo stay on `modernc.org/sqlite`, and CI
  checks it. SQL has to work on both: the C one is built without the math functions and FTS5, and turns
  columns declared `BOOLEAN`, `DATE`, `DATETIME` or `TIMESTAMP` into Go values, so declare `INTEGER` or
  `TEXT`. Recognise a database error by its text, never by a driver's type. A new pragma goes in both
  files: each ignores what it does not know. `driver_both_test.go` moves a database between the two.
  The C one writes large sorts to a temporary file, and Android has no `/tmp`: whoever starts the
  server there sets `TMPDIR` to a folder that it can write.
- To build for Android as the CI job `server-android` does, use its NDK version. On Windows `CC` is the
  `.cmd` in `toolchains/llvm/prebuilt/windows-x86_64/bin`. `.github/scripts/check_16kb.py` checks that
  the result runs on phones with 16 KB memory pages, as Google Play requires.
- **The phone build** (tag `phone`, or any Android build) is the server inside the Android app, for one
  person without a password (#1003). `internal/phone` has all of that: how the app starts and stops the
  server, the gate that asks every request for the app's secret, the only user and the catch-up. Every
  file in it has the build tag, so importing it elsewhere does not compile, and CI checks that no other
  build has it. `cmd/cloudbank/phone_on.go` leaves services out as the demo does. A new service or loop
  is on the phone too unless it is left out there; `go test -tags phone -v -run TestPhoneLeavesOut
  ./cmd/cloudbank` lists the phone's routes. To run it: `CB_ADDR=127.0.0.1:8080`, a `CB_APP_SECRET` of 43
  characters or more, a stdin that stays open, and the secret in the cookie `cb_app`. The app also sets
  `CB_APP_SOCKET`: the server then takes the app's own listening socket from there and opens none.
  Its backup is one zip of everything (`backup.go`, #1013). A restore is checked and migrated beside the
  data, and swapped in by the next start (`restore.go`), which can be stopped at any step: a test kills it
  at each one. Another credential that the phone keeps encrypted needs its line in `retype`, and must not be
  used when it cannot be decrypted. With `CB_APP_CLOSED` the app says that it is not on the screen: what reaches the
  network or the AI by itself goes through `whenOpen` in `phone_on.go` and waits for the first `/app/catch-up`. The
  morning reminder (`reminders.go`) tells what the bell has, so a new event needs nothing there. Its title goes
  out as "A notice from CloudBank" unless its kind is in `openTitles`, as a locked phone may show it. A new file of the person's outside the database and `attachments/` needs
  its place in the zip and in `items`.
- `internal/appsync` — what a linked phone gets: `Tables` lists every table and column, with the
  one condition that keeps wallets apart, and drives the first copy, the changes and the checksums.
  Changing what is sent raises `appsync.Version`, and phones on another version stop syncing until
  updated. Tests in `internal/store` fail for a new column that is neither sent nor left out with a
  reason, and for a change without a new version. A cursor survives a restart, not a restored
  backup (`0086_sync_epochs.sql`).
- The other way, `httpapi/replay.go` runs the requests a phone recorded offline through the same
  handlers, each in an op of its own, on services that exist only for that: no rate provider and no
  loop may ever use them. The receipt (`0087_sync_receipts.sql`) commits with what the request did,
  so sending it again answers the same and does nothing. `replay_ids.go` lists the fields that hold
  ids: a queued route with a new one needs its line there and a request in `everything`
  (`replay_routes_test.go`), which fails for a queued route it has none of. A new table a phone can
  add rows to goes at the end of `appsync/blocks.go`, never between. A queued route that answers 500
  for something a user can cause stops the phone's queue: map the error. The limits are at the top of
  `replay.go`; what one request does holds the only write connection.
- `internal/<domain>` (account, transaction, schedule, budget, banksync, …) — one package per
  domain, each exposing a `Service` with plain methods. Aggregation lives in SQL via sqlc, not
  in Go and not in an ORM.
- `internal/httpapi` — chi router. `Options` in `router.go` holds one nil-able pointer per
  service; a nil service simply does not mount its routes, which is how tests build a router
  with only the pieces they need (`httptest.NewServer(New(Options{...}))`).
  A route that is not a read also needs a line in `offline.go`: what the Android app does with it
  without a network. `offlineQueue` also lets phones send it to the replay.


**Frontend (`web/`)** — React 19 + Vite + TypeScript, Mantine UI, TanStack Query/Table/Virtual,
ECharts, react-i18next, gridstack (the free-form dashboard). `src/api/client.ts` is a barrel over
domain modules (`ledger.ts`, `structure.ts`, `finance.ts`, …) built on `core.ts`'s fetch wrapper;
requests are same-origin with cookies and `X-Requested-With` (the server's CSRF check).
Vite builds **into `server/internal/webui/dist`** so `//go:embed` picks it up — a bare `go run`
without a frontend build serves a placeholder page, which is expected.

**Android (`android/`)** — a Gradle project whose app runs the server as a child process.
`android/README.md` says how to build and test it, and `android/RELEASING.md` how it is signed and released.

**Licences of what is bundled**: `server/cmd/licences` writes `/licences.txt` into the embedded pages, for the
image and for the app. It lists what each build really contains, and fails on a licence that is not in its
`allowed` map or a text it does not know. Check a new one against the AGPL-3.0 before adding it. A package that
the pages import must be in `dependencies`, not `devDependencies`, or it would be missing there.

**Other top-level dirs**: `e2e/` is Playwright against the real container, plus the audits and
`screenshots.mjs`; `docs/` holds user-facing guides, except `docs/research/`: maintainers' notes
on what was investigated or measured before a technical decision (start there before re-opening
one), with the scripts that produced the numbers. The website lives in the separate
`easly1989.github.io` repo (this repo has no Pages site of its own). It reads the published
versions from `versions.json` on this repo's `site-data` branch, which `release.yml` and
`docker-nightly.yml` rewrite on every publish.

**The demo build** (`:demo`) is the same app compiled with the Go tag `demo` and Vite's
`__DEMO__` (`CB_DEMO=1`): `internal/demo` makes throwaway accounts with seeded data and purges
them. `docs/demo.md` describes it for visitors — change the two together.

## The design spec is the target

The UI is built against a design artefact — the **"CloudBank restyle — style tile"** Artifact,
whose boards cover foundations, dark, the register, the overview, settings, the secondary pages
and the entry sheet. `docs/design/` holds the measured extraction of each board: every element
with its text, position, size, weight, colour and spacing.

**Build to those numbers and verify by measuring the result.** Do not approximate the design from
a screenshot, and do not nudge an existing page "towards" it one increment at a time — that
produces something that looks vaguely right and is wrong everywhere. If a page cannot reach the
design by editing, rebuild it.

Two things that are easy to miss:

- **Read the artefact, not an export of it.** The canvas notes — the yellow stickies — carry the
  reasoning, and the HTML export drops them. The note that says where the settings gear goes
  exists only in the artefact's `canvas.json`.
- **When the app has something the design does not**, say so and ask. Quietly keeping it because
  removing it feels risky is how the two drift apart.

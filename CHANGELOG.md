# Changelog

All notable changes to CloudBank are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Move to account…** in a register row's menu puts a transaction on another
  account of the same currency, and shows both balances first. Of a transfer only
  that side moves. A reconciled one arrives as cleared, and another of the same
  amount can be reconciled in its place; without one, it asks again. The
  bank does not bring a moved row back; a file without references imported again
  would, and the dialog says so for every imported row that has none.
- API: `PATCH /wallets/{id}/transactions/{id}/account` moves a transaction, and
  takes a `replacementId` to reconcile in place of a reconciled one. A single
  transaction has `fromFile` when an import or a restored backup wrote it without
  a reference.

### Changed

- A wallet backup holds the bank references of transactions that were merged or
  moved, so that the bank does not add those again when you connect it after a
  restore.

## [3.24.0] — 2026-12-31

Splits keep the signs and notes of their lines, Review waits until your choice is
saved, and bank sync shows the number of each account.

### Upgrading

- No migration and no `CB_*` change.
- **API:** the accounts of a bank connection have a new optional field `number`.
- The Android app is not out yet.

### Added

- **Bank sync** shows the IBAN of each account under its name, and the last four
  digits of a card, so accounts with the same name can be told apart (#1064).

### Fixed

- A possible duplicate in Review waits, with its buttons off, until your choice has
  been saved, then says so and leaves at once. It used to look untouched until the
  whole review had loaded again, and the spinner showed on every pair. Without a
  network, **Not a duplicate**, **Mark all as not duplicates**, **Keep this**,
  **Merge** and **Delete** fail at once instead of waiting, and **Merge** and
  **Delete** do so in the register too (#1044).
- A split opened for editing, copied or filled from a template keeps the minus
  sign of its lines, such as the taxes in a paycheck. Without it the lines no
  longer added up and **Save** was disabled (#1079).
- Saving a split in the form keeps the notes on its lines. They were erased by
  any edit, and left out of a copy, of a transaction filled from a template and
  of a template saved from it (#1081).
- The lines of a split always add up to its amount in a template and a schedule
  too. **Save as template** is disabled while they do not, as **Save** is. In a
  schedule, a split stays an expense or an income, and a higher price that the AI
  proposes no longer replaces its amount. Before, such a schedule could add
  transactions whose lines did not add up.
- A card without a name in **Bank sync** no longer shows its whole number in place
  of the name, only the last four digits (#1064).
- In the register, the amount and the balance no longer stay off the right edge
  after the ledger was too narrow for a row, for instance with the **Columns**
  panel open. Once the row fits again, all its columns are in view.

## [3.23.0] — 2026-12-30

CloudBank asks before anything you have reconciled changes, bank sync no longer
touches it, and possible duplicates in Review are merged instead of deleted.

### Upgrading

- Migrations 0088 to 0090 run by themselves at startup. No `CB_*` change.
- **API:** merging two transactions can now be refused with 409 when the merge
  would lose a value or change a reconciled transaction. The codes are under
  *Changed*. Everything else works as before for requests that send nothing new.
- The Android app is not out yet.

### Added

- **Go to other side** in a transfer's row menu: the register opens the other
  account on the matching entry, and the browser's Back returns.
- A transfer has the **Tags** field of an expense: its tags go on both entries,
  and a copy or a template keeps them. In the API, transfers take and return
  `tags`.
- Each Enable Banking connection has the switch **Import as cleared, not
  reconciled**, off by default: what the bank has booked arrives cleared, for you
  to reconcile. It counts from the next sync, and what is already imported keeps
  its status.

### Changed

- **Reconcile** shows only the transactions that are not reconciled yet. They stay
  on screen until you finish or cancel, and then the full register is back.
  **Show reconciled too** in the panel shows the others without losing your ticks
  (#1001).
- If **Finish** in the reconcile panel fails, the reconcile stays open with your
  ticks (#1001).
- While you reconcile, clicking a row's status or pressing **C** or **R** no
  longer changes it. The row's menu still does.
- CloudBank asks before it takes a transaction out of reconciled, and before a
  bulk edit that includes reconciled ones. The bulk delete question says how many
  are reconciled.
- CloudBank also asks before it edits or deletes a transfer whose side in another
  account is reconciled, and names that account; before a merge that changes a
  reconciled transaction; and before the integrity check changes reconciled
  ones, saying how many. It asks as well when a transaction was reconciled
  somewhere else after the page showed it. Deleting a reconciled transaction asks
  once, no longer twice.
- API: with the new header `X-Reconciled-Limit`, a change that touches more
  reconciled transactions than the number given is refused with 409
  `touches_reconciled`, and nothing is written. Requests without it work as
  before. `POST /wallets/{id}/transactions/reconciled` counts them without
  changing anything.
- Deleting several transactions at once is all or nothing.
- An Enable Banking transaction that has booked stays as you left it when you take
  it out of reconciled: the next sync used to reconcile it again, with the bank's
  date and memo.
- A transaction you had marked cleared stays cleared when a pending one from the
  bank matches it, or a row of a file import without a status. SimpleFIN, Pluggy
  and file imports used to take it back to no status.
- Merging a cleared transaction with one of the same amount that has no status
  leaves it cleared, whichever side you keep. In the merge window you can still
  choose the other.
- Review keeps pairs that look alike for a known reason apart, in a closed group
  under the possible duplicates, **Probably fine**: two reconciled transactions,
  unless one came from the bank sync (#996), and two entries one schedule posted
  about an interval apart (#995). They no longer count as something to review.
- **Keep this** on a possible duplicate in Review opens the register's merge
  window with that side chosen, and the merge can be undone. For a transfer or a
  split it asks before it deletes the other one, and it is off when that would
  delete a reconciled transaction. The pencil and the bin ask about reconciled
  ones too (#999).
- The merge window also lets you choose the vehicle, the info and the payment, when
  the two differ in them. They were always those of the bank's row, and the other's
  were lost. API: `take` accepts `vehicle`, `info` and `paymentMode`, and `keep`
  names what stays; a request that names neither when both rows have a value is
  refused with 409 `fields_differ` (#999).
- Merging a reconciled transaction with one that is not keeps its date, status and
  amount, in the register and in Review. API: a merge that would change them is
  refused with 409 `reconciled_fields`, and one that would delete a reconciled
  transaction with 409 `reconciled_transaction` (#999).

### Fixed

- Typing the amount of a split line no longer crashes the page (#1052).
- Bank sync and file imports no longer change a transaction you have reconciled.
  A matching bank row used to replace its date, memo and info, and a pending one
  took it out of reconciled. Now only the bank reference is added (#1030).
- Bank sync recognises an Enable Banking transaction whose date you changed, or
  that you merged, when the bank gives it a new reference. It could come in twice,
  or a new payment on your date could be left out (#1034). The same goes for one
  you reconciled while it was pending, when it books on another day.
- Review opens on a wallet with thousands of possible duplicates: it shows 50
  pairs at a time, with a button for more. It used to draw them all, and the
  browser froze (#993).
- **Finish** in the reconcile panel asks first when the difference from the typed
  statement balance is not zero (#1007).
- A schedule that is due can no longer be posted twice when two checks for due
  schedules run at the same moment (#1003).
- "Post now", "Register" and "Skip" act only on the occurrence you see. When it was
  already posted or skipped, on another device or by a second tap, nothing
  is done, and CloudBank says so and shows the schedule as it is (#1003).
- The account menu at the top of the register is never taller than the window: a
  long list scrolls, so its last accounts can be reached. Closed accounts are
  left out of it until you tick **Show closed accounts**. Typing part of a name
  jumps to the closest account (#1022).
- A link to another account opened while the register is showing now switches to
  it, and choosing an account from the title keeps it when the page reloads.
- **Shift+Enter** in a new transaction saves it and starts the next one from
  **Account**, **Status** and **Payment** too. It used to open their list (#1021).
- A scheduled transfer gives its tags to both entries, and the schedule sheet has a
  **Tags** field. A schedule filled in from a saved template keeps that template's
  tags and info (#1048).
- After two merges in a row, a bank sync could write a new payment over the merged
  transaction, when the bank still gave the first one merged away and the new one
  had the same day and amount. Both are kept now (#999).
- Merging a transaction from a bank mail into the bank's own keeps its attachments.
  They were deleted (#999).
- Downloading a wallet's backup no longer takes several times the size of its
  attachments in memory. A backup that cannot be read to the end is cut off,
  so a partial file is never mistaken for a whole one.
- **Undo merge** also brings back what the AI had flagged on the two transactions,
  and works after you switch to another wallet (#999).

## [3.22.0] — 2026-12-25

Goals can repeat a put-in or a take-out, and the server is ready for the coming
Android app.

### Upgrading

- Migrations 0083 to 0087 run by themselves at startup. No `CB_*` change.
- The Android app is not out yet. Until a phone is linked, everything works as
  before.
- If a sign-in proxy such as Authelia protects your address, the app will need
  `/api/v1/app-sync/` let through. [The
  guide](https://github.com/easly1989/cloudbank/blob/v3.22.0/docs/reverse-proxy.md)
  has the rule and says why it is safe. Nothing to do until you use the app.

### Added

- **Repeat on goals.** *Put in* and *Take out* can repeat every so many days,
  weeks, months or years, until the goal is reached, until a date, or always.
  The goal's sheet lists what is scheduled, with buttons to change or delete it
  (#966).
- **For the Android app:** link a phone and unlink it in Settings › Account,
  send it a copy of its user's wallets and what changed since, and run what it
  recorded without a network, each change exactly once (#975).

### Changed

- A confirmation of something that cannot be undone starts on *Cancel*, so one
  Enter too many deletes nothing (#984).
- Schedules, goals and the dashboard say "month" or "months" according to the
  number, instead of "month(s)" (#984).
- An exchange rate has to be above zero and finite. Infinite ones already stored
  become 0, which means "never set" (#981).
- Escape closes only the top sheet or question when one is open over another
  (#966).

### Fixed

- An upload over 4 MiB left a copy of the file in the server's temp folder.
  Updating the container removes the copies left behind (#986).
- Posting a schedule without an account answers with a clear error instead of a
  server error (#986).
- A payee cleanup can be undone even when one of its categories has been deleted
  since (#986).
- Closing the connection right after creating a token or a passkey, turning
  two-factor off or signing in from a new device could keep the security
  notification from being sent (#980).

## [3.21.2] — 2026-12-24

The app can be installed behind a sign-in proxy, and once installed it no longer
misses new versions.

### Upgrading

- No migration, no API change and no `CB_*` change.
- To install the app again on a phone that refused it, open CloudBank in the
  browser after the update and choose **Update** if it is offered.

### Fixed

- The app can be installed on a phone or a desktop when a sign-in proxy, such as
  Authelia, protects its address: the browser now sends its cookies when it
  fetches the web manifest (#970).
- The installed app no longer misses a new version. When the download of a new
  version broke off once, as happens on a phone, the app never said that the
  next attempt had succeeded. An app that is just opening now switches by itself
  to a version already waiting, and one that cannot update in the background
  offers the server's version (#972).

## [3.21.1] — 2026-12-24

The phone's Accounts page uses the add panel for transfers.

### Upgrading

- No migration, no API change and no `CB_*` change.

### Changed

- **Transfer on the Accounts page, on a phone, opens the add panel** on
  Transfer, as in the register, instead of the separate transfer window. That
  window is gone (#967).

### Fixed

- A transfer template whose account was closed later no longer posts to that
  account from the add panel: the closed account is left out, and To waits for
  a choice (#967).
- The Income shortcut on the phone's home screen no longer asks to discard
  changes when the untouched panel is closed (#967).

## [3.21.0] — 2026-12-22

Scheduled backups and a page for them, and an integrity check that lists the
transactions behind each problem.

### Upgrading

- Migration `0080_ai_temperature` adds `ai_settings.temperature`; existing
  settings keep 0. The AI settings API gains `temperature` (number or null).
- Migration `0081_integrity_ignored` adds the table of transactions set aside by
  the integrity check. The check's issues gain `rows`, `ignoredCount` and
  `ignored`, and there is a new `POST /wallets/{walletId}/integrity/resolve`.
  An issue whose rows are all set aside is still listed, with `count` 0.
- Migration `0082_backup_schedules` adds the `backup_schedules` table; it runs
  by itself at startup.
- New endpoints: `GET /api/v1/admin/backups`, `PUT /api/v1/admin/backups/schedule`,
  `GET` and `DELETE /api/v1/admin/backups/files/{name}`, `GET /api/v1/admin/integrity`
  (administrators); `GET /api/v1/wallets/{walletId}/backups`,
  `PUT /api/v1/wallets/{walletId}/backups/schedule`, `GET` and
  `DELETE /api/v1/wallets/{walletId}/backups/files/{name}` (the wallet's owner).
- New `CB_BACKUP_INTERVAL` (default `5m`): how often scheduled backups are looked
  for; `0` turns them off. The copies are written under `<data dir>/backups/`.

### Added

- **AI temperature.** Settings › AI has a Temperature next to the model, 0 by
  default. Empty sends none, which recent Claude models need: with any
  temperature they answer 400. Any 400 to a request that carries a temperature
  (even the default 0), including receipt requests, now comes back as
  `ai_temperature`, which says to clear it (#956).
- **The integrity check lists each problem's transactions.** Under each problem
  in Settings › Wallet › Backup & integrity: date, account, payee, category and
  amount, each a link to the register, with ticks and a select-all. A wrong sign
  can be inverted or the transactions moved to another category; any problem
  can be answered "It's fine", which sets the transactions aside for it (shown
  and brought back from there). Each list shows the newest 200. The check runs
  again after each action (#958).
- **Settings › Backup & maintenance.** One page for backups and checks: for an
  administrator the full database backup, its schedule and copies kept, and an
  integrity check of every wallet; for the open wallet its integrity check,
  backup, .xhb export, restore, and its own schedule and copies kept (owner).
  Settings › Wallet › Backup & integrity and Settings › Administration keep
  their rows and link to it (#959).
- **Scheduled backups.** The full database (administrators) and each wallet
  (its owner) can be backed up daily or weekly into `<data dir>/backups/db/` and
  `<data dir>/backups/wallets/`, keeping the newest 7 or another number
  from 1 to 90. The copies are on the same disk as the database, so they do not
  replace a copy of `/data` kept elsewhere ([backups](docs/backup.md#scheduled-backups), #959).
  A copy that fails is tried again an hour later, and the page says why. A
  wallet whose backup would be larger than the 256 MiB a restore accepts is not
  copied. Deleting a wallet says that its copies stay on the server.
- **Integrity check of every wallet** for administrators: how many issues each
  wallet has, with a way to that wallet's own check (#959).

### Changed

- The integrity check's sign check no longer reports a transaction paired in a
  transfer, whatever its payment mode, so inverting a sign never touches one
  side of a transfer (#958).
- The integrity check's **Fix** leaves the transactions set aside as they are (#958).

## [3.20.1] — 2026-12-17

Transfers no longer wait in the bank sync review.

### Upgrading

- No migration, no API change and no `CB_*` change.

### Fixed

- **Bank sync review no longer asks for a category on a transfer.** An imported
  row turned into a transfer has no category by design, but it stayed under
  "Needs a category" and in the review count.

## [3.20.0] — 2026-12-16

Transfers from the register's add panel, and recurring transfers.

### Upgrading

- No migration and no `CB_*` change. The schedules and templates APIs answer
  two new 400 codes, `transfer_currency` and `transfer_same_account`.

### Added

- **Transfers from the register's add panel.** A selector under the title picks
  Expense, Income or Transfer, and replaces the amount's sign button. On Transfer
  the panel asks for From (the open account) and To, with a button that swaps
  them; accounts in different currencies keep the second amount (#950).
- **Recurring transfers.** The Schedules sheet has the same selector. On
  Transfer it saves a schedule that posts both entries on its due date, between
  accounts in one currency (#950).

### Changed

- Editing or duplicating a transfer in the register opens the add panel, on
  Transfer, instead of the separate transfer window, and **Transfer** leaves the
  register's ⋯ menu. The Accounts page keeps its own (#950).
- The server refuses a transfer schedule between accounts in different
  currencies (400 `transfer_currency`) and one from an account to itself (400
  `transfer_same_account`), because posting would credit the amount unconverted.
  The same holds when the template a schedule posts is edited through the
  templates API (#950).
- Transfer schedules open editable in the sheet, instead of with disabled
  fields (#950).

## [3.19.2] — 2026-12-15

Accessibility fixes on Schedules and in the sidebar.

### Upgrading

- No migration, no API change and no `CB_*` change.

### Changed

- **On Schedules, days outside the month are hatched.** The calendar and the
  mini calendar used to fade those days and their items, which made the text too
  faint to read. The day cells now get diagonal hatching, and the days and their
  items are no longer faded. Items further ahead in the side list are no longer
  faded either, on a phone too. The phone calendar itself is unchanged (#915,
  #932).
- go-imap updated to 2.0.0-beta.10 (#944), i18next from 27.2.11 to 27.2.12 and
  eslint from 10.16.0 to 10.17.0 (#945).

### Fixed

- The sidebar's Review link, when it shows a count, now has a screen reader name
  that includes that count ("Review 3 waiting"), matching what is on screen
  (#932).

## [3.19.1] — 2026-12-14

A bank sync fix for Enable Banking.

### Upgrading

- No migration, no API change and no `CB_*` change.

### Added

- A weekly workflow opens a `compatibility` issue when Enable Banking publishes
  a changelog post or a new version of its API spec. The last values seen are
  in `.github/enablebanking-version` (#917).

### Fixed

- **Enable Banking no longer imports a transaction twice when the bank corrects
  it.** Enable Banking can give a booked transaction a new `entry_reference`
  after the bank changes its date or order. The next sync now gives the stored
  row the new reference when the account, the signed amount and the booking or
  value date match, one stored row per incoming transaction. Two real
  transactions of the same amount on the same day still import as two. The
  match is skipped when the batch may be incomplete: a bank account feeding the
  CloudBank account was not read, the fetch stopped at its page limit, or
  another Enable Banking connection whose consent has not ended, or whose end
  date is unknown, feeds the same account (#916).

## [3.19.0] — 2026-12-14

CloudBank now has a phone layout on every page, with a bottom bar. The Custom
dashboard gains a catalogue of sections to add and a Mine band of pinned
accounts, budget lines, goals and reports. Charts, list pages and the entry
form got a new look, and the first-run cards are gone.

### Upgrading

- One migration runs at start. 0079 adds the table behind the dashboard pins
  and the triggers that give a wallet's ETag a new revision when a pin
  changes. Back up the data volume first: migrations only go forward.
- Building from source needs Go 1.27.5 (`server/go.mod`). The container image
  already pulls the latest 1.27 patch. 1.27.5 fixes GO-2026-7052 in
  `net/http`'s HTTP/2 code (#928).
- The API gains `GET payees/{payeeId}/last?to=YYYY-MM-DD`, and `GET`, `POST`
  and `DELETE` for `dashboard/pins`, all under the wallet. Nothing existing
  changes.
- No `CB_*` variable is added or changed.
- Settings › Account no longer has "Offer each page's tour" and "Show all
  tours again". Values saved for them stay on the server and are ignored.

### Added

- **The phone layout.** Below 768 px every page of the app has a bottom bar:
  Menu, Search, a raised + for the page's main action (Settings has none),
  Filters where the page has any, and More. The top bar keeps the title and
  the bell. Pages follow the picked mockup: the register as day-grouped cards
  with a filter sheet (#921); the Base dashboard with the figures first, then
  the things to look at (#922); Accounts, Review and Schedules (#923); Budget,
  Goals, Reports, AI insights and Vehicles (#924); Categories, Payees, Tags,
  Rules, Templates, Currencies and Import as two-line cards (#925); Settings
  as one screen per group (#926). Sign-in and setup fill the screen without
  the bar. From 768 px up the layout is the same, apart from the changes
  below (#825).
- **Add section on the Custom dashboard.** Edit sections lists six sections
  to add: Goals, Net worth over time, Spending map, Note, One account and
  One category. The last two can be added more than once. Restore Base
  drops every added section (#902).
- **A Mine band on the dashboard.** An account, a budget line, a goal or a
  report can be pinned from its ⋯ menu, its sheet or the Reports header, up
  to 6 per user and wallet. The band sits under the month's figures in Base,
  Custom and the classic grid. Deleting an account, category or goal removes
  its pin; a card whose item is no longer shown says "No longer exists"
  (#903).
- **Last time on a new entry.** Picking a payee shows what it cost last time
  and when, with a "Use" link that fills in the amount. It is hidden when the
  payee has no transaction yet or the last one is in another currency (#819).
- **Search on Templates and Rules**, and the 12-month note on Templates
  (#818).

### Changed

- **Charts move and compare.** Every chart draws in one style: bars rise,
  lines draw from the left, a new period moves the series, and the tooltip
  compares each figure with the previous month or day. Base's cash flow,
  forecast and account sparklines are now ECharts, as every other chart, and
  the classic grid's widgets follow the dark scheme. Reduced motion shows
  them whole (#815, #816).
- **One frame for the five list pages.** Payees, Tags, Categories, Templates
  and Rules share a toolbar with search and filters, a "?" for the tour and
  one card layout (#817, #818).
- **The entry form opens on the payee**, then the amount, Category and Date,
  Account and Status. Memo, payment mode, info, vehicle, tags and the split
  sit under More details, which opens when a rule fills one of them. A payee
  fills an empty category with its default, and rules run as soon as it is
  picked. Status is a labelled select here, in schedule occurrences and in
  Settings. Fields you had moved in Settings stay where you put them (#819).
- **Tours start only from a page's "?"** (on a phone, from More), which
  Payees, Categories, Tags, Templates and Rules now have. The first-visit
  card is gone. The demo band is one line, and the demo notice opens from it
  instead of by itself (#821).
- **Consistent wording**, mostly in Italian: Elimina and Rimuovi, Inserimento
  rapido, Importi smart, modulo transazione; "movimento" and "voce" no longer
  name a transaction. English drops "Please" from two error messages. Five
  page hints that restated the title are gone (Budget, Goals, Schedules,
  Reports, Currencies) (#822).
- **Small fixes.** Dates follow the date format in Payees, Tags, Vehicles,
  Schedules and the sheets. Schedules hides Mode when two or more rows all
  have the same one. On Accounts a group with one account has no subtotal,
  unless that account is in another currency. Vehicles' "Per 100 km" is
  "Consumption", with its unit in the cell, and Hide amounts now hides the
  odometer. The goal sheet shows the pace and the projected month on a
  desktop too (#823, #924).
- **The page keeps room for the scrollbar** from 768 px up, so content no
  longer shifts between pages that scroll and pages that do not (#823).
- **Dependency updates**, including TypeScript 6 and Playwright 1.66 (#899,
  #900, #928).

### Fixed

- **The footer in a narrow window.** With a mouse, below 1280 px (1120 px
  with the sidebar as a rail), the fixed footer cut off its last links.
  There it now ends the page, with a Links menu (#912).
- **Screen readers.** A register row's Edit, Delete and select box name the
  transaction. Sort buttons are named by their column, and a goal's bar
  reads both figures. Amount and Balance headings sit over their figures.
  The Notifications drawer and Categories' sections have proper roles (#820).
- **Review and the register.** In Review › Not confirmed, Delete is grey and
  snooze dates follow the date format. Tab reaches the register's Filters
  and Columns panels before the ledger. The new-version card no longer
  covers the register's foot bar, and the update notification now points to
  Settings › Administration (#784).

## [3.18.0] — 2026-12-09

The dashboard opens on Base, the same page for everyone, under a new bar and
menu. The server keeps its memory in bounds and answers an unchanged page
with a 304.

### Upgrading

- Two migrations run at start. 0077 adds the triggers behind the revisions
  that give a wallet's answers their ETags. 0078 builds an index for
  Reports' statistics. Back up the data volume first: migrations only go
  forward.
- The server now gives Go 80% of the container's memory limit, unless
  `GOMEMLIMIT` is set, and logs the figure at start. With no limit nothing
  changes. `docker-compose.yml` suggests `mem_limit: 512m` in a comment; a
  large wallet, a big import or a backup needs more (#833).
- Nothing to configure. A user who had changed the old dashboard grid keeps
  it, as Classic grid in Settings › Personalization › Dashboard.

### Added

- **Base dashboard.** The month's four figures (balance today, spent against
  last month, left in the budget, still to pay this month), the things to
  look at, cash flow over 12 months beside the next 30 days, this month's
  spending beside its budget, the accounts with a 12-month line, then the
  next scheduled payments beside the latest transactions of every account.
  Settings › Personalization › Dashboard turns on **Custom**, where Edit
  sections hides sections, moves them by pointer or keyboard, sets 1, 2 or 3
  per row, picks the cash flow's months and the forecast's account, and
  restores Base. `GET transactions` without `accountId` lists the wallet's
  latest transactions across its accounts (#814).
- **Linking after a bank reconnect.** When the bank gives its accounts new
  ids, an account with only one new candidate of its currency and kind is
  linked again by itself, and the connection's card names the accounts left
  to link (#870).

### Changed

- **One bar over the content for every page**, with the page's title, the
  search, the bell, the privacy eye, help and the page's main action always
  in the same place (#811).
- **The menu in three groups**, Money, Planning and Data. Review is back,
  with a count of the rows waiting; someone with a saved menu is offered it
  in the "New in the menu" card. Support CloudBank moves from the sidebar
  to the footer and Settings › Home (#812).
- **One KPI strip** on Scheduled, Budget, Goals and Reports. Budget gains
  "Categories over". On a narrow card the cells go two to a row, so no
  figure breaks in two (#813, #905).
- **Merging rows** starts from two selected rows only, from the bulk bar or
  the right-click menu; "Merge with…" on a single row is gone (#886).
- **The register's vertical scrollbar** stays in view when the table scrolls
  sideways, and PageUp and PageDown move by what is visible (#839).
- **Speed.** An unchanged wallet GET answers 304 with no body (#830).
  Answers are reused for 30 s and dropped after any write to the wallet
  (#831). Reports reads only the period's rows (#834). A register sorted by
  payee builds a page in 21 ms instead of 151 ms, and a select-all no longer
  asks once per payee (#873). The overview loads the entry sheet's lists
  when the sheet opens (#876). The demo no longer asks for AI settings it
  does not have (#837).
- **Memory.** The read pool has as many connections as the server has
  cores, at least 4, and closes idle ones. Every two minutes the server
  gives unused memory back to the system when 64 MB or more is waiting
  (#833).
- Dependency updates.

## [3.17.0] — 2026-12-03

The dashboard's work on the server drops to a third, the app starts from one
call, and the register shows what it cuts off when you rest the pointer on it.

### Upgrading

- No migration and no configuration change.

### Added

- **Hover tips in the register.** Resting the pointer on a payee, memo or
  category the register cuts off shows it whole, under the row. Settings ›
  Personalization › Register can show the whole transaction instead (memo,
  category or a split's lines, payment, tags, info, attachments), turn the tips
  off, set how long to wait before they show, and show them on the row the
  keyboard cursor stops on. Nothing changes on a touch screen or in privacy
  mode (#878, #880).

### Changed

- **The dashboard asks for each of its parts once.** `GET dashboard` takes
  `include=balances,spending,flow`; without it the answer is whole, as before.
  The sidebar, the dashboard and goals share the balances, the review counts
  come from `transactions/review/counts`, and the sums are done in SQL. On a
  100,000-row wallet one dashboard load takes 224 ms on the server, down from
  543–738 ms, and ten people loading it at once 0.97 s, down from 4 s; opened
  cold on a desktop the page is ready in 0.6 s, down from 1 s. A sum in another
  currency is rounded to the base currency once, not row by row, so a figure
  can differ by a cent from 3.16. Home Assistant's `summary` asks for the
  balances alone, and an unknown `include` part answers 400 (#832).
- **The app starts from one call.** `GET /api/v1/bootstrap` answers setup
  status, version, the signed-in user, their wallets, AI and notification
  settings together, so a page load makes 17 calls instead of 22. On a slow
  phone a page opened again is 100–300 ms faster (#836). The API's answers
  say `Cache-Control: no-store`, so the browser's Back button never brings a
  page back with settings from before a change, and a shared computer's cache
  keeps no one's finances (#882).
- Moving the cursor in the register no longer rebuilds every visible cell
  (#878).

## [3.16.0] — 2026-12-01

The register loads in pages, so a long account opens in seconds.

### Upgrading

- No migration and no configuration change.

### Changed

- **The register asks the server for 200 rows at a time** instead of the
  whole account, and loads the next ones as you scroll; grey placeholder rows
  show while a page loads. Filters, sorting, search, select-all, reconcile,
  jump to a row and merging rows work as before. On an account of about
  57,000 rows the register is ready in 4.7 s on a slow phone, down from
  17.4 s, and in about 0.5 s on a desktop, down from 2.1 s. The
  `cb.pagedRegister` browser switch is gone (#849).
- After an import, the register, the account balances, the dashboard and the
  review list are up to date at once (#849).
- Data a page loaded less than 5 seconds ago is not asked for again when
  another page opens. Coming back to the tab still refreshes live data, such
  as the register and the balances, at once (#849).

## [3.15.1] — 2026-12-01

### Fixed

- After an Enable Banking account is linked again under its new id, the next
  sync removes the old link, which the Bank sync page could not show. Before,
  every sync stayed "partial", naming the account as gone (#868).

## [3.15.0] — 2026-12-01

Bank sync keeps working after the bank is reconnected, and runs once a day as
scheduled. The app opens faster on a slow phone, and spending and refunds add
up the same way on every page.

### Upgrading

- One migration (0076, an index for the register) runs at the first start. On
  a large wallet that start can take a moment. Take a backup of the data
  volume before upgrading.
- If you reconnected an Enable Banking bank on 3.14.x, its accounts may have
  stopped importing: the next sync now names them. Link them again once on the
  Bank sync page.

### Fixed

- **Bank sync after a reconnect.** A reconnected Enable Banking bank can give
  its accounts new ids. The links now follow them, so the accounts go on
  importing; before, every sync read nothing and reported "ok" (#865).
- A linked account the bank no longer returns fails the sync and is named in
  its outcome, instead of a quiet sync that imports nothing (#865).
- A daily bank sync that fails, or reads nothing, waits for the next day's slot
  instead of asking the bank again every hour. A manual sync after the slot's
  hour counts as that day's run (#865).
- The register shows when the bank last synced, not the last attempt (#865).
- A session that ended goes back to sign-in, and is not retried. A page whose
  data failed to load (a server or network error) shows an error, not zeros,
  and each dashboard widget has its own *Try again* (#804).
- Spent figures read as how much was spent, on every page; Cash flow's In and
  Out and the dashboard strip no longer carry a + or − (#805).
- Goals: the amount column has its own name in every language ("Traguardo" in
  Italian), and budget lines on a phone show the full category path and "over
  by X of Y" (#806).
- The bell counts overdue bills, and bill reminders no longer lag by up to a
  day. Refunds lower Spent on the dashboard (#807).
- Reports' Spending counts by category kind, as the dashboard does: refunds
  lower it, split lines count one by one, and a category refunded in full has
  no row. Cash flow stays by sign (#807).
- Signing out clears what the pages had loaded, so the next person to sign in
  on the same browser never sees it.

### Changed

- **Faster first load.** The app's first download drops from 435 KB to 285 KB
  (gzipped): charts, drag and drop and the register's table load with the
  pages that use them. The reader's language starts downloading with the app,
  and the first data is asked for meanwhile. In our slow-phone test the first
  screen shows in 2.8–3.0 s, from 3.4–3.6 s (#835).
- The register API can answer pages of 200 rows, filtered and sorted in SQL:
  window parameters on `transactions/register`, and new `register/selection`
  and `register/position` calls (#844 to #848, #855). The app still loads the
  whole account; the paged register is behind the `cb.pagedRegister` browser
  switch, off by default, until it is switched on for everyone (#849).
- Dependency updates.

## [3.14.1] — 2026-11-28

### Fixed

- The register no longer shows two sideways scrollbars where scrollbars take
  room (Windows), and its header lines up with the rows there (#826).

## [3.14.0] — 2026-11-28

Sign in with a passkey, set up single sign-on from Settings, and a Settings
screen laid out like the Windows 11 app, with eight sections, search and
autosave. A bank mailbox can have several sources, and the register can
merge two rows, duplicate a transfer and select rows with Ctrl and Shift.

### Upgrading

- Six migrations (0070 to 0075) run at the first start. Take a backup of the
  data volume before upgrading.
- Passkeys belong to the hostname people open CloudBank at: they need HTTPS
  (or localhost), are not offered on a bare IP address, and the reverse proxy
  must pass the `Origin` header. Moving to a new domain means adding passkeys
  again. See [docs/reverse-proxy.md](docs/reverse-proxy.md).
- Saving single sign-on in Settings needs `CB_SECRET_KEY`, which encrypts the
  client secret; without it the save is refused.

### Added

- **Passkeys.** *Sign in with a passkey* on the login page, and the browser
  offers saved passkeys in the username field. A passkey replaces both the
  password and the two-factor code, because the device has already checked
  you with a fingerprint, a face or a PIN. Up to 10 per user, added and
  removed in Settings › Account; adding one needs a sign-in in the last 10
  minutes and sends a security notification. Not offered when sign-in is SSO
  only. An administrator can remove a user's passkeys from Users, which also
  signs that user out everywhere.
- **Single sign-on from Settings.** An administrator sets OIDC in Settings ›
  Administration › Single sign-on; a save takes effect without a restart.
  `CB_OIDC_*` environment variables still win when set, and SSO-only mode
  stays an environment setting; an SSO-only server can now start on the
  stored settings alone.
- **Several sources per mailbox.** A bank mailbox has up to 5 sources, each
  reading a folder with its own name, patterns and way of reading (patterns,
  AI or both).
- **Merge two rows** in the register into one, choosing each field, and
  keeping the bank's reference.
- **Duplicate a transfer** from its row menu: both accounts, the date, the
  amounts and the memo come filled in.
- **Ctrl and Shift click** select several rows in the register, the import
  preview and Review's proposed categories.
- **One wide column** in the register: Payee, Category or Note can take the
  free width (Columns panel, ↔).
- **IBAN and BIC** on bank, checking and savings accounts, optional and
  checked, with a copy button. Linking an account through Enable Banking
  fills a blank account number with the IBAN the bank reports.
- **Snooze a row from a mail** on Review until a day you pick, for the whole
  wallet. Until then it leaves the "to review" badge, the review reminders and
  Home Assistant's unconfirmed count.
- **Create a payee** from a Bank sync review row by typing its name.

### Changed

- **Settings** follows the Windows 11 Settings app: eight sections (Home,
  Account, Personalization, Wallet, Connections, Notifications, AI,
  Administration) instead of eleven, one row per setting, a search over every
  setting, and changes saved as you make them. Home shows security,
  connections and the date of the wallet's last JSON backup download. Old `/settings/...` links and `?tab=`
  addresses still open the right page.
- **Latest mails** on each mailbox start folded, behind a "read / to review"
  badge.
- Long memos wrap and grow in the transaction sheet instead of being cut.
- HomeBank 5.10.4 is the tracked release; its file format did not change.

### Fixed

- **Behind a sign-in proxy** (Authelia and similar), a lapsed proxy session
  now sends the browser to the proxy's login instead of failing until the
  cache was cleared.
- The import tab names CAMT.053, which the importer already read; the
  sidebar's collapse toggle stays at the foot when the sidebar is a rail; the
  register reaches the bottom of the window when the footer is hidden; and
  Budget's "today" label no longer makes the page wider than the window.

### Security

- Built with **Go 1.27.4** (GO-2026-6859 in `net/http`), plus the November
  Go and web dependency updates.

## [3.13.0] — 2026-11-03

A maintenance release: three dependency updates for security, and two tests
that began failing in November fixed. Nothing changes in how CloudBank looks or
works.

### Security

- **go-jose 4.1.6**, used to check single sign-on tokens. It fixes a denial of
  service when reading an identity provider's RSA keys, and panics on malformed
  JSON and CBC-HMAC input. RSA keys longer than 4096 bits are now refused;
  identity providers use 2048 to 4096.
- **fast-uri 3.1.9** and **serialize-javascript 7.1.4**, both used only to
  build the app; neither ships inside it.

### Fixed

- **The AI's log of what was sent** is now dated by the same clock that counts
  the monthly limit and clears entries after 90 days. A test had started
  failing on every run on 1 November; users saw no difference.

## [3.12.0] — 2026-10-21

The AI now helps with the chores around the numbers. It proposes rules for
the payees you always file alike, fills in Review's uncategorised rows in one
go, cleans up the raw names banks give payees, maps the columns of a CSV it
has never seen, answers questions about your money from CloudBank's own
queries, and reads a receipt's photo into the entry sheet. As before, each
job has its own switch and says what it sends, and nothing it proposes is
saved until you save it.

### Added

- **Rule proposals** on Rules and in AI insights: up to eight payees you keep
  filing under one category by hand (three or more of the last year's
  transactions no rule decides, four in five in the same category).
  **Create rule** opens the rule sheet filled in; saving it offers to fill in
  the payee's transactions still without a category. The model hears payee
  and category names and counts, never an amount, a memo or a date.
- **Propose categories** on Review's "Needs a category" card: a payee for each
  row, its own or one named in the bank's text, and a category from the
  payee's history or else from the model, which is sent the payee, the amount
  and the date. Every row stays editable; **Confirm** saves the ticked ones
  at once.
- **Clean up names** on Payees: the model, which sees the payee names only,
  groups raw bank names (`AMZN MKTP IT*2K3`) under one clean name, with a
  "payee contains" rule for the next imports. Everything is editable before
  **Apply**, and the last cleanup can be undone.
- **CSV columns.** The map step of a generic CSV shows one row per column,
  with its first value and the field it fills. With the AI on, a file nothing
  remembers is mapped by the model, which also tells the date order, decimal
  mark and sign from the column names and the shape of three rows (never
  their words). The mapping is remembered per wallet by the header row, so
  the next file from the same bank comes mapped without the AI; **Forget**
  drops it.
- **Ask your data** at the top of AI insights: a question in your own words.
  The model picks up to three of CloudBank's read-only queries (a total, by
  month, by category, the largest expenses, the balances), CloudBank runs
  them on the wallet, and the answer comes with **Numbers used**. The model
  never writes a query or sees a transaction; questions are not kept. Each
  counts as two requests.
- **Receipts.** **Scan a receipt** in the entry sheet opens the camera. The
  photo is shrunk in the browser, without the place it was taken, and only
  **Read with AI** sends it; the total, date, shop and a short memo fill in.
  It is never stored unless you tick **Attach the photo to the transaction**,
  and What was sent keeps a line about it instead of the photo.
- Each of these has its own switch in Settings → AI, off at first, except
  Propose categories, which uses Category suggestion's.
- Five migrations run at startup, for rule proposals, payee cleanups, CSV
  mappings and the new switches.

### Changed

- **Category suggestion** now also sends the date, for Review's proposals; its
  switch says so.
- Built with **Go 1.27.3**, which fixes GO-2026-6809 in `crypto/x509`.

### Fixed

- **Merging payees** now moves their templates, the rules that set them and
  their ignored recurring payments too, instead of leaving those without a
  payee.
- **AI insights' month picker** cut "September 2026"; it now fits the longest
  month in every language.

## [3.11.0] — 2026-10-21

The AI does more than fill in fields now. With your own model, it writes a
report on each month (and, if you like, each week and year), proposes budgets
from what you really spend, points out subscriptions that cost more, categories
grown lately, goals falling behind and transactions that look odd. CloudBank
works out every number; the model only writes the words, in a box you can tell
apart, and nothing it proposes is saved until you save it. Home Assistant can
show CloudBank's numbers as sensors, and a phone adds a transaction in two
taps.

### Added

- **Settings → AI, rebuilt.** Your provider (any OpenAI-compatible service, or
  a model on your own network that an administrator sets), then each job on its
  own switch, each saying what it sends; the wallets the AI may work on; a
  monthly request limit with this month's count; and the last 90 days of what
  was sent, word for word. Off, nothing goes to any model.
- **The AI box.** Everything the AI wrote sits in one frame with a slowly
  changing border (still under reduced motion, or when turned off), with
  **Why?** for the numbers it was given and thumbs to say whether it helped.
- **AI insights**, a page of reports the AI writes on a wallet's numbers: last
  month's on the 1st at 07:00 in your time zone, every Monday's and each year's
  if you tick them, or any month on **Generate now**. A new **AI report ready**
  notification opens it.
- **Budget proposals.** Up to five budgets a month from the six complete months
  before: a category spent on with no budget, or a budget gone over or not
  reached, gets the median rounded to 5. **Apply** opens the budget sheet
  filled in. On Budget, short on the overview and in AI insights.
- **Subscription proposals** on Schedules: the last payments over the amount
  saved, a schedule that looks doubled, one no longer seen in the bank.
- **Savings proposals**: up to three categories you spent more on lately, with
  what going back to before would keep a month; **Set budget** opens the sheet
  at the earlier level.
- **Goal proposals** on Goals: a goal falling behind gets what to put in a
  month (**Put in** opens the money sheet), one asking more than the wallet
  keeps a later date, one with no date a date. No investment advice.
- **Unusual transactions** on Review and the overview: a payee charged far more
  than usual, a large first payment to a new payee, the same charge twice in a
  few days. **Open in the register**, **It's fine**, and for a double charge
  **See the pair** among the possible duplicates. New ones reach the bell.
- **[The AI guide](docs/ai.md)**: setting it up, what each job does and sends,
  what stays with you, and the limit.
- **Home Assistant sensors.** `GET /api/v1/wallets/{walletId}/summary`, read
  with a personal API token: bills overdue and due this week, the next bill,
  this month's budget and what waits on Review, in plain decimals; balances only
  with `?balances=true`. [The guide](docs/home-assistant.md) has the YAML.
- **Quick add from the phone.** A long press on the installed app's icon offers
  **New expense** and **New income** (named in your language), opening the
  entry sheet on your default account with the sign set. On Android, sharing a
  bank's notification text with CloudBank opens the sheet with it: read at once
  by the AI's quick entry when it is on, or shown on top to copy from. Nothing
  is saved until **Save** ([how, and what an iPhone can do](docs/pages.md#adding-from-your-phone)).
- Seven migrations run at startup, for AI reports, schedules, proposals and
  unusual transactions.

### Changed

- **The category suggestion no longer sends the memo**, only the payee and the
  amount.
- **The web-app manifest** is now served by the server, so the shortcuts speak
  your language; it is no longer kept by the offline app shell.

### Fixed

- **Quick entry's amount** came back as `23.5`; it is written in the account's
  own format, `23,50`.

## [3.10.0] — 2026-10-20

CloudBank can now tell you things where you will see them: in a bell on every
page, and by push, email, Matrix, Telegram, Discord, Slack, ntfy, Gotify or a
webhook into Home Assistant. You choose which events go where and when. The
Schedules page finds the payments that come round with no schedule, shows what
each costs in a year, and puts the due dates in your phone's calendar.

### Added

- **The bell.** The first button of every page header (in the top bar on a
  phone) lists what CloudBank has to tell you, grouped by Today, This week and
  Earlier, with unread ones counted on it. A click opens the page it is about,
  switching wallet if needed, and **Mark all as read** clears it.
- **Settings › Notifications.** An overview of every channel with its state and
  how many events it gets, and a page per channel: how to connect it, and which
  events arrive there. Push moved here from Security.
  - **Push** on this device, as before.
  - **Email** through the installation's mail server (`CB_SMTP_*`), once you
    type back a code mailed to the address.
  - **Matrix**, to a room, with the installation's shared bot
    (`CB_MATRIX_HOMESERVER`, `CB_MATRIX_TOKEN`) or your own.
  - **Telegram**, from the installation's shared bot (`CB_TELEGRAM_TOKEN`,
    linked with one tap on **Connect your chat**) or your own, with an optional
    topic and silent sending.
  - **Discord** and **Slack**, through a channel's incoming webhook.
  - **ntfy**, on `ntfy.sh` or your own server, and **Gotify**.
  - **A webhook**: a JSON `POST`, signed when you set a secret. The guide has
    the Home Assistant automation that takes it.

  **Send a test** checks each one, and its page shows the last delivery or the
  last error. A channel that cannot be reached is retried for several hours,
  even across a restart. Tokens and webhook addresses are stored encrypted and
  never shown again; one on your local network needs an administrator.
- **Events.**
  - **Bills** due, for every member of the wallet.
  - **Security**: a sign-in from a new device, two-factor sign-in turned off,
    a new API token. These always reach the bell.
  - **Problems**: a bank sync that fails, a bank consent about to end, a
    mailbox that stopped reading, a bank mail nothing could read, and
    transactions waiting on Review longer than you chose (3 days by default).
  - **Money** (off until you turn it on): a large expense you did not type
    yourself, a balance under the account's threshold, a budget at 80% and
    100%, a goal reached or falling behind.
  - **Summaries** (off until you turn it on): a weekly and a monthly one, with
    money in and out, the period before, the top categories and the week's
    bills.
  - **Administration**: a new CloudBank version, for administrators.
- **Timing.** Each event goes out at once or in a **daily digest** at the hour
  you pick. **Quiet hours** hold push, email and chat overnight, except
  problems and security. **Thresholds and wallets** sets the per-account
  amounts, which wallets you hear from, and whether amounts appear outside
  the app. The bell is always immediate.
- **[The notifications guide](docs/notifications.md)**: every channel step by
  step, Home Assistant, and what an administrator sets up.
- **Found in your transactions.** The Schedules page offers the payments that
  come round with no schedule: the same payee, a similar amount, every week,
  month, three months or year, still going. **Create schedule** opens the sheet
  filled in from it; **Ignore** stops offering it.
- **What schedules cost in a year.** The list's figures lead with what goes out
  and comes in over twelve months, and each schedule shows its yearly total
  under its amount.
- **Add to calendar.** In the Schedules calendar view, a private address for
  your phone's calendar app (iPhone, Google Calendar, Outlook): every due date
  on its day with its name and amount, never a balance. It can be regenerated
  or turned off, and the same calendar downloads as a `.ics` file.
- Ten migrations run at startup, for notifications, their channels, deliveries
  and timing, known devices, where a transaction came from, ignored recurring
  payments and calendar addresses.

### Changed

- **A schedule needs a payee**, except a transfer. The payee sits under the
  amount in the sheet. Schedules saved without one, such as imported ones,
  still post: a banner counts them and **Complete them one by one** opens each
  in turn, and a new payee can also go to the transactions they registered
  without one.

### Fixed

- **Pages pick up what changed elsewhere.** A transaction from bank sync, a
  bank mail, a scheduled posting or another device showed only after a reload.
  Pages now refresh when you come back to the tab and every 30 seconds while
  it is visible.

## [3.9.0] — 2026-10-17

Bank mails read any mailbox now: Gmail, Libero, iCloud and the others over IMAP
with an app password, beside Outlook.com. The AI can read the mails no pattern
reads, Review asks about the ones the bank never booked, and one pattern can
cover every wording of a bank's notice. A guide walks through all of it.

### Added

- **Any mailbox, with an app password.** **Connect with IMAP** asks for the
  address, the provider (picked from the address, with its server filled in
  and a link to its guide on app passwords) and the app password, never your
  main one. CloudBank logs in first and saves nothing unless the server accepts
  it. The connection is always encrypted, to a server on the public internet.
  The app password is stored encrypted and never shown again; **New app
  password** checks a new one before it replaces the old. A password the server
  later refuses stops the mailbox until you enter a new one.
- **The AI can read bank mails.** Each mailbox chooses **How mails are read**:
  patterns only (the default), patterns then the AI, the AI then the patterns,
  or the AI only. It uses the AI set up in Settings › AI by whoever connected
  the mailbox. Only authenticated mails from the senders you list ever reach
  the AI provider, with card numbers, IBANs and other long numbers hidden
  first. The AI never chooses the account. A mail it wrote carries an **AI**
  badge in the history.
- **Review asks about mails the bank never booked.** A transaction read from a
  mail that the bank has not booked five days on shows under **Not confirmed
  by the bank**, with the nearest bank rows of its account. **Merge** keeps the
  bank's amount, date and reference and the mail's memo, category, payee and
  tags. A refused payment and its reversal show as one **Payment reversed**
  item, deleted together. The register marks transactions from mails with an
  envelope until the bank confirms them.
- **One pattern for every wording of a notice.** The pattern editor lists the
  mails it was tried on, and shows where a mail it does not read stops
  matching. Mark the same fields in that mail too and the pattern accepts both
  wordings. Mails it would newly read are listed as **New**, to check before
  saving.
- **Tours of Bank mails and of the pattern editor.** The Bank mails page has
  its tour; the editor offers its own the first time you make a pattern, and
  its **?** plays it again. Review's tour gains a step for unconfirmed rows.
- **[The bank mails guide](docs/bank-mails.md)**: a mailbox only for the bank,
  connecting each kind of mailbox, making patterns with an example, the AI,
  and what happens when the bank's own row arrives.
- Two migrations run at startup, for IMAP mailboxes and for the AI's settings
  of each mailbox.

### Fixed

- **Escape during a tour closes only the tour.** Over a sheet, such as the
  pattern editor, it also closed the sheet and lost what you had entered.
  Tours can also be followed with the keyboard: the card's **Next** button
  takes the focus.
- **A sheet scrolls what you focus clear of its header and foot**, instead of
  under the sticky Save bar.
- **Review offers the bank row nearest in amount first** when merging a
  transaction read from a mail, so a hotel's 180 meets the hotel's 205.40
  before the petrol station's 40 booked the day before.

## [3.8.1] — 2026-10-16

CloudBank can read your bank's notification mails and write them into the
register as cleared transactions. This is a preview. For now it reads
Outlook.com, Hotmail and Live mailboxes only; other mailboxes, over IMAP with
an app password, come next.

### Added

- **Bank mails** (Settings › Bank mails, preview). Connect an Outlook.com,
  Hotmail or Live mailbox by signing in to Microsoft, which can be done from
  your phone with a QR code. CloudBank only reads: nothing is marked read,
  moved or deleted. It reads one folder you choose, and only the mails that
  arrive there from the moment you connect. It needs `CB_SECRET_KEY` on the
  server, because the Microsoft credential is stored encrypted. Three
  migrations run at startup, for the mailboxes, their mails and the patterns.
- **Mails arrive on their own.** The server listens to the mailbox (IMAP
  IDLE), falls back to a check every few minutes where a server cannot listen,
  and runs a full check every 15 minutes, so a mail is never lost or read
  twice. The card says whether it is listening, checking or reconnecting.
  Whoever connected the mailbox gets a push notification when it stops working
  or the Microsoft sign-in expires, and, at most once a day, when mails arrive
  that no pattern recognises.
- **Patterns turn a mail into a transaction.** Start from a real bank mail,
  select what to take with the mouse or a finger (amount, memo, payee, card,
  date…) and choose the account and whether it is money out or money in.
  CloudBank writes the pattern, tries it on the sender's latest mails and
  shows the transaction each one becomes. Saving it can also apply it to the
  mails already waiting. A transaction from a mail is **cleared**, goes through
  your assignment rules, and is merged, not duplicated, when bank sync brings
  the same payment. Advanced shows the pattern's expression, which can also be
  written by hand.
- **Only authenticated mails write anything** by default: a mail whose sender
  the receiving server did not vouch for (DMARC or DKIM) shows as *not
  authenticated*, so a forged notification cannot fill your register.
- **The history of the latest mails** names what became of each one. A created
  transaction links to its row in the register, and a mail no pattern reads
  offers to make one.

### Fixed

- **A new currency follows your language.** Every currency added in CloudBank,
  including the one a new wallet starts with, used a dot for decimals, so a
  wallet made from scratch in Italian showed "1,234.56 €". A new currency now
  takes your language's separators: "1.234,56 €" in Italian, Spanish, German
  and Portuguese, "1 234,56 €" in French. Currencies you already have are left
  as they are; change them in Currencies.
- **A widened register column keeps its width.** It snapped back as soon as
  you let go. Two quick changes in the Columns menu no longer undo each other,
  and every preference shows at once instead of after the server answers.

## [3.8.0] — 2026-10-15

CloudBank speaks four more languages: Spanish, French, German and Brazilian
Portuguese, in beta. A privacy mode hides your money across the app, a server
can sign in through SSO alone, and the server's errors come in the reader's
language.

### Added

- **Spanish, French, German and Brazilian Portuguese**, marked **beta**. Each
  covers the whole interface, the push reminder and the demo, whose wallet,
  accounts, payees, categories and goals are seeded in the language it is
  started in. They were translated against a shared glossary
  (`docs/i18n/glossary.md`) of what each CloudBank word means and the term
  chosen for it in every language. The browser's language picks one on a first
  visit (`es-MX` → Spanish, `pt-PT` → Brazilian Portuguese), and a language
  loads only when it is used, so the app is no heavier for the ones you never
  pick.
- **A new language selector.** Sign-in, setup and the demo have a globe menu
  listing each language by its own name, with its name in yours under it.
  Settings › General shows a card per language; while a beta language is
  chosen, its card links to a form for native speakers to send corrections.
- **README in every language**: Italian, Spanish, French, German and Brazilian
  Portuguese, shorter than the English one, with a row linking them all.
- **Privacy mode.** An eye beside the **?** of every page (or **Shift+H**) blurs
  amounts, balances, totals, memos and payees across the app, sidebar and
  charts included. Dates, categories, account names and the shape of each page
  stay readable. It stays on, on that device, until you turn it off, and
  replaces the register's own switch.
- **Sign in through SSO only.** With `CB_PASSWORD_LOGIN=false` the login page is
  the provider's button. The first sign-in on a new server becomes the
  administrator, and `CB_OIDC_ADMIN_EMAIL` reserves it to one verified email.
  Ten one-time **access recovery codes** per person, made in Settings ›
  Security, get you in when the provider is down. `docs/sso.md` walks through
  Authelia.
- **The budget's tick says what it means.** The big bar names it ("today,
  15 October · 48% of the month"), and each line's tick explains on hover,
  touch or focus how that line stands against the pace. A line paid at most once
  a month lately, like rent, has no tick.
- **The guides are mirrored to the wiki** on every change.

### Changed

- **Server errors are in the reader's language**, with a sentence of their own
  for the ones a person meets (a wrong password, a name already taken, an
  expired bank consent…), and the server's technical detail kept apart under
  it.
- **Italian follows the glossary**: a transfer is a *giroconto*, a cleared
  transaction is *verificata*, a schedule is a *programmata*, and statuses agree
  with *transazione*.
- **Add transaction on the overview** opens the entry sheet right there, on the
  default account, instead of sending you to the register.
- **Large counts read right** in Italian, Spanish, French and Portuguese, which
  have their own plural for round millions.
- **OIDC is sturdier for every setup**: a provider that was down when CloudBank
  started is tried again at the next sign-in, and the email is read from the
  userinfo endpoint when the ID token leaves it out (Authelia since 4.39). One
  migration runs at startup, for the recovery codes.
- **The server builds with Go 1.27.2**, for ten standard-library security fixes.

### Fixed

- **A schedule edited and saved no longer reverts.** Opened again, its sheet
  showed the values from before the save, and a second save wrote them back. A
  transfer edited from the register did the same.
- **Add transaction on the overview** opened the entry sheet and shut it at once
  when the register had saved filters.
- **An SSO sign-in before setup is refused** with the password login on. It used
  to create an account that was not an administrator, leaving the server with
  none.
- **The status picker fits its card at 320px**, and its icons sit centred in the
  entry sheet.
- **The bills category says what it filters.** Its hint in Settings › Wallet
  still sent you to the Bills page, gone into Schedules in 3.7.0; it now names
  the dashboard's Bills widget and the overdue bills reminder.

## [3.7.0] — 2026-10-06

The secondary pages are rebuilt. Every page outside the register and the
overview now answers a question first, lists its entries full width and edits
them in a panel beside the list. Bills and Schedules become one calendar, and
CloudBank says when a newer version is out.

### Added

- **Schedules is a calendar of the month.** Bills joins Schedules. Each
  occurrence sits on its day as not registered, registered, cleared,
  reconciled or overdue, and occurrences registered months ahead land in their
  own month. Above it: what is still to pay, what is overdue, and what is
  coming in. Beside it, **Needs you** registers or skips in one click, with a
  sheet to change a bill's amount first. **All schedules** keeps the list.
- **Told when a newer CloudBank is out.** Once a day the server reads the
  published versions and tells administrators, in a card in the menu and in
  Settings › About, when a newer release (or a newer nightly, on `:latest`) is
  out, with the steps to update. Nothing is sent. Dismissing a release hides
  it until the next one (a nightly, for a week). An administrator can turn the
  check off in Settings › About, and `CB_UPDATE_CHECK=false` turns it off for
  the whole installation.
- **The wallet's total says what it adds up.** The balance beside the wallet and
  at the head of the dashboard names how many accounts it sums ("4 of 6
  accounts" when some are closed or left out of the totals), and opens a
  breakdown of them.
- **Rules can add tags and match on tags.** The rule's sheet previews, as a
  dry run, what it would match, and a rule's ▶ applies just that rule to the
  transactions it is the first to match.
- **Add a tag** before any transaction carries it.
- **Transactions remember the template** they were filled in from, so a
  template shows how often it is used.

### Changed

- **The secondary pages are rebuilt**, each in the register's style, with a
  396px side sheet (a bottom sheet on a phone) in place of the old dialogs:
  - **Categories**: each category's transactions, amount and share over the
    last 12 months, in two sections; Rows or Index view; a subcategory can move
    to another group or become a group of its own.
  - **Payees**: the default category and payment, and the category a payee
    usually gets, made the default in one click.
  - **Tags**: the categories each tag was mostly in, and its net amount.
  - **Currencies**: each rate with where it came from and when, which accounts
    use it, and how its amounts look, with a live preview.
  - **Templates**: those for quick entry and those behind a schedule, apart.
  - **Accounts**: reconciled, today and future balances, grouped by type, with
    the last reconciled date; a row opens its register.
  - **Rules**: each rule as a sentence with how many transactions it fills in.
  - **Budget**: one view, the month's (or year's) answer first: spent, left and
    days to go, then what is in the budget, what is not, and expected income.
  - **Goals**: what is saved, what to put aside each month, and what is free to
    spend; reached goals close into a history you can reopen.
  - **Vehicles**: what each vehicle costs to run over the last year, per
    kilometre and per 100 km, and its last fill.
- **Review leads back** to the register or the overview it was opened from.
- **A new version of the app is offered, not swapped in.** An open page shows
  a notice when a new build is installed, and switches only when you choose
  Update. A page whose code went missing in an update reloads once instead of
  breaking.
- **The server builds with Go 1.27.1**, the images run on Debian 13, and CI
  uses Node 26. Two migrations run at startup, in well under a second: one for
  the settings' revision, one for the instance's own settings.

### Fixed

- **Saving a split schedule keeps its lines.** The Schedules sheet dropped a
  split template's lines on save, so every posting after it came in
  uncategorised. The amount and categories of a split are now locked there, as
  for a transfer.
- **Settings no longer undo each other.** Two settings saved at the same moment,
  or from two tabs or two devices, could silently put one of them back. Saves
  now queue, and a save built from an older copy is retried over the newer one.
- **Missing files are a 404.** A request for a file that does not exist got the
  app's page instead, so a page left open across an update broke instead of
  loading the new build.

## [3.6.1] — 2026-09-29

A round of daily use after the first feedback. The register's filters move into
their side panel, the wallet's own lists get a menu group, a large wallet gets
faster, and a sweep of the server tightens how requests are checked.

### Added

- **A "Wallet data" menu group.** Categories, Payees and Currencies become menu
  pages; until now they were reached only from Settings › wallet › Manage data.
  They sit with Tags, Rules and Templates in a new group after Insights, and
  Money keeps Accounts and Transactions. A menu you have customised keeps its
  shape: the three new pages arrive hidden, and a card at the foot of the menu
  offers them once, with "Show them" or "Keep hidden".

### Changed

- **The register's header is one row.** On a desktop, the bank line (the last
  sync and the Sync button) sits beside the account's name.
- **Filters live in their side panel.** The chips no longer crowd the toolbar,
  and a red × on the Filters button clears them all. The panel is now called
  "Filters", runs the full height of the register, and on a desktop can be
  open together with Columns, one above the other.
- **When the filters match nothing**, the empty table goes and the message
  stands beside the panel.
- **Settings › wallet** no longer has Manage data: those pages are in the menu.
- **Faster on a large wallet.** Measured on 100,000 transactions:
  - the uncleared totals and the cash flow answer in milliseconds instead of a
    third to half a second;
  - the balance report takes under 200 ms instead of 400;
  - the review behind the register's bank line takes about half the time;
  - the CSV export takes under a second instead of nearly four.

  Responses and the app itself are gzip-compressed, and a full register is
  seven to nine times smaller on the wire. A migration rebuilds one index at
  startup, in well under a second on that wallet.
- **The server builds with Go 1.26.6.**

### Security

- **Saves check what they point at.** Transactions, templates, rules, payees and
  goals refuse an account, category, payee or vehicle of another wallet. Before,
  such a reference was stored, and names from another wallet could show through
  it. Upgrading is recommended for every instance with more than one user.
- **Requests to addresses a user gives stay on the public internet.**
  - SimpleFIN setup tokens and push subscriptions reach only public `https`
    addresses.
  - An AI provider on the local network (Ollama, LM Studio) can be set and used
    by an administrator only.
  - When an AI provider fails, only its status is shown, never its reply.
- **Idle connections close** after two minutes instead of staying open.
- CI checks the Go modules and the standard library for known vulnerabilities.

### Documentation

- The guides point to the Wallet data group for categories and payees.

## [3.6.0] — 2026-09-28

The first answers to the first public feedback. A reader found the
documentation missing, and writing it turned up three things a new user
could not do.

### Added

- **A user guide.** `docs/` gains guides for getting started, importing
  transactions, every page of the app, and backups, upgrades and restoring,
  with an index at `docs/README.md`. Settings › About and the footer link it
  as "Guide", first among their links.
- **Change your own password.** Settings › Security has a Password card: the
  current password, the new one, and the new one again. Changing it signs out
  every other session, while this device stays signed in. Until now only an
  administrator could reset a password.
- **Create a category or a payee from the entry sheet.** Typing a name that
  matches nothing offers "+ Create “Coffee”" (or "+ Add" for a payee). The new
  one is selected at once, and the rest of the sheet is kept. A category made
  there is top level, and an expense or an income as the amount's sign says.
  Split rows offer it too.

### Changed

- **Names no longer differ only in case.** A second payee "bar centrale" beside
  "Bar Centrale" is refused, and so is a category that repeats one at its
  level. The entry sheet shows the existing one instead of offering a new one.
  The Payees and Categories forms say so before saving, and point at Merge for
  duplicates already in the data.

### Fixed

- **Vehicles survive a wallet backup.** A wallet backup left out vehicles and
  which transactions belonged to them, so a restore lost both. Backups made by
  3.5.1 or earlier still restore, without vehicles.
- **The empty Payees page** says where payees come from: entering transactions
  and importing files.

## [3.5.1] — 2026-09-28

### Fixed

- **Importing a file with untagged rows no longer blanks the preview.** The
  preview's tags field could not take an empty list sent as `null`, and the
  whole page went white. The API now never sends `null` where a list belongs.
- **Import counts use the singular for one:** "1 row will be imported", not
  "1 rows", in the review and in the result after it.
- **A page that breaks shows a message, not a blank app.** The error stays on
  that page: the sidebar and the other pages keep working, and moving away
  clears it.

### Documentation

- The migration guide covers the nginx upload limit, and what to check after
  importing.

## [3.5.0] — 2026-09-28

The phone release. CloudBank was designed at 1280px, and it showed on a phone:
buttons wrapped, figures took a screen of their own, and pages leaned on
controls that no longer fitted. Most of this release is about giving a phone
its space back. Alongside it, the bank sync moves into Settings, and syncing
and reviewing happen from the register.

### Added

- **Sync an account, and see what it needs, from its register.** An account
  linked to a bank shows when it last synced ("2 hours ago") and a Sync button
  above its balances. Syncing no longer means leaving the ledger. When the
  account has rows waiting for a look, an amber "3 to review" appears beside
  them. These are imported rows with no category, or possible duplicates. The
  button opens Review on that account alone, and "Show all accounts" widens it
  again. It depends on what there is to review, not on the bank: a file import
  or two hand-entered rows can need it just as much.
- **Settings › About.** A new last section, for everyone: the version, the
  licence in a sentence, and the links to the source, the API docs, the
  donation page and HomeBank.
- **The footer can be turned off.** Settings › Appearance has a "Show the
  footer" switch, on every screen. It hides nothing: what the footer carries is
  also in Settings › About.
- **Skipping one tour can skip them all.** Turning down a page tour that was
  offered asks once whether the other pages should stop offering theirs. The
  "?" on each page still plays its tour, and resetting the tours in Settings
  turns the offers back on.

### Changed

- **Bank sync lives in Settings.** Settings › Bank sync & AI holds everything
  the Bank sync page had: providers, connections, schedules, linked accounts
  and history. The sidebar loses Bank sync, Review and the Banking group they
  sat in. Old links to `/bank-sync` land on the section, and the address
  Enable Banking returns to is unchanged.
- **Filters say how many are on, always.** The Filters button carries a count
  everywhere. On a desktop the chips naming each filter stay beside the search.
  On a phone, where they took a line or three above the ledger, they move into
  the filter panel. Reports work the same way. A register emptied by its
  filters says so, and offers to clear them.
- **Figures that do not fit a phone step through a strip.** The register's
  balances and the overview's figures took two lines, or a screen, on a phone.
  When they do not fit, they now sit in a strip one figure high, stepping every
  four seconds. A touch stops it, a swipe scrolls it, and with reduced motion
  it never moves by itself. The overview's headline balance stays large and
  still. Whether the figures fit is measured, not guessed: when they fit, and
  on every wider screen, they stay a plain row.
- **Accounts on a phone are one line each.** The desktop table squeezed the
  name and the amount until "Credit card" wrapped word by word and the € sat on
  its own line. At 320px the edit and delete buttons fell outside the card. Each
  account is now its name over its bank and share, its amount, which never
  wraps, and a ⋯ menu holding Edit, Valuations and Delete. A single tap on the
  row opens the account.
- **The footer folds on a touch screen.** At the end of the page it was three
  lines of links. It is now one line, the version and licence with a "Links"
  toggle that opens them one per row.
- **Phone headers fit.** A page's "?" sits on its title row, as a small round
  button, instead of taking the action row. At 320px "Add transaction" reads
  "Add", so the actions keep to one line.
- **The README points at Buy Me a Coffee first,** the easiest way to support
  the project.

## [3.2.2] — 2026-09-27

### Changed

- **The reports were redesigned.** One frame for every tab: a period bar, the
  register's filters, and a ⋯ for saved views and downloads. Each tab opens
  with its answer, the figure, before any control. Spending is a ranked list
  instead of a pie. Every chart has its figures beside it, and a period still
  running says "so far".
- **Review compares a possible duplicate field by field,** with what the two
  rows share dimmed so the differences stand out, and shows a bank's memo in
  full wherever a row needs a category.

### Fixed

- The reports now honour the transfer, "no status" and "uncategorised" filters.

## [3.2.1] — 2026-09-25

### Changed

- **Reconciled lines appear only under a status filter.** The register draws
  its "reconciled up to here" lines only while a status filter hides the
  reconciled rows, one per run of hidden rows, with its dates and count.
  Unfiltered, each row's status already says what a line would.
- The demo image is published with every release.

## [3.2.0] — 2026-09-25

The redesign. Every screen was rebuilt to one measured design — the shell, the
register, the overview, settings and the secondary pages — and checked against it
by measuring rather than by eye. Around it: an entry sheet beside the ledger that
you arrange yourself, page tours, and a public demo to try it all without
installing anything.

### Changed

- **Entering a transaction happens beside the ledger, not on top of it.** The
  entry form is now a panel that slides in from the right: the rows and the
  running balance stay visible while you type, and adding several in a row no
  longer blanks the page between each one.

  Modals are kept for the one thing they are good at — stopping you before
  something you cannot undo — and those now say what will actually happen
  ("they are gone for good, and the running balance of every later row
  changes") with buttons that name the action instead of "OK" and "Cancel".
  Deleting a transfer says plainly that it removes both entries, which is the
  part people do not expect. Dismissing one, however you dismiss it, counts as
  "no".

  The browser's own confirmation box is now gone from the whole app — accounts,
  payees, tags, templates, schedules, rules, goals, vehicles, API tokens, bank
  connections, the dashboard layout and the navigation menu. Each of those
  questions now names its consequence rather than restating itself: deleting a
  payee says the transactions stay but are left without one, deleting a tag says
  it comes off every transaction that carries it, removing a bank connection
  says the transactions already imported are kept. All of it is translated,
  which the browser's box never was.

- **Every page opens the same way.** One header across the whole app: the name
  of the page, a line saying what the page is actually for, and its actions on
  the right — instead of the hint floating above the buttons on one page, below
  them on the next, and missing on a third. On a phone the buttons drop under
  the title rather than squeezing it.

  A page with nothing on it yet now says what it is for and offers the first
  step, instead of a grey line reading "No rules yet.": rules explain that they
  read the text your bank sends so you stop retyping the same thing every month,
  and there is a button right there to write one.

  Statuses are words again. Mantine sets badges in capitals, which made
  "OVERDUE" and "PAID" the loudest thing on a row of figures you actually came
  to read; a status is now a word with a small coloured dot, and the colour
  still carries the meaning.

- **The ledger got its screen back, and its first line is the way in.** Filters
  and columns open beside the transactions instead of unfolding above them:
  everything they used to take, they took from the rows, and the rows are the
  page. On the side they cost width, which a ledger has to spare.

  Adding a transaction starts where the transaction will land — the first line
  of the register, or the N key — instead of a form sitting above it. The entry
  sheet opens beside the rows, which is where entering one belongs.

  The notice about rows a filter is hiding is one line now rather than a boxed
  alert. The register is explaining itself, not raising an alarm.

- **The register says which account it is, and what is hiding rows.** The page
  was called "Transactions" with the account in a dropdown beside the title —
  the same thing named twice, neither of them the subject. The account is the
  title now, and switching it is still one click, because the title is the
  switch. Searching is a field on the page instead of a control inside a panel
  that starts closed, since narrowing a ledger by text is the commonest thing
  anyone does to it.

  Active filters are chips you can read. A badge saying "3" told you that three
  filters were on without saying which, so the only way to find out was to open
  the panel and inspect every control; each filter now names itself and can be
  dropped on its own without disturbing the others.

- **The overview answers the question you opened it for.** It led with three
  bordered cards of balances and a donut. It now leads with one figure at forty
  pixels — what you have — and beside it what the period earned, spent and kept,
  so the balance has an explanation next to it rather than two more balances.
  The period is a row of segments (month through all time) instead of a dropdown,
  because five choices switched constantly deserve one click each.

  The widgets below lost their frames. A dozen bordered rectangles read as a
  form; as sections separated by air and a hairline, the figures inside go back
  to being the subject. "Where your money goes" is a list of rows now — name,
  amount, and a bar scaled against the largest — which survives being a third of
  the page wide, where a donut and its legend did not.

  Which balances appear is yours: Settings offers today, reconciled and after
  everything scheduled, and the ones you pick show on the overview and above the
  register both.

- **The gear is where it was drawn.** The style tile put it at the foot of the
  sidebar, beside your name; it had shipped as an entry at the end of the
  navigation list, which on a 1280x720 laptop sits 126px below the fold. The
  foot no longer scrolls with the pages, so the one destination you reach from
  anywhere is always on screen. Your name and the sign-out moved down there with
  it, which is also where the tile had them.

  Asking for support moved out of the header and stopped shouting. It was a
  filled red pill beside the ledger, which is the one place a red pill should
  never be — it reads as an alarm about your own money. It is now an outlined
  accent pill at the foot of the sidebar, quiet until you reach for it.

- **The text you were meant to read is now readable.** The whole app was
  measured against WCAG AA in both themes rather than eyeballed, and it was not
  passing. The "dimmed" grey that carries every page hint and every empty state
  sat at 3.3:1 in light and 3.5:1 in dark, under the 4.5:1 floor — the text
  explaining what a page is for was the hardest text on it. Error messages used
  a red that read at 3.3:1 on a white card, so the one message you must not miss
  was the faintest. And the donate pill put white on a gradient that fell to
  2.7:1 at its brightest point: it was least readable exactly where it was
  loudest.

  All three are fixed, along with the avatar initials, and `e2e/contrast-audit.mjs`
  keeps them fixed — it walks every page in both schemes and fails if anything
  drops under the floor.

- **The register's columns are yours.** Move them into the order you want, drag
  the edge of a heading to widen one, click a heading to sort by it — both remembered per user, so the
  register you arranged is the one you get back on another device. Sorting never
  recomputes the running balance: that figure belongs to its row, and a sorted
  register is a way of *finding* a transaction rather than of reading balances
  down the page.

- **Hide names and amounts for a screenshot.** One button in the register blurs
  payees, memos and figures while leaving dates, categories and the shape of the
  page legible — so a screenshot still shows how CloudBank works without showing
  what you earn. It is per-session on purpose: something you switch on for a
  moment, not a mode to wake up in.

- **The register puts the ledger first.** The three balances are a single line in
  the page header instead of three bordered cards in a block, and the filter
  panel starts closed — between them they were costing most of the screen above
  the transactions, which are what the page is for. A filtered register now also
  says when it is hiding newer rows: ask for everything unreconciled and the top
  line can be weeks old, which looks like the balance has drifted when it hasn't,
  so the register explains itself rather than leaving you to work it out.

- **Managing people moved into Settings.** Inviting someone or resetting a
  password is something you do twice a year, so it no longer holds a permanent
  row in the main menu: it is a *People* tab inside Settings, shown to admins.
  Existing `/admin/users` links still work — they land on that tab. Sidebar
  group headings also dropped their tracked-out capitals for sentence case,
  which is easier to scan.

### Added

- **Choose how far back the overview looks.** A period control in the header —
  this month, quarter, half-year, year, or all time, which is the default. The
  widgets that cover a span of time follow it, and any one of them can still pin
  a period of its own: a dashboard you already arranged keeps exactly the
  periods you gave it, because a widget you configured is an explicit choice and
  stays that way. Balances are untouched by it, since a balance is not a period
  quantity — it is simply what you have now. The register gained a half-year
  preset along the way.

- **The overview opens with what needs doing.** Above the widgets, a short strip
  lists the handful of things waiting — transactions with no category, overdue
  bills, budgets gone past, pairs that look like duplicates — each with the one
  link that fixes it. It disappears entirely when there is nothing to do, so
  seeing it means something is genuinely waiting. It sits outside the widget
  grid on purpose: widgets are yours to remove, and an overdue bill is not a
  preference.

- **Account balances in the sidebar, if you want them.** Off by default; pick up
  to three accounts in Settings and their balances sit at the foot of the
  sidebar. Only a negative balance is coloured, because colouring the healthy
  ones too would turn the sidebar into a traffic light.

- **The entry sheet shows what a transaction needs, and you decide the rest.**
  By default: date, account, memo, payment, category and the status as a row of
  icons; payee and everything else wait under **More details**. Settings →
  General moves any field either way. **Save and add another** gained a toggle
  that keeps every field for the next entry ("Save and keep"), and each button
  shows its key: ↵ saves and closes, ⇧↵ saves and starts another.

- **Page tours.** Each main page offers a short tour the first time you open it,
  in a card in the corner that never blocks the page, and the **?** in its header
  replays it. They replace the one first-login tutorial, which explained
  everything at once to someone who had not yet seen any of it. Settings →
  General turns the offers off, or resets them.

- **A public demo, and the `:demo` image it runs.** One click makes a throwaway
  account with a year of made-up data, in English or Italian. It is deleted after
  two hours without use, every night and on every update; bank sync talks to a
  pretend bank, and anything that would keep real secrets is switched off. See
  [docs/demo.md](docs/demo.md).

### Fixed

- **Save stays in reach in a long entry sheet.** A split of several lines made
  the sheet taller than the screen, and with its scrollbar hidden nothing said
  Save was further down. The foot now stays at the bottom, and the scrollbar
  shows.
- **"Reconciled up to here" shows when it helps.** It drew in the unfiltered
  register, where each row's status already says the same, and vanished under a
  filter, the one place it helps. It now shows only while a filter hides rows —
  under "Not reconciled", below the last row.
- **Chart axes show money.** The value axes of the dashboard and the reports
  printed stored minor units — 230,000 for a month of 2.300 €. They show the
  amount now, and the Balance report's minimum-balance line is labelled inside
  the chart instead of off its edge.
- **Forms stop overwriting what you type.** Forms, modals, dashboard widgets and
  the bank-sync panels filled themselves in when their data arrived, and a
  slow response could land after you had started typing and replace it.
- **A confirmation opens above the sheet that asked for it**, instead of behind
  it.
- **The register fits a 1280px screen without sideways scrolling**, and the
  spending pie fits on a phone.
- **Controls are the size the design gives them**, and at least 44px on a touch
  screen.
- **Accessibility, measured.** An axe audit (WCAG 2.2 AA, both themes) now finds
  nothing: every close button, input and progress bar has a name, the column
  panel's arrows say which column they move, and the ledger shows a focus ring.
  Sheets, dialogs and collapses no longer move under `prefers-reduced-motion`, and
  the register can be driven by keyboard alone, from the ledger to the sheet to a
  confirmation. The audits stay in `e2e/`.

## [3.1.0 – 3.1.5] — 2026-09-04 → 2026-09-17

Smarter **bank sync** — reconciliation against the entries you already have, a
review page, per-connection schedules and a third provider — the **Bills**
redesign, CAMT.053 import, and the first step of the design system.

### Added

- **A design system underneath the app.** The first step of the restyle: CloudBank
  now has its own blue as the default accent, two bundled typefaces (Public Sans
  for the interface, IBM Plex Mono for every figure, so a column of amounts lines
  up on the decimal), a proper heading scale, and controls that ease between
  colours instead of snapping. Nothing is fetched from a font CDN — the app is
  self-hosted and installs offline.

  The change underneath matters more than the paint: **colour now means one thing
  at a time**. The accent means "you can act here" and nothing else, because you
  can change it; income and expense have their own fixed pair that no longer moves
  when you pick a different accent. Green and red are gone from the accent picker
  for that reason, and a saved accent of green or red falls back to the new
  default until you pick another.

- **Bank sync via Pluggy (Latin America), experimental.** A third provider joins
  SimpleFIN and Enable Banking, on the same bring-your-own-credentials footing.
  Banks are linked in [Meu Pluggy](https://meu.pluggy.ai) — free for personal use
  — and CloudBank only reads them, so there is no consent redirect to set up:
  paste your application's client id and secret, add an item id, link the
  accounts. Credentials are verified when saved rather than at the first sync,
  and a credit card's inverted sign convention is handled, so card spending lands
  as an expense rather than income. Marked experimental: it follows Pluggy's
  published API but has not been exercised against a live bank.

- **Import ISO 20022 CAMT.053 statements.** The end-of-day statement most
  European banks offer as a download is now a first-class import format,
  alongside HomeBank `.xhb`, QIF, OFX/QFX and CSV: pick *CAMT.053* in the import
  assistant and the file runs through the same preview, duplicate detection and
  assignment rules as any other. The bank's own reference for each movement is
  kept, so re-importing an overlapping statement flags the repeats instead of
  duplicating them, and statements exported in ISO-8859-1 or windows-1252 are
  read correctly rather than rejected.

- **Scannable tables** — numbers now use tabular figures app-wide, so amounts and
  balances line up cleanly in columns (the register, every table, the dashboard),
  and tables share one compact, consistent density with a quiet row-hover highlight.
- **Consistent empty states** — list pages (accounts, transactions, schedules,
  templates, budget, payees, categories, rules) now share one centered
  icon-and-message placeholder instead of a bare dimmed line.
- **Grouped sidebar navigation** — the left nav is now organized into collapsible
  sections (Money, Planning, Banking, Insights, Settings) with the dashboard on
  top, so it reads as an ordered, mature menu instead of a long flat list. Collapse
  the sections you don't use (remembered per device).
- **Bank-sync reconciliation** — imported transactions are now matched against
  your existing **manual or scheduled** transactions (same amount within a date
  window) and **merged** into them instead of duplicated (the bank reference is
  carried over so future syncs recognise the row), imported with the right status
  (booked → **reconciled**, pending → **cleared**, and a pending row settles up to
  its booked form when it arrives), and given a **default payment mode** by account
  type (IBAN → direct debit, card → credit card). Whatever pending transactions a
  bank exposes are imported from the same call; many banks' PSD2 interfaces return
  only booked ones.
- **Bank-sync review** — a dedicated page listing imported transactions that still
  **need a category** (set it inline) and a **duplicate finder** for pairs that
  slipped through, each with **merge**, edit, delete, or **"not a duplicate"** (a
  dismissal that is remembered so the pair isn't surfaced again).
- **Bills, redesigned** — the Bills view now shows **one row per bill** with its
  **last successful payment** and its **next occurrence**, plus a **quick "add a
  bill" form** (name, amount, account, day of month) that creates a monthly
  scheduled outflow in your bills category.
- **Transaction bulk actions** — multi-selection **bulk edit** now covers category,
  payee, payment mode, status and **tags** (add or replace), plus **bulk delete**;
  reachable from the selection bar **and** the right-click menu, with **shift-click**
  range selection in the register.
- **Dashboard Tidy / Reset** — in edit mode, **Tidy** re-packs the widgets into a
  clean, gap-free grid and **Reset** restores the default layout.
- **CI & code review** — CodeQL static analysis runs on every pull request, and the
  end-to-end job builds the app image from a shared layer cache for faster runs.
- **Per-connection sync schedule & cached balances** — each bank connection has
  its own auto-sync **schedule**: the **time of day** and the **weekdays** it runs
  (in your local timezone), instead of a coarse interval. It syncs at most once per
  scheduled day. Account balances on the Bank sync page are also **cached**
  (refreshed at most every 12h) instead of fetched on every visit. Both keep
  CloudBank within PSD2's small per-day access budget.
- **Last-sync status** — each connection shows when it last synced and the outcome
  (ok / partial / error) of that attempt, for both manual and background syncs.
- **Sync history** — each connection keeps a short, expandable history of its recent
  runs on the Bank sync page: time, manual vs automatic, status, and a **per-linked-
  account** breakdown (fetched / imported / reconciled, or the error) — so anyone can
  see why a sync did what it did without reading server logs.
- **Bulk "not a duplicate"** — the duplicate finder can dismiss every surfaced pair
  at once, for when a fresh import flags many look-alikes that are all legitimate.

### Changed

- The background bank-sync timer (`CB_BANK_SYNC_INTERVAL`, now default `1h`) only
  controls how often the job **checks** for due connections; each connection's own
  frequency decides when it actually syncs.

### Fixed

- **CloudBank can be built on Windows.** Two source files whose paths differed
  only in case (`registerFilters.ts` and `RegisterFilters.tsx`) collided on
  case-insensitive filesystems, so imports resolved to the wrong module and the
  web build failed before it started — invisible to Linux CI. The filter model is
  now `registerFilterModel.ts`, line endings are pinned to LF by a
  `.gitattributes`, `npm run typecheck` actually typechecks (it silently checked
  nothing), and `CONTRIBUTING.md` lists the command behind each `make` target for
  contributors without a POSIX shell.

- **Dates now follow your own calendar, not UTC.** The register's **This month /
  This quarter / This year** filters were computed by converting a local date to
  UTC, so east of UTC every preset covered the wrong window — the last day of the
  period was excluded and one day of the previous period leaked in. The same
  conversion decided what "today" meant everywhere else, so a transaction entered
  in the evening west of UTC was pre-filled with **tomorrow's** date, and one
  entered just after midnight east of UTC with **yesterday's**. Every civil date
  is now derived from the local calendar, and the register's midnight roll-over
  waits for *your* midnight rather than UTC's.

- **PSD2 rate limit (HTTP 429).** Bank sync made two transaction calls per account
  (booked + an explicit pending call), doubling usage and tripping the ASPSP's
  "consented multiplicity per day" limit so nothing imported. It now makes a single
  call that already returns whatever pending the bank exposes. A new opt-in
  `CB_BANK_SYNC_DEBUG_PENDING` flag logs a booked/pending breakdown (and, on
  request, the exact provider response) to diagnose banks that return no pending.
  Using it confirmed that **Intesa Sanpaolo exposes only booked transactions**
  over PSD2 — pending charges are unavailable until they book — so the missing
  rows are a bank limitation, not a sync bug. See [docs/bank-sync.md](docs/bank-sync.md).

### Removed

- **The dedicated marketing site.** The Astro one-pager under `site/` and its
  GitHub Pages workflow are gone; CloudBank is presented from
  [easly1989.github.io](https://easly1989.github.io) instead. Nothing in the app
  (server or web) depended on it, so this changes no behaviour — only the
  donation links now point at the consolidated donation page.

### Security

- **Bounded dashboard income/expense window.** The `ieMonths` query parameter was
  clamped only to non-negative; a large value flowed into a slice allocation, so an
  authenticated user could request an enormous window and exhaust server memory. It
  is now capped at the existing 120-month maximum (fixes a CodeQL
  `go/uncontrolled-allocation-size` finding).
- **Dependency automation.** Added a `.github/dependabot.yml` (weekly, grouped
  minor/patch PRs across Go, npm, Docker and GitHub Actions) and documented that
  `CB_SECRET_KEY` should be a strong, high-entropy value.

## [2.0.0 – 3.0.3] — Post-parity releases (2026-07 → 2026-09)

Built on the 1.0 parity base across many point releases: the **2.x** line brought
deep **personalization** and HomeBank **interop** with onboarding polish; the
**3.x** line brought the post-parity push — **automatic bank sync**, security
(**2FA**, scoped API tokens, encrypted secrets), the phone (installable **PWA** +
web push), and **opt-in AI**. (Granular per-tag notes weren't kept; the entries
below summarise the line.)

### Added

- **Scheduled background bank sync** — auto-sync connections are refreshed on a
  timer (`CB_BANK_SYNC_INTERVAL`, default 12h), so transactions arrive without
  clicking "Sync now". A per-connection toggle turns it off, and an Enable
  Banking connection whose consent has expired is skipped (reconnect it to
  resume). Enable Banking connections also show their consent expiry and a
  one-click **Reconnect** that renews it while keeping the account links.
- **Optional secret encryption at rest** — set `CB_SECRET_KEY` to encrypt
  CloudBank's reversible server-side secrets (bank credentials, AI API keys, 2FA
  secrets, the web-push signing key) with AES-256-GCM. Opt-in and backward
  compatible: without it, secrets are stored in plaintext as before; set it and
  each secret is encrypted on its next write.
- **Automatic bank sync** — import transactions straight from your bank,
  de-duplicated and run through your assignment rules, via two
  **bring-your-own-credentials** providers: **SimpleFIN** (worldwide; a ~$15/year
  SimpleFIN Bridge subscription) and **Enable Banking** (EU/EEA + UK via PSD2 — a
  free sandbox to test, your own production application for real accounts).
  Credentials (the SimpleFIN access URL, the Enable Banking application key) are
  stored server-side and never returned to the client; CloudBank never sees your
  bank login. See [docs/bank-sync.md](docs/bank-sync.md).
- **Savings goals** — manual piggy-bank goals with contribute / withdraw, a
  progress bar and an optional target date; included in wallet backup/restore.
- **Bills view** — a "what's due" surface over scheduled transactions, with
  upcoming / due / overdue state and one-click posting.
- **Full-text register search** — search across memo, payee, category and info
  from the register.
- **Two-factor authentication (TOTP)** — optional per-user 2FA with authenticator
  apps (QR enrolment + one-time recovery codes) and a two-step login.
- **Personal API tokens** — scoped, revocable bearer tokens for programmatic
  access (a `Bearer` request bypasses the session CSRF guard); the token secret is
  shown once at creation.
- **Installable PWA** — a web-app manifest, icons and an offline app shell, so
  CloudBank installs to the home screen / desktop.
- **Web push notifications** — opt-in browser push (VAPID; keys stored
  server-side), used for schedule / bill due reminders.
- **Opt-in AI category suggestions** — provider-agnostic, **bring-your-own-key**;
  suggests a category for a transaction from its description. The API key is
  write-only and never returned to the client.
- **Opt-in AI natural-language entry** — type "coffee 3.50 yesterday" and get a
  pre-filled transaction to review before saving (same BYO-key setup).
- **Documented bank-import plugin contract** — a stable CSV/OFX/QIF import-plugin
  contract ([docs/import-plugins.md](docs/import-plugins.md)) plus broader
  debit/credit CSV column mapping.
- **Fully customizable, free-form dashboard** — place and resize widgets anywhere
  on a snap grid (not just reorder); add **multiple instances of any widget** from
  an "Add widget" palette, each with its **own settings** (e.g. two spending
  donuts over different periods); the layout persists per user and stacks to a
  single column on phones. New widget types beyond the standard set: a single
  **account balance** card, a **recent transactions** list, a **key-figure**
  big-number, and a free-text **notes** card. Existing dashboards are migrated
  automatically.
- **Per-account default payment mode** — each account can pre-fill the payment
  mode of new transactions (e.g. Direct Debit for a bank account, Credit Card for
  a card); a chosen payee's own default still takes precedence.
- **Selected-transactions total** — selecting rows in the register now shows the
  selection's net total (plus an income/expense split for mixed selections) in the
  bulk bar, HomeBank-style.
- **Scheduled income/expense summary** — the Scheduled page shows the recurring
  income, expense and net normalized **per week / month / year** at a glance.
- **HomeBank-style dashboard** — pick an account and **Add** opens the full
  transaction modal; the spending donut shows **percentages**; the income/expense
  chart is wider; and the Upcoming panel is split into **Recurring / Future /
  Reminders** tabs, each with post / skip / edit actions.
- **Themes** — an **accent-colour picker** alongside light / dark / auto; the
  light/dark toggle now persists as a user setting (survives a refresh).
- **Collapsible sidebar** (icon rail) and **pinnable, reorderable navigation**
  with a "More" group for unpinned items.
- **Templates** — a dedicated management page (create/edit/delete), and templates
  are offered when entering a transaction instead of appearing as "upcoming".
- **HomeBank `.xhb` export** — download a wallet back to a HomeBank file
  (round-trips with the importer); available from the wallet's backup section.
- **Desktop-style income/expense chart** on the dashboard (diverging bars around
  a zero line) with a selectable period.
- **Smart amount entry** (HomeBank style) — `12.40` and `12,40` are both read as
  decimals; a per-user preference, on by default.
- **Double-click any grid row** — register, budget, currencies and the other
  management grids — to open it for editing.
- A **first-login tutorial** (coachmark tour) — dismissable, shown once per user,
  and restartable from Settings.
- **Brand logo/icon** beside the app name and as the favicon.
- A footer **donation** link (PayPal) and a **HomeBank** credit link.
- An **animated landing site** (Astro) published to GitHub Pages, now featuring
  real app screenshots and a mouse-reactive background.
- CI: a weekly **HomeBank version watch** that opens a compatibility-review issue
  when a newer HomeBank release appears.
- The **Schedules** grid now shows each scheduled transaction's **amount**.
- **Accounts** show both today's balance and a separate **projected future
  balance** (initial balance plus all dated transactions, including future ones).
- A **show / hide future transactions** toggle in the register's filter bar.
- A per-wallet setting to **pre-register scheduled transactions up to N months
  ahead** (HomeBank style, up to 3 months), used by the auto-posting scheduler.

### Changed

- The **wallet switcher** now lists only wallets + "Create wallet"; categories,
  payees, currencies, integrity, backup/restore and `.xhb` export moved under
  **Settings → Wallet**.
- **Import / export moved into Settings → Wallet** (it is wallet-scoped) and is
  no longer a separate sidebar item; the old `/import` route redirects there.
- The wallet **Settings tab is titled after the active wallet** and its sections
  (general, import, backup, danger zone) are grouped behind a section selector so
  they no longer overflow the page.
- **Settings, Import and Preferences** pages now use the full page width instead
  of a narrow centred column.
- **Dates** are rendered everywhere in the user's configured format.
- **Faster initial load** — the app is code-split per route with vendor chunks and
  imports only the chart pieces it uses, so the first download is much smaller.
- Modernized the stack (React 19, Mantine 9, Vite 8, React Router 7, current Go
  dependencies) and internal refactors (per-domain API client, dedicated
  vehicle/tag packages, a SQLite read pool for read-only queries) with no change
  in behaviour.
- Documentation now states parity with **HomeBank** (no fixed version), so it
  tracks current and future HomeBank releases.

### Fixed

- Reports: the **Statistics** pie is larger with a side legend, and the **Trend**
  and **Balance** charts render immediately instead of appearing blank until a
  control is changed.
- The **theme toggle** now switches on the **first click** (previously the first
  click was a no-op when the system theme resolved to "auto").
- **Chart legend and axis text** stay readable in both light and dark themes and
  update correctly when toggling the theme (they no longer keep stale colours).
- **Account balances** are computed from the account's transactions instead of
  always showing the initial balance (often zero).
- The dashboard **quick-add** row no longer stretches wider when a tag is added.
- Italian status labels aligned with the HomeBank desktop wording.

## [1.0.0] - 2026-06-22

The first public release: a self-hosted, web-based personal finance manager with
HomeBank feature parity, shipped as a single Docker container.

### Added

- **Accounts** of every HomeBank type (bank, cash, checking, savings, credit
  card, liability, asset, investment) with per-account currency and flags.
- **Transactions** with 12 payment modes, the cleared/reconciled status
  lifecycle, category **splits**, free **tags**, **internal transfers**
  (including cross-currency), bulk edit and duplicate detection.
- **Register** view with a server-computed running balance, rich combinable
  filters, and a statement **reconciliation** workflow.
- **Scheduled transactions** with automatic posting and a startup catch-up,
  reusable **templates**, and **assignment rules** for auto-categorisation.
- **Budgets** (same-every-month or twelve monthly values) and a full suite of
  **reports** — Statistics, Trend Time, Balance, Budget and Vehicle cost — with
  charts and CSV/PNG export.
- **Import**: native HomeBank `.xhb`, plus CSV (HomeBank dialect and generic
  mapped), QIF and OFX/QFX, through a shared import assistant with duplicate
  flagging, on-import rules and OFX FITID de-duplication. **Export**: CSV and QIF.
- **Multi-currency** with manual rates and online ECB rates via frankfurter.app
  (no API key), with graceful degradation to manual rates.
- **Preferences** (language, theme, date format, start screen, default account),
  a wallet **integrity check** with fixes, **wallet backup/restore** as portable
  JSON, and an admin `VACUUM INTO` hot backup of the whole database.
- **Multi-user**, admin-managed (no self-registration), with first-run setup,
  argon2id passwords, CSRF protection and login rate limiting.
- Responsive UI with light/dark themes and **English + Italian** translations.
- Interactive **API documentation** (Swagger UI) at `/api/docs`.

### Infrastructure

- Single distroless Docker image (amd64 + arm64), SQLite on a `/data` volume.
- CI (lint, race tests, build, Docker smoke, Playwright e2e) and automated GHCR
  publishing (`:latest` nightly, `:main` stable, `:vX.Y.Z` per release).

[Unreleased]: https://github.com/easly1989/cloudbank/compare/v3.24.0...HEAD
[3.24.0]: https://github.com/easly1989/cloudbank/compare/v3.23.0...v3.24.0
[3.23.0]: https://github.com/easly1989/cloudbank/compare/v3.22.0...v3.23.0
[3.22.0]: https://github.com/easly1989/cloudbank/compare/v3.21.2...v3.22.0
[3.21.2]: https://github.com/easly1989/cloudbank/compare/v3.21.1...v3.21.2
[3.21.1]: https://github.com/easly1989/cloudbank/compare/v3.21.0...v3.21.1
[3.21.0]: https://github.com/easly1989/cloudbank/compare/v3.20.1...v3.21.0
[3.20.1]: https://github.com/easly1989/cloudbank/compare/v3.20.0...v3.20.1
[3.20.0]: https://github.com/easly1989/cloudbank/compare/v3.19.2...v3.20.0
[3.19.2]: https://github.com/easly1989/cloudbank/compare/v3.19.1...v3.19.2
[3.19.1]: https://github.com/easly1989/cloudbank/compare/v3.19.0...v3.19.1
[3.19.0]: https://github.com/easly1989/cloudbank/compare/v3.18.0...v3.19.0
[3.18.0]: https://github.com/easly1989/cloudbank/compare/v3.17.0...v3.18.0
[3.17.0]: https://github.com/easly1989/cloudbank/compare/v3.16.0...v3.17.0
[3.16.0]: https://github.com/easly1989/cloudbank/compare/v3.15.1...v3.16.0
[3.15.1]: https://github.com/easly1989/cloudbank/compare/v3.15.0...v3.15.1
[3.15.0]: https://github.com/easly1989/cloudbank/compare/v3.14.1...v3.15.0
[3.14.1]: https://github.com/easly1989/cloudbank/compare/v3.14.0...v3.14.1
[3.14.0]: https://github.com/easly1989/cloudbank/compare/v3.13.0...v3.14.0
[3.13.0]: https://github.com/easly1989/cloudbank/compare/v3.12.0...v3.13.0
[3.12.0]: https://github.com/easly1989/cloudbank/compare/v3.11.0...v3.12.0
[3.11.0]: https://github.com/easly1989/cloudbank/compare/v3.10.0...v3.11.0
[3.10.0]: https://github.com/easly1989/cloudbank/compare/v3.9.0...v3.10.0
[3.9.0]: https://github.com/easly1989/cloudbank/compare/v3.8.1...v3.9.0
[3.8.1]: https://github.com/easly1989/cloudbank/compare/v3.8.0...v3.8.1
[3.8.0]: https://github.com/easly1989/cloudbank/compare/v3.7.0...v3.8.0
[3.7.0]: https://github.com/easly1989/cloudbank/compare/v3.6.1...v3.7.0
[3.6.1]: https://github.com/easly1989/cloudbank/compare/v3.6.0...v3.6.1
[3.6.0]: https://github.com/easly1989/cloudbank/compare/v3.5.1...v3.6.0
[3.5.1]: https://github.com/easly1989/cloudbank/compare/v3.5.0...v3.5.1
[3.5.0]: https://github.com/easly1989/cloudbank/compare/v3.2.2...v3.5.0
[3.2.2]: https://github.com/easly1989/cloudbank/compare/v3.2.1...v3.2.2
[3.2.1]: https://github.com/easly1989/cloudbank/compare/v3.2.0...v3.2.1
[3.2.0]: https://github.com/easly1989/cloudbank/compare/v3.1.5...v3.2.0
[3.1.0 – 3.1.5]: https://github.com/easly1989/cloudbank/compare/v3.0.3...v3.1.5
[2.0.0 – 3.0.3]: https://github.com/easly1989/cloudbank/compare/v1.0.0...v3.0.3
[1.0.0]: https://github.com/easly1989/cloudbank/releases/tag/v1.0.0

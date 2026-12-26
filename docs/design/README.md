# The design spec, as numbers

The UI is built against one design artefact: the **"CloudBank restyle — style tile"**
Artifact. Its seven boards are the target — foundations, dark, the register, the
overview, settings, the secondary pages, and entering & deciding.

A screenshot of a mockup is not a specification. You cannot read a column width,
a font weight or a row's grid template off one, and building "towards" a picture
produces something that looks vaguely right and is wrong everywhere. So the
boards are extracted as **measured data** and the UI is built to those numbers.

## The files

`extract-spec.mjs` renders each board and dumps every element that paints
something: its text, position, size, font size and weight, whether it is in the
money face, colour, background, border, radius, padding, gap, and — for rows —
the grid template that puts the columns where they are.

```bash
# 1. export the artefact's boards as standalone HTML into a folder
# 2. serve it
python -m http.server 8123
# 3. extract
node docs/design/extract-spec.mjs http://127.0.0.1:8123
```

One JSON per board lands beside the script. Re-run it whenever the artefact
changes: the diff then says exactly what moved, which is the point of keeping
them in the repo rather than in someone's screenshots folder.

## How to use them

Build to the numbers, then **measure the built page and compare it back**. "It
looks close" is not a check — every time that was the check on this project, the
result was wrong in ways nobody could name until the numbers came out.

Two things the extraction cannot tell you, so read the artefact itself as well:

- **The canvas notes** — the yellow stickies — carry the reasoning behind the
  layout, and the HTML export drops them. They live in the artefact's
  `project/canvas.json`.
- **Annotations are not UI.** Each board has explanatory prose around the mock
  (the line under the register, the paragraph beside the columns panel). Those
  describe the design; they are not elements to build.

## What the app has that the design does not

The tile is a design for the shape of the app, not an inventory of its features,
so a few things in CloudBank have no counterpart on a board — the sidebar search
row, the register's reconcile and transfer workflows, several dashboard widgets.
Where that happens it was a decision, not an oversight; see #449 for which ones
and why. Adding to that list is fine, but say so rather than letting the two
drift apart quietly.

Added since:

- **A bar over the content** (#811, A1 of the #810 mockup). The tile has no bar
  across the top; the app now has one over the content only, so the sidebar
  keeps the window's full height with the brand and the wallet at its head. It
  is 64px tall with a 1px rule under it. On the left is the page's title at
  24/700, which replaces the title in the page. On the right, 10px apart, come
  the search (a 240 by 40px row, moved from the head of the sidebar), then the
  bell, the privacy eye and the page's "?" as 40px default icon buttons, then
  the page's other buttons. A 1px by 24px rule follows, then the page's main action
  as a filled 40px button. Where the bar is under 1080px wide the search
  becomes its icon, and when the other buttons would cut the title they fold
  into a "⋯". On a phone the bar is 52px: the menu button, the title at
  17/700, the bell, a "⋯" holding the eye, the "?" and the other buttons, and
  the main action as an icon. A page's line on what it is for stays in the page, 24px under the bar. The
  "?" below is now in the bar.
- **The menu in three groups** (#812, B2 and G2 of the #810 mockup). The tile's
  sidebar is 265px wide with 20px above and 14px at the sides; the brand and the
  wallet card stay at its head, and the search has moved to the bar (#811). The
  menu is three groups, 16px apart, with no rules or boxes: Money (Dashboard,
  Accounts, Transactions, Review, Scheduled), Planning (Budget, Goals, Reports,
  Vehicles, AI Insights) and Data (Categories, Payees, Tags, Rules, Templates,
  Currencies). A group's label is 12/500 in the nav label colour, with 8px at the
  sides and 6px under. Its items are 32px high, 1px apart, with a 7px radius,
  an 18px icon 10px from the label, and 14px type; the current page is 500 on
  the active tint.
  - Data starts closed. Its label then shows the number of pages it holds, 12/600
    in the mono face, before the chevron. A closed group that holds the page you
    are on opens by itself. The choice is kept on the device.
  - Review sits between Transactions and Scheduled. It shows the rows waiting
    (uncategorised plus possible duplicates) as a pill: 12/600 in the mono
    face, 18px line, 1px by 8px padding, fully rounded, `#9a6100` on `#fff3bf` in
    light and `#e0a43c` on `#3d2e12` in dark. At zero, or while the count is
    unknown, the entry stays and the pill does not. On the rail the pill is an 8px
    yellow dot on the icon; the tooltip and the accessible name say the count.
- **The KPI strip** (#813, D2 of the #810 mockup). One card of equal cells split by
  1px rules, in the register's surface and border (`--cb-ledger-surface`,
  `--cb-ledger-border`), with a 10px radius. Each cell has 16px above and
  below and 20px at the sides, and 8px between its lines: the label at 12/500 in
  the nav item colour, the figure in the mono face with tabular figures, and a
  12px context line in the dimmed colour. The first cell leads: its figure is
  28/600 where the others are 22/500, all on a 35px line. A figure in words, or
  past a million, wraps inside its cell. The dashboard has four cells, and
  Scheduled, Budget, Goals and Reports have three.
  - A card narrower than 720px (a tablet beside the sidebar, a phone) goes two cells
    to a row, with the odd last cell across the whole row: figures 18px, the
    lead 22px, 12px above and below and 16px at the sides, rules between rows
    and columns. Under 340px it is one cell to a row.
  - On the phone's dashboard (under 768px) the lead cell takes the first row at 28/600
    and the others pair up at 22/500 with a -0.01em tracking, 10px above and 12px
    below and at the sides, in an 8px radius. Labels there are 600 in the text
    colour, and the balance's label is a 44px target.
- **The Base dashboard** (#814, E1 of the #810 mockup). The design draws the
  dashboard as flat sections between 1px rules, not cards, 24px apart in a
  column. From the top:
  - The strip of #813: Balance today (with its accounts, and the reconciled
    figure under it), Spent in the month (against the month before), Left in
    budget (turning to "Over" in the attention colour below zero, with the plan and
    the days to go) and Due in the month (with the scheduled count and the late
    ones, in the attention colour).
  - Mine (#903): the reader's pins, when there are some.
  - Things to look at (#810 answer 4): one box with a 1px attention border, 10px
    radius and 16px above and 20px at the sides; a 14/600 heading, then one line
    each, 8px apart. A line is a count in the mono face at 600 (26px wide), the
    text dimmed, and its link at the right in 600. A phone drops the link under the
    text, in line with it, and uses 16px at the sides.
  - Then rows of sections, each row 24px under a 1px rule, its sections 56px apart.
    The order is: cash flow (12 months, 220px chart) twice as wide as the 30-day
    forecast (130px chart); the month's spending by category beside the month's
    budget; the accounts alone (48px rows: name over type, a 120px sparkline
    28px high, the balance in a 150px column); then upcoming scheduled beside the
    latest transactions (48px rows: a 52px date, the name over a 12px line, the
    amount). A section's title is 15/600 and its link 13/600 in the accent text
    colour, 16px apart from the body. Dimmed text is 12 or 13px.
  - Nothing here is a period switch: Base shows the current month, and the period
    stays in Reports and in the custom layout.
  - Under 720px of page width the rows stack and each section keeps its rule.
  - On a phone (under 768px) the page is one column, 12px apart: the strip, the
    pins, the things to look at, the latest transactions, what is scheduled next and
    the month's spending. Each is a heading (15/700) over a card with the
    register's surface, a 1px border and an 8px radius, its rows split by a rule.
    The cash flow, the forecast, the budget and the accounts stay on the larger
    screens.
- **The collapse-sidebar button in the sidebar foot** (#465). The overview board
  puts only the gear beside the user row; the app keeps a 34px button to fold
  the sidebar into a rail, so the user row is 162px wide instead of 198.
  `e2e/design-size-audit.mjs` checks that row's height only, for this reason.
- **Page tours** (#421). The boards draw no help at all. Each page with a tour
  has a **?** in the bar over the content (#811): a 40px default icon button,
  like its neighbours. The two
  settings pages with tours (Personalization, Wallet, Bank sync, Bank mails)
  put it beside the page title.
  The first time a page is opened, a 320px card in the bottom-right corner
  offers its tour. It is not a dialog, and it sits above the page but below any
  modal.
- **The entry sheet's fields are the reader's to arrange** (#469). The Entering
  and deciding board draws Date · Account, Memo, Category · Payee. The app's
  default order is now the payee-first one of the #817 entry below.
  Settings → Personalization → Transaction sheet moves any field either way,
  and names the default a new entry takes when the date or the account is
  out of view. The board's "Save and add another" gains a joined toggle on its
  left, which keeps every field for the next entry and relabels the button
  "Save and keep". The board's "Enter saves ↵" line is gone. Each foot button
  instead shows its own key after its label: ↵ on Save (save and close) and ⇧↵
  on the other (save and start another). The keys are hidden on a touch screen.
  This makes both buttons wider than the board draws, so the audit checks their
  height and type only. It still measures the amount, a paired field (Date) and
  a full-width field (Memo; from #819 Payee, as Memo moves under More details)
  against the board.
- **The demo build's band and notice** (#420). Only the `:demo` image has them.
  A yellow band opens every page, with "What's different here?" at its right.
  On the dark theme that link takes the band's own text colour, underlined,
  because the accent blue falls to 3:1 there. The band opens a notice, which also
  opens by itself on the first visit. The login card becomes a single "Start the
  demo" button. Settings loses Security. Integrations becomes Bank sync, with no
  AI. The Data section keeps the downloads but not the restore. The bank sync
  page shows the pretend bank's panel in place of the three providers.
- **Reconciled lines only under a status filter or a reconcile** (#474, #480, #1001). The register
  board draws one "reconciled up to here" line in the unfiltered ledger, where
  each row's status already says what the line would. The app draws lines only
  while the status filter hides reconciled rows ("Not reconciled", "Cleared",
  "No status", or "no flags") or a reconcile does; a date or text filter leaves the reconciled rows
  it keeps on screen, so it draws none. Each run of hidden reconciled rows
  between two visible rows becomes one line, where the run sits in the ledger,
  with its date (or date range) and how many rows it stands for. The last line
  reads "everything reconciled up to here" when every older transaction of the
  account is reconciled. Lines only appear while the register runs newest first.
- **The entry sheet's foot stays in view** (#474). A split of several lines can
  make the sheet taller than the screen. The foot is sticky at the bottom of the
  sheet, on the sheet's own background, and the sheet shows a thin scrollbar in
  place of a hidden one.
- **The reports** (#488–#493). No board draws them, so they follow the tile's
  rules rather than a mock of their own:
  - **One frame for every tab.** A period bar (Month, Quarter, Half-year, Year,
    All time, then ‹ period ›), a Filters button that opens the register's
    filters (beside the page on a desktop, from the bottom on a phone), and a
    **⋯** for saved views and the two downloads. Filters that are on show as
    chips under the bar. Everything is in the URL. The tabs are Spending, Cash
    flow, Balances and Vehicle. Transfers between one's own accounts are left
    out unless the filters include them.
  - **The answer first.** Each tab opens with its figures — a label, the figure
    in IBM Plex Mono (40px for the main one, 28px beside it; 32 and 22 on a
    phone), a line of context — before any control.
  - **No pies, and never colour alone.** Spending is a ranked list: a dot, the
    name, the amount, a bar against the largest, a tick where the period before
    stood, and the share and change in words. After seven rows the rest become
    "Other (n)". Every chart has its figures beside it, in a list or a table.
  - **Colours.** Categories take the tile's four (#C2762B #4B63C7 #2F7D63
    #8A5BA8; dark #D8955A #7C8FDD #55A98A #B08CCC) and three drawn to match
    (#B0476B #3E8CA3 #7C7A2A), with #8B93A1 for "Other". Money in and out keep
    the amounts' pair, attention its amber, and blue is only for what can be
    clicked. The dashboard's spending widget uses the same set
    (`web/src/chartPalette.ts`).
  - **Honest charts.** Axis labels are never turned; balances are drawn in
    steps; nothing after today is drawn as zero, and a period still running
    says "so far". A chart whose axis cannot start at zero uses points, not
    bars.
- **Bank sync in Settings, Review from the register** (#504, #505). The
  settings board already names the section "Bank sync & AI"; the app now puts
  the whole bank sync there instead of on a page of its own, and the sidebar
  loses its Banking group. Neither board draws what replaces the links: the
  register of an account linked to a bank gets a row above its balances — when
  it last synced, a Sync button, and an amber "N to review" when that account
  has rows waiting — and Review opens filtered to that account.
- **Settings › About, and a footer that can be turned off** (#513). The
  settings board has seven sections; the app adds an eighth, About, last and for
  everyone: the version, the licence in a sentence, and the source, API docs,
  donation and HomeBank links. It exists so that the switch the app adds to
  Appearance, "Show the footer", hides nothing the AGPL needs in reach. On a
  touch screen the footer at the end of the page is one 44px line, the version
  and licence with a "Links" toggle that opens the links one per row. A mouse
  keeps the fixed bar where its one line fits (a 1280px window, 1120px with
  the sidebar as a rail) and gets the end-of-page footer below that (#912).
- **Bank sync, Bank mails and AI are three sections** (#655). The settings
  board has one section, "Bank sync & AI". Reading the bank's mails (#654)
  added a third thing to it, and the three are set up separately, so the app
  splits it, at the board's place in the rail: Bank sync, Bank mails, AI. Each
  section shows its cards under its own header, with no group of the same
  name. The demo shows Bank sync only.
- **Accounts on a phone** (#514). No board draws the accounts page at phone
  width. There each account is one line: the name over its bank and share on
  the left, the amount on the right, never wrapped, and a ⋯ menu (Edit,
  Valuations for assets and investments, Delete) in place of the three icons.
  A tap on the row opens the account. The name gives way first.
- **Bills became the Schedules page's calendar** (#546). The secondary pages
  board draws Bills as a list, one row per bill with its next date. That list
  showed each schedule's next unregistered occurrence, so a reader who registers
  months ahead saw the bills after those months. The app merges Bills into
  Schedules, one menu entry, with two views:
  - **Calendar**: the month Monday first, each occurrence on its day with its
    state (not registered, registered, cleared, reconciled, overdue) as the
    status picker's icons, never colour alone. The figures open the page as on
    the reports (still to pay 40px, overdue and coming in 28px). A 320px
    "Needs you" column beside it registers or skips; under 1000px of content it
    drops below the calendar, under 760px the calendar takes the phone's form,
    and on a phone the month is a small grid with an icon under each day,
    followed by the month's list.
  - **All schedules**: the schedules themselves, one row each in the register's
    band and row sizes.

  An occurrence still to register opens in a sheet built like the entry sheet
  (396px on the right, from the bottom on a phone); a registered one opens the
  register on its row, which the cursor lands on and marks with the arrival
  tint until it moves. The schedule form moved from a dialog into the same
  sheet, which the other secondary pages will share.
- **Categories carry their figures** (#552). The secondary pages board draws
  the categories as a plain list. The app, to an approved mockup, gives each
  its transactions, its amount and its share of the section over the last 12
  months, in two sections, Spending and Income, full width:
  - **Rows**: the register's card, band and 46px rows; a group folds its
    subcategories away, and "+ Subcategory" shows on its row under the pointer.
    Under 960px of content the share column goes.
  - **Index**: each section under a heading with its total, the groups in
    columns (`columns: 3 300px`), each with a 4px bar and its subcategories.

  Rows / Index is a desktop choice, kept in the preferences; a phone has a card
  per section, a band per group and a row per subcategory. A category opens in
  the 396px sheet, where a subcategory can move to another group. The mockup's
  "Show them in the register" became "See it in the reports": the register is
  per account, and the reports filter by a category across all of them.
- **Payees carry their figures** (#554), to an approved mockup, in the
  Categories page's family: one row per payee in the register's card, with its
  default category, transactions, last use and amount over 12 months, sorted by
  amount and by any column's heading. A payee with no default shows the
  category it usually gets when that holds at least half of its categorised
  transactions, and "Use it" under the pointer makes it the default. The sheet
  adds the default payment, which the old dialog neither showed nor kept.
  Under 900px of content the last-use column goes.
- **Tags carry their figures** (#556), to an approved mockup, in the Payees
  page's family: one row per tag, with the two categories its transactions were
  mostly in, transactions, last use and net amount over 12 months, sorted the
  same way. The board has no Add for tags; the app has one, which makes a tag
  before any transaction carries it (`POST /tags`). Renaming happens in the
  sheet, not in a field on the row. Under 900px of content the last-use column
  goes.
- **Currencies carry their sources** (#558), to an approved mockup; the board
  has no currencies page. One row per currency, the base first: its rate read
  as "1 $ = 0,8807 €", where it came from (ECB and date, or "Typed by you" in
  yellow) and the accounts kept in it. The sheet edits the rate and the format,
  which the API always allowed and the old page never showed. Symbols are set
  apart with Unicode isolates, so a right-to-left one keeps the line in order.
  Under 900px of content the source column goes.
- **Templates come in two groups** (#560), to an approved mockup; the board has
  no templates page. The ones kept for quick entry show how often each was used
  over 12 months — a transaction saved from a template now records it — and
  open in the sheet with every field, tags and info included (the old dialog
  dropped both on save). The ones a schedule posts show its cadence and open
  that schedule in Schedules (`?schedule=ID`); they are not deleted here, and the
  server refuses to (`409 scheduled`), since deleting one used to delete its
  schedule with it. Under 900px of content the account column goes.
- **Accounts carry three balances** (#564), to an approved mockup; the board has
  no accounts page. One card in the register's style: Reconciled · Today ·
  Future, a band per type with its subtotals and the total at the foot, in the
  base currency. The list now returns `reconciledBalance` and `lastReconciled`.
  A click opens the register, not the edit form; editing is under ⋯, in the
  sheet, which shows and sends the exclusions and notes the old dialog wiped.
  The group and the website are not edited on this page and are sent back as
  they are. Under 900px of content the reconciled column goes.
- **Rules read as sentences** (#566), to an approved mockup and the board's
  drawing of them: "When the payee contains `Supermarket`" over "● file it under
  Food › Groceries", the dot red for spending and green for income, with the
  count on the right ("72×"). The board's rows are 60px, and so are these, in
  the register's card with the account, when the rule runs, ▶ (apply this rule)
  and ⋯. The count is how many transactions the rule decides, the first to match
  each; at 0× it is amber, and when a rule above takes every match the line says
  so. The board does not draw ▶, the order controls (the grip, Move up / down,
  a right click) or tags: the user asked for them. Under 900px of content the
  "Used on" column goes.
- **Budget answers first** (#568), to an approved mockup; the board has no
  budget page. One view in place of the Budget and Report tabs: Month | Year
  with ‹ period ›, then Spent and Left (28 and 22px mono) over one 8px bar, then
  the register's card: Category · Planned · Spent · Left · a 6px bar · ⋯, rows
  46px, bands 36px for In the budget, Not in the budget and Expected income. A
  bar is amber past its plan, lighter for what is entered but dated after
  today, and ticked where today falls in the period (not on its last day).
  Spending with no budget is listed, never amber. The sheet (396px) holds the
  plan, the same or month by month, every year or this one only, and the last
  twelve months as bars against a dashed plan line. The period is not in the
  URL.
- **Goals say whether you get there** (#572), to an approved mockup; the board
  has no goals page. Saved (28px mono), To put aside each month and Free to
  spend (22px), then the register's card: Goal · Saved · Target · an 8px bar ·
  Getting there · Put in · ⋯, rows 64px, bands 36px for Reached and the
  History, which is folded. Getting there is the month's share to make the
  date, amber when the last three months' pace is short of it, with when the
  pace gets there. A reached goal shows Close in place of Put in and still
  counts as set aside; closed ones (reached, or given up) are grey in the
  history and do not. The goal and the money in and out open in the 396px
  sheet. The user asked for the set-aside line on the Accounts page and the
  register, the overview's reminder and the dashboard widget.
- **Vehicles say what they cost to run** (#574), to an approved mockup; the
  board has no vehicles page. The register's card: Vehicle (name, the plate as
  an 11.5px mono tag, the notes under it) · Fuel (and the fills) · Distance ·
  Per km · Per 100 km · Last fill (when, days ago, the odometer) · Report · ⋯,
  rows 64px, over the last twelve months. A vehicle with nothing linked says
  how to link it across the figures. Report gives way first under 1140px of
  content (⋯ and a right click keep it), the last fill under 920px. The 396px
  sheet holds name, plate and notes, the same four figures and the five newest
  fills. Empty is the three steps, the memo's `d=` and `v=` among them.
- **Single sign-on is set in a modal** (#796), to an approved mockup; the
  settings board has no such group. Settings › Security gets an admin-only
  Single sign-on group with a row like two-factor's (status, provider,
  Configure or Edit). The fields open in a modal, although `theme.ts` keeps
  modals for decisions and sends forms to the 396px sheet: the user picked this
  variant. The modal is 620px wide (Mantine `lg`) and scrolls on a phone.
- **Passkeys** (#798), to an approved mockup; neither the login board nor the
  settings board has them. The login form is unchanged, with *Sign in with a
  passkey* (default button, key icon) under "or", above the provider's button.
  In Settings › Security a Passkeys card joins Sign-in, like two-factor's
  (fingerprint icon, since the password card has the key), and *Manage* opens
  the list in a modal (Mantine `md`). The Users page gains a Passkeys column
  and a *Remove passkeys* action.
- **Linked phones** (#980), to an approved mockup. `/link-phone`, which the
  Android app opens in the phone's browser, is the sign-in screen's frame
  (`AuthCard`) without its footer: the account, the phone's name, what a linked
  phone can do, then *Link* and *Cancel* at the end of the screen, 48px each. In
  Settings › Account a row between the passkeys and the API tokens opens the list
  in a modal, 60px a phone with 44px buttons to rename and unlink; until the app
  is published, only someone with a linked phone has the row. The mockup
  draws no list without phones and no answer after *Link*: a line says how to
  link one, and a button opens the app when the browser did not.
- **Settings after Windows 11** (#800), to an approved mockup (settings-fluent,
  direction A); it replaces the settings board's rail and long sections. The
  whole screen sits on a grey canvas (`--cb-shell-bg`) and a card is the
  ledger's surface (`--cb-ledger-surface`, `--cb-ledger-border`), so both follow
  the scheme with no new colour. The 300px nav holds the way back, the user
  block (56px avatar initial, name, role and wallet), *Find a setting* and the
  eight sections at 38px with an 18px icon; the current one is the card colour
  with a 3px primary bar on its left. A page has a 28px/600 title, a breadcrumb
  on a sub-page ("Notifications › Telegram"), 14px/600 group headings, and every
  setting is a row card: 68px minimum, 12×18 padding, 6px radius, a 20px icon,
  a 14px title over a 12px dimmed description, the control on the right; a
  chevron for a page of its own, a down arrow for an expander whose panel joins
  the card below; 4px between cards. *Related settings* close each page. Home
  has 280px status tiles. At 390 the nav is the search and the current section,
  which opens the rest, and a row's control wraps under its words. Every control
  saves when it changes. The section headers keep the bell and the tour button,
  which the mockup does not draw. The forms too big for a row (the import
  wizard, the navigation editor, bank connections, bank mails, the channel
  setups, the people table) are hosted as they were, under a row or on a page
  of their own. `e2e/design-size-audit.mjs` and `settings.json` still describe
  the old settings board.
- **Hover tips in the register** (#878), to an approved mockup; the register
  board draws none. Resting the pointer on a text the register cuts off (payee,
  the line under it, memo, category) shows it whole in a card under the row,
  lined up with the cell (above the row only when there is no room, #880), with
  the column's name and an arrow, at most 380px wide. Settings ›
  Personalization gets a Register group that can switch it to a 340px card of
  the whole row under it (memo, date, category or a split's lines, payment,
  tags, info, attachments, a status other than none, from a mail) or turn it off, set the wait
  (0.25, 0.5 or 0.9 s) and show it on the row the keyboard cursor stops on (↑ ↓
  as keys, like the register's N). The
  card is the ledger's surface and border with Mantine's `md` shadow and an 8px
  radius. Type: the column's name 11px/600 dimmed over the text at 13.5px; on the
  card the payee 14.5px/600 and the amount 16px mono, the memo 13.5px, the fields
  12.5px in a 92px label column, tags 11.5px. It fades in over 120ms, or appears at
  once under reduced motion. Escape closes it from anywhere. No tip on a touch screen or in
  privacy mode.
- **Charts move, and compare when asked** (#815), Vivace of the approved
  mockup (https://claude.ai/artifact/18VGAs77g31x89r5f6p8rB). No board animates
  a chart. Every chart, Base's included, is drawn by ECharts with these numbers:
  - Entry: bars rise over 700ms and lines draw from the left over 900ms, both
    `cubicOut`; a bar chart's months follow one another 45ms apart (spending
    half a step after income), and the account sparklines 80ms apart. A
    chart's points (the forecast's lowest and last day, a sparkline's end)
    appear once its line is drawn.
  - A change of period or account moves the series over 500ms, `cubicInOut`.
  - Colours come from the chart palette (`chartPalette.ts`), light and dark:
    income `in`, spending `out`, balances and forecasts `accent`, the lowest
    day `attention`, a sparkline `muted` with its end point `ink` (both
    `out` when the account is below zero). Base's bars are at most 14px wide
    with a 2px top radius; lines are 2px, sparklines 1.5px, points 7px (5px on
    a sparkline).
  - Under a line drawn with an area (balances, the forecast, sparklines), a
    fill of the line's colour from 30% at the top to 2% at the base. Balances
    stay in steps (`step: 'end'`), sparklines included; the fill follows the
    step. No line is smoothed: other lines join their points
    straight.
  - The pointer shades the hovered month's column in the accent at 8%. The
    tooltip is the surface with a 1px border, 6px radius and a soft shadow,
    12px text with the figures in the mono face; it names the month or day,
    then each figure with the change on the month or day before: "-37.1% on
    Aug", "same as Aug", "+€2,450.00 on Sep 30" (Italian "-37,1% su ago",
    "come ago"; keys `charts.change` and `charts.same`). Bars compare by
    percentage, lines by the signed difference. The running month says "so
    far" and compares with nothing. It moves over 300ms and stays inside the
    chart.
  - Reduced motion: `animation: false` and a tooltip with no transition, so
    every chart appears whole, on entry and on every change. The column shade
    still shows on hover.
- **One frame for the list pages** (#817), C1 of the approved mockup
  (https://claude.ai/artifact/NqDBQVzU8ULziSB4QEPLu7). Payees, Tags,
  Categories, Templates and Rules share it; each keeps the columns its own entry
  above lists. From the top:
  - The bar over the content (#811): the title, then the eye, **?**, the
    page's own actions and its main action. All five get a tour (#821).
  - The hint, one dimmed line. The second lines of Templates (where a template
    is picked) and Rules (the order rules are tried in) move into the tour.
  - One toolbar row, wrapping when narrow: the 280px search field the pages
    have today (Templates and Rules gain one), the page's filters (Categories'
    All / Spending / Income switch, then the chips with their counts, such as
    "No default category" and "Unused in 12 months", each shown only above 0),
    and on the right "Figures cover the last 12 months" where the page has
    12-month figures (Payees, Tags, Categories and Templates; once, above both
    Templates bands), then Categories' Rows / Index switch.
  - The register's card, band and 46px rows (Rules keep their 60px), numbers
    right-aligned in the mono face. The last column is ⋯ with the row's
    actions. A template that a schedule posts has › to Schedules there instead,
    since nothing about it is deleted here. Rules keep the grip as their first
    column and ▶ just before ⋯. Templates' two groups become two bands in one
    card, as Categories' sections are; each band keeps its own column heads,
    so the last one reads Used in one and Schedule in the other.

  A row still opens the 396px sheet.
- **The entry sheet puts the payee first** (#817), F1 of the same mockup. It
  replaces the default order of the #469 entry above; the Settings part of that
  entry stays, and a reader who has already arranged the fields keeps their
  arrangement. From the top: Payee, which takes the focus the amount has
  today; Amount, as today (58px high, 26px type, the sign button inside on the
  left); Category · Date; Account · Status; then More details: Memo, Payment ·
  Info, Vehicle (when the wallet has one) · Tags, Split. Closed, More details
  lists in order the fields that are under it for this reader ("memo, payment,
  info, vehicle, tags, split" by default).
  - Status is a select of its five names with their icons (None, Cleared,
    Reconciled, Remind, Void) in place of the row of icons.
  - Picking a payee fills an empty category with the payee's default category,
    marked "from the payee" beside the label. Under the amount it shows the
    payee's latest transaction, in the wallet's money and date formats: "Last
    time €65.00 on 9 Dec · Use €65.00". Use puts that figure in the amount,
    keeping the entry's sign. The line is hidden when the payee has no
    transaction or the latest is in another currency. Nothing fills the amount
    without Use.

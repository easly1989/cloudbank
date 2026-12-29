<p align="center">
  <img src="docs/img/logo.svg" alt="CloudBank logo" width="96" height="96" />
</p>

<h1 align="center">CloudBank</h1>

<p align="center">
  <strong>Your money, self-hosted.</strong><br />
  A free, web-based personal finance manager — a from-scratch web port of <a href="https://www.gethomebank.org/">HomeBank</a>.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.it.md">Italiano</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

<p align="center">
  <a href="https://p01--cloudbank--7dcjw6mlmtky.code.run/"><img src="https://img.shields.io/badge/Try_the_live_demo-2457D6?style=for-the-badge" alt="Try the live demo" height="34" /></a>
</p>

<p align="center">
  <sub>Made-up data in a throwaway account, deleted when you stop using it. <a href="docs/demo.md">What the demo is</a>.</sub>
</p>

<p align="center">
  <a href="https://github.com/easly1989/cloudbank/actions/workflows/ci.yml"><img src="https://github.com/easly1989/cloudbank/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://github.com/easly1989/cloudbank/issues"><img src="https://img.shields.io/github/issues/easly1989/cloudbank" alt="Open issues" /></a>
  <a href="https://github.com/easly1989/cloudbank/pkgs/container/cloudbank"><img src="https://img.shields.io/badge/ghcr.io-cloudbank-2496ED?logo=docker&logoColor=white" alt="Container image" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL%20v3-blue.svg" alt="License: AGPL v3" /></a>
</p>

<p align="center">
  <a href="https://buymeacoffee.com/easly1989"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy me a coffee" /></a>
  <a href="https://paypal.me/carloruggiero"><img src="https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white" alt="Donate via PayPal" /></a>
  <a href="https://buy.stripe.com/8x26oAeqA7h6dPk80hfbq00"><img src="https://img.shields.io/badge/Donate-Stripe-635BFF?logo=stripe&logoColor=white" alt="Donate via Stripe" /></a>
  <a href="https://liberapay.com/amon2126/donate"><img src="https://img.shields.io/badge/Donate-Liberapay-F6C915?logo=liberapay&logoColor=black" alt="Donate via Liberapay" /></a>
  <a href="https://github.com/sponsors/easly1989"><img src="https://img.shields.io/badge/Sponsor-GitHub-EA4AAA?logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub" /></a>
</p>

---

**CloudBank** is a free, self-hosted, web-based personal finance manager — a from-scratch web port of the excellent [HomeBank](https://www.gethomebank.org/) desktop application. It aims for feature parity with HomeBank while being built for the browser and the cloud: a single Docker container you run yourself, with your data living in a SQLite database on a volume you control.

> Status: **production-ready.** 1.0 reached HomeBank parity; the **2.x** line added
> deep personalization and interop, and the **3.x** line the post-parity
> capabilities — automatic bank sync, 2FA, an installable PWA, and opt-in AI.
> **3.2** redesigned the whole interface, and **3.5** made it fit a phone. See the
> [CHANGELOG](CHANGELOG.md).

**Try it first:** the [live demo](https://p01--cloudbank--7dcjw6mlmtky.code.run/)
is one click, no sign-up, with a year of made-up data. It is deleted after two
hours without use, so nothing you put in it stays — [what the demo is](docs/demo.md).

## Why

HomeBank is a fantastic GTK desktop app, but it is desktop-only. CloudBank brings the same workflow — accounts, a powerful transaction register, scheduled transactions, budgets, rich reports, and multi-format import (including native HomeBank `.xhb` import **and export**) — to a web UI you can reach from any device, while keeping the data on your own server.

CloudBank is an **independent, clean-room reimplementation**. It does not copy or link any HomeBank source code; the original is referenced only for its documented behavior and file formats, and CloudBank tracks parity with current and future HomeBank releases. CloudBank is released under the **AGPL-3.0** (HomeBank itself is GPL-2+).

## Screenshots

|                Dashboard                 |            Register — bulk actions on a selection            |
| :--------------------------------------: | :---------------------------------------------------------: |
| ![Dashboard](docs/img/dashboard.png)     | ![Bulk actions in the register](docs/img/register-bulk.png) |

|       Schedules — the month's bills on a calendar        |        Bank-sync review — resolve possible duplicates        |
| :------------------------------------------------------: | :---------------------------------------------------------: |
| ![Schedules calendar](docs/img/schedules.png)            | ![Bank-sync review](docs/img/review.png)                    |

|      Budget — planned against spent, the answer first      |      Categories — every list edited in a panel beside it      |
| :--------------------------------------------------------: | :----------------------------------------------------------: |
| ![Budget](docs/img/budget.png)                              | ![Categories](docs/img/categories.png)                        |

|                 Interactive reports                 |            Appearance — theme, accent, sidebar            |
| :-------------------------------------------------: | :------------------------------------------------: |
| ![Reports](docs/img/reports.png)                    | ![Settings](docs/img/settings.png)                 |

|            Customizable, free-form dashboard             |    Import & export — HomeBank `.xhb`, backup & restore    |
| :------------------------------------------------------: | :------------------------------------------------: |
| ![Customize the dashboard](docs/img/dashboard-customize.png) | ![Export](docs/img/export.png)                 |

<sub>The screenshots use the demo's made-up data. `e2e/screenshots.mjs` retakes them all.</sub>

## Features

- **Accounts** of every HomeBank type (bank, cash, checking, savings, credit card, liability, asset, investment) with per-account currency, a **default payment mode**, an **IBAN and BIC** on bank accounts (checked, and copied with one click), and the full set of flags, showing both today's balance and a projected future balance.
- **Transactions** with 12 payment types, the cleared/reconciled status lifecycle, category splits, free tags, internal transfers (including cross-currency), a right-click context menu, and multi-selection **bulk actions** — set category / payee / payment mode / status / **tags** (add or replace) or **delete** across many rows at once, with **shift-click** range selection — **merging two rows** into one, field by field, keeping the bank's reference (the last merge can be undone), plus duplicate detection.
- **Register** view with running balance, rich filtering (including a show/hide **future transactions** toggle), columns you can show, hide, resize and **reorder** (one text column takes the free width, and the amount and balance stay pinned at the right edge when the row is wider than the screen), a **selection total** (net + income/expense split of the currently selected rows), a reconciliation workflow that marks where the reconciled rows sit when a status filter hides them, double-click-to-edit, and **full-text search** across memo, payee, category and info.
- **Entering a transaction** happens in a sheet beside the ledger, so the rows and the running balance stay in view. You choose which fields it shows and which wait under **More details**, and **Save and keep** carries the fields over to the next entry.
- **Scheduled transactions** with automatic posting (optionally **pre-registering up to 3 months ahead**, HomeBank style), a **per-week/month/year income & expense summary**, the recurring **amount** shown in the schedules grid, **templates** (a dedicated management area, and offered when entering a transaction), and **assignment rules** for auto-categorization. Every schedule but a transfer names its **payee**, and **Found in your transactions** offers the payments that come round with no schedule yet (same payee, similar amount, weekly to yearly), each with what it costs in a year.
- **Budgets** and **reports** that answer first: where the money went, what came in and went out, what your accounts hold and will hold with what is scheduled, and what a car costs — for any month, quarter or year, with saved views and CSV/PNG downloads.
- **Savings goals** — what you have set aside, what to put aside each month to meet every date, and what is free to spend once it is set aside; put money in or take it out, and close a goal, reached or given up on, into a history you can reopen (included in wallet backup/restore).
- **Vehicles** — what each car, motorbike or van costs to run over the last year: fuel, kilometres, cost per kilometre and consumption, from the fuel payments linked to it (HomeBank's `d=` / `v=` memo readings), with a fill-by-fill report.
- **The wallet's lists** — categories, payees, tags, rules, templates and currencies each get a page of their own: what every entry did over the last 12 months (amounts, counts, the category a payee usually gets, how many transactions a rule matches today) and a panel beside the list to edit it, with merge and delete where they make sense.
- **A calendar of what comes round** — the month's bills and income on the day each falls, marked **not registered**, **registered**, **cleared**, **reconciled** or **overdue** (occurrences registered months ahead land in their own month), with what is still to pay, a **Needs you** column to register or skip in one click, and a sheet to change a bill's amount before registering it. A registered one opens the register on its row, to reconcile it. **Add to calendar** puts the due dates in your phone's calendar app at a private, revocable address — names and amounts, never a balance.
- **Import**: HomeBank `.xhb`, QIF, OFX/QFX, CSV, **ISO 20022 CAMT.053** — with an import assistant ([how to import](docs/import.md)). **Export**: HomeBank `.xhb`, QIF, CSV.
- **Automatic bank sync** — pull new transactions straight from your bank, run through your assignment rules and **reconciled against what you already have**: a bank row that matches an existing manual or scheduled transaction (amount + nearby date) is **merged** into it instead of duplicated, imported with a status that tells booked from pending (Enable Banking: booked → reconciled, or cleared if you want to reconcile it yourself) and a sensible default payment mode. Three providers, all **bring-your-own-credentials** so CloudBank never sees your bank login: **[SimpleFIN](https://www.simplefin.org/)** (worldwide; a ~$15/year SimpleFIN Bridge subscription) and **[Enable Banking](https://enablebanking.com/)** (EU/EEA + UK via PSD2 — a free sandbox to test, your own production application for real accounts). Plus **[Pluggy](https://pluggy.ai/)** (Latin America — free for personal use via [Meu Pluggy](https://meu.pluggy.ai), where you link the banks and CloudBank just reads them). **Pluggy is experimental and needs real-world testing** — it follows the published API but has not been run against a live Latin American bank by the maintainers, so if you use it, please [open an issue](https://github.com/easly1989/cloudbank/issues/new) with anything that looks wrong, however small. A **personal (restricted)** Enable Banking production app can only sync accounts you **link** to it in its panel — the [bank-sync guide](docs/bank-sync.md) walks through it.
- **Bank mails** — CloudBank reads your bank's payment notifications from the folders of a mailbox you choose, up to five: Outlook.com, Hotmail or Live by signing in to Microsoft, any other over IMAP with an app password. A **pattern** you make by highlighting a real mail turns each one into a cleared transaction, or the **AI** reads it, with card numbers and IBANs hidden first. Bank sync merges its own row into it rather than duplicating it, and Review asks about the ones the bank never booked. Read-only, listening as mails arrive, and only from senders the mail server authenticated ([the guide](docs/bank-mails.md)).
- **Review** — lists imported transactions still **needing a category** (set it inline) and finds **possible duplicates** that slipped through, with per-pair **merge**, edit, delete, or **"not a duplicate"** (remembered, so it isn't shown again). An account with something to review says so in its register ("3 to review"), and the button opens Review on that account; a linked account also shows when it last synced, with a **Sync** button. The connections themselves are set up in **Settings → Connections → Bank sync**.
- **Multi-currency** with manual and online (ECB / frankfurter.app) exchange rates.
- **Totals that say what they add up** — the balance beside the wallet and at the head of the dashboard names how many accounts it sums ("4 of 6 accounts" when some are closed or kept out of the totals) and opens them one by one.
- **Privacy mode** — one eye beside the **?** of every page (or **Shift+H**) blurs amounts, balances, totals, memos and payees across the app, charts included, and leaves dates, categories and account names readable: for showing CloudBank to someone without showing what you earn. It stays on, on that device, until you turn it off.
- Multi-user (managed by the admin from **Settings → Administration → People**; each user changes their own password), responsive UI (on a phone, a bar at the bottom holds the menu, search, the page's main action, its filters and the rest), English and Italian, plus German, French, Spanish and Brazilian Portuguese in beta.

### Make it yours

- **A dashboard that opens with what needs doing** — overdue bills, possible duplicates and other things waiting on you sit above the widgets, and one period control (month to all time) sets the span for the whole page.
- **Fully customizable, free-form dashboard** — place and resize widgets anywhere on a grid, and add **multiple instances of any widget** from a palette, each with its own settings. A varied widget library covers the standard cases (base-currency totals, quick-add, income/expense, accounts, spending donut, budget gauge, upcoming) plus building blocks for a custom layout (single **account balance**, **recent transactions**, a **key-figure** big-number, and free-text **notes**). Pick an account and **Add** opens the entry sheet; the Upcoming panel splits into **Recurring / Future / Reminders** with post / skip / edit. In edit mode, **Tidy** re-packs the widgets with no gaps and **Reset** restores the default layout. Existing dashboards migrate automatically, and the grid stacks to one column on phones.
- **Themes** — light / dark / auto plus an **accent-colour picker**; your choice persists per user across devices.
- **Collapsible sidebar** and a **reorderable navigation** — rename or add groups, hide pages, and optionally show up to three **account balances** below it.
- **Smart amount entry** (HomeBank style) — type `12.40` or `12,40` and both are read as decimals (toggleable per user).
- **Dates** rendered everywhere in your configured format.
- **Page tours** — each main page offers a short tour the first time you open it, and the **?** in its header replays it. Settings → Account can turn the offers off or reset them.

### Secure & on every device

- **Two-factor authentication (TOTP)** — optional per-user 2FA with authenticator apps (QR enrolment + one-time recovery codes) and a two-step login.
- **Passkeys** — sign in with a device's fingerprint, face or PIN instead of the password and the code: up to ten per user, kept in Settings › Account, and offered by the browser right in the username field.
- **Personal API tokens** — scoped, revocable bearer tokens for programmatic access, and a wallet summary that **Home Assistant** reads as sensors: bills due, this month's budget, what waits on Review, balances only if you ask ([the guide](docs/home-assistant.md)).
- **Installable PWA** — a web-app manifest, icons and an offline app shell, so CloudBank installs to your phone's home screen or your desktop. A long press on the icon offers **New expense** and **New income**, and on Android a bank's notification shared with CloudBank opens the entry sheet with its text ([how](docs/pages.md#adding-from-your-phone)).
- **Notifications where you will see them** — a bell on every page, plus push, email, **Matrix**, **Telegram**, **Discord**, **Slack**, **ntfy**, **Gotify** or a signed **webhook** (Home Assistant included). Choose which events reach which channel — bills, security, problems such as a failing bank sync, money (large expenses, low balances, budgets, goals), weekly and monthly summaries — and when: at once, in a daily digest, or after your quiet hours ([the guide](docs/notifications.md)).
- **Encrypted secrets at rest** — set `CB_SECRET_KEY` to encrypt bank credentials, AI keys, mailbox sign-ins and other secrets in the database (see [Configuration](#configuration)).
- **Scheduled backups** — the full database (administrators) and each wallet (its owner), daily or weekly, kept on the server to download or delete ([how](docs/backup.md#scheduled-backups)).
- **Told when to update** — an open page offers a new build of the app instead of swapping it in under you, and admins are told when a newer CloudBank is published, with the steps to update ([turn it off](docs/backup.md#upgrading) if you prefer).

### Optional AI (bring-your-own-key)

- **Off until you set it up, with your own key** — any OpenAI-compatible service, or a model on your own network (Ollama, LM Studio). Each job has its own switch and says what it sends; you pick the wallets, cap the requests a month, and can read the last 90 days of what was sent, word for word. The key stays on the server and is never returned to the browser ([the guide](docs/ai.md)).
- **Reports** — a report on each month (and, if you like, each week and year), written on numbers CloudBank works out, in a box you can tell apart, with **Why?** to see them.
- **Proposals** — budgets from what you really spend, subscriptions that cost more or look doubled, categories grown lately, goals falling behind. Each opens the usual sheet filled in; nothing is saved until you save it.
- **Unusual transactions** — a payee charged far more than usual, a large first payment to a new payee, the same charge twice: on Review, on the overview and in the bell.
- **Category suggestions and natural-language entry** — type "coffee 3.50 yesterday", or share a bank's notification from your phone, and get a pre-filled transaction to review.
- **Housekeeping** — rules for the payees you always file alike, Review's uncategorised rows filled in at once, raw bank payee names (`AMZN MKTP IT*2K3`) cleaned up, and the columns of a CSV it has never seen mapped, then remembered for the next file.
- **Ask your data** — a question in your own words, answered from CloudBank's own read-only queries, with the numbers used beside the answer.
- **Receipts** — a receipt's photo, shrunk in your browser and sent only when you say so, fills in the entry sheet; it is kept only if you attach it.

## Quick start

<!-- quick-start: the translated READMEs copy these code blocks verbatim; .github/scripts/readme_sync.py checks them -->
<!-- quick-start -->

You need [Docker](https://docs.docker.com/get-docker/) with the Compose plugin.
Create a `docker-compose.yml` (or copy [the one in this repo](docker-compose.yml)):

```yaml
services:
  cloudbank:
    image: ghcr.io/easly1989/cloudbank:main # latest stable release (see tags below)
    container_name: cloudbank
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      # Set to "false" only for a plain-HTTP LAN install without TLS in front.
      CB_SECURE_COOKIES: "false"
    volumes:
      - cloudbank-data:/data

volumes:
  cloudbank-data:
```

Then start it and open the app:

```bash
docker compose up -d
# open http://localhost:8080 and complete the first-run admin setup
```

That is the whole install — one container, no external database. Your data lives
in the `cloudbank-data` volume (a SQLite database under `/data`). Back it up by
copying that volume, or use the in-app **wallet backup** (Settings → Wallet → Backup &
integrity) and the admin **full-database backup**: [docs/backup.md](docs/backup.md)
says what each one holds and how to restore it.

Then follow [Getting started](docs/getting-started.md): the administrator, a
wallet, your accounts and categories, and your first transactions.

Running behind HTTPS (recommended for anything beyond a trusted LAN)? See
[docs/reverse-proxy.md](docs/reverse-proxy.md). Coming from the HomeBank desktop
app? See [docs/migrate-from-homebank.md](docs/migrate-from-homebank.md).

<!-- /quick-start -->

## Install as an app (PWA)

CloudBank is an installable **Progressive Web App** — there is **nothing extra to
build, generate or host**. The web-app manifest, the service worker (offline app
shell) and the icons are produced automatically when the frontend is built and are
baked into the same container image; the running app just serves them.

To install, open your CloudBank URL in a browser and:

- **Chrome / Edge (desktop)** — click the **install icon** in the address bar (or
  menu → _Install CloudBank…_).
- **Android (Chrome)** — menu → **Add to Home screen / Install app**.
- **iOS/iPadOS (Safari)** — **Share** → **Add to Home Screen**.

It then launches in its own window like a native app. After you deploy a new
image, an open app says **A new version of CloudBank is ready** and switches
when you choose **Update**, so nothing you are typing is lost. If a
new version is already waiting when you open the app, the app switches to it by
itself.

> **Requires HTTPS.** Browsers only register a service worker and offer
> installation over a **secure context** — i.e. HTTPS (plain `http://localhost` is
> the only exception, for local testing). Put CloudBank behind TLS
> ([docs/reverse-proxy.md](docs/reverse-proxy.md)) and keep `CB_SECURE_COOKIES`
> at its default; over plain HTTP the browser won't offer "Install" and offline
> support / push notifications won't work.

## Documentation

Every guide, grouped by what you are trying to do: **[docs/README.md](docs/README.md)**.

- **Getting started** — from a fresh install to your first transactions: [docs/getting-started.md](docs/getting-started.md).
- **API**: interactive Swagger UI is served by the app at **`/api/docs`** (the
  OpenAPI spec is at `/api/openapi.yaml`).
- **The live demo** — what it is, what it switches off, when it forgets you: [docs/demo.md](docs/demo.md).
- **Backups, upgrades and restoring** — what each backup holds, a routine that works, upgrading, and getting it all back: [docs/backup.md](docs/backup.md).
- **Reverse proxy / HTTPS**: [docs/reverse-proxy.md](docs/reverse-proxy.md).
- **Single sign-on (OIDC)**, with Authelia step by step, and SSO-only sign-in: [docs/sso.md](docs/sso.md).
- **The same guides on the [wiki](https://github.com/easly1989/cloudbank/wiki)**, copied from `docs/` on every merge; `docs/` is the source.
- **Using CloudBank, page by page** — what each page is for and what it can do: [docs/pages.md](docs/pages.md).
- **Importing transactions** (bank CSV, QIF, OFX, CAMT.053), with the column mapping and what to do when rows come in wrong: [docs/import.md](docs/import.md).
- **Migrating from HomeBank**: [docs/migrate-from-homebank.md](docs/migrate-from-homebank.md).
- **Automatic bank sync** (SimpleFIN, Enable Banking & Pluggy): [docs/bank-sync.md](docs/bank-sync.md).
- **Bank mails** — read the bank's payment notices from Outlook.com or any IMAP mailbox, with patterns or the AI: [docs/bank-mails.md](docs/bank-mails.md).
- **The AI, and what it sees** — setting up your own model, what each job sends and what stays with you: [docs/ai.md](docs/ai.md).
- **Home Assistant sensors** — bills, this month's budget and Review as sensors, with an API token: [docs/home-assistant.md](docs/home-assistant.md).
- **Writing a bank import plugin**: [docs/import-plugins.md](docs/import-plugins.md).
- **Contributing / running from source**: [CONTRIBUTING.md](CONTRIBUTING.md).

### Configuration

| Env var             | Default             | Description                                                 |
| ------------------- | ------------------- | ----------------------------------------------------------- |
| `CB_ADDR`           | `:8080`             | Address the HTTP server listens on.                         |
| `CB_DATA_DIR`       | `/data`             | Directory holding the SQLite database and backups.          |
| `CB_LOG_LEVEL`      | `info`              | `debug`, `info`, `warn`, or `error`.                        |
| `CB_SECURE_COOKIES` | `true`              | Set `false` for plain-HTTP LAN installs (no TLS).           |
| `CB_RATE_URL`       | _(frankfurter.app)_ | Override the online exchange-rate API root (e.g. a mirror). |
| `CB_SMTP_HOST`      | _(none)_            | SMTP server for notifications by email. Without it, or without `CB_SMTP_FROM`, there is no email channel ([notifications](docs/notifications.md#for-the-administrator-the-mail-server)). |
| `CB_SMTP_PORT`      | `587`               | SMTP port. |
| `CB_SMTP_USERNAME`, `CB_SMTP_PASSWORD` | _(none)_ | SMTP sign-in, when the server wants one. |
| `CB_SMTP_FROM`      | _(none)_            | Sender address of notification mails. |
| `CB_SMTP_TLS`       | `starttls`          | `starttls` (required), `tls` (implicit, port 465) or `none` (plain text, password included: only for a server on the same machine). |
| `CB_MATRIX_HOMESERVER`, `CB_MATRIX_TOKEN` | _(none)_ | An optional shared Matrix bot: its homeserver and access token. With both set, people give only the room to be notified in ([notifications](docs/notifications.md#for-the-administrator-a-shared-matrix-bot)). |
| `CB_TELEGRAM_TOKEN` | _(none)_ | An optional shared Telegram bot's token: with it, people connect their chat with a link instead of a bot of their own ([notifications](docs/notifications.md#for-the-administrator-a-shared-telegram-bot)). |
| `CB_TELEGRAM_API`   | `https://api.telegram.org` | Testing only: another Telegram Bot API root. Leave unset. |
| `CB_NOTIFY_HOURLY_LIMIT` | `30` | How many notifications each person gets in an hour on each channel that goes through the installation's mail server or shared bots; the rest wait for the next hour. `0` turns the cap off ([notifications](docs/notifications.md#limits-on-the-installations-own-channels)). |
| `CB_MONEY_INTERVAL` | `5m` | How often CloudBank looks for large expenses, low balances, budgets, goals, transactions waiting for review and due summaries to notify about. `0` turns those notifications off ([notifications](docs/notifications.md#money)). |
| `CB_AI_REPORTS_INTERVAL` | `1h` | How often CloudBank looks for scheduled [AI reports](docs/pages.md#ai-insights) that are due. `0` turns them off. |
| `CB_BACKUP_INTERVAL` | `5m` | How often CloudBank looks for [scheduled backups](docs/backup.md#scheduled-backups) that are due. `0` turns them off. |
| `CB_VAPID_SUBJECT`  | `mailto:cloudbank@localhost` | Contact sent to browser push services with each web-push message. Set it to a `mailto:` or `https:` address of yours. |
| `CB_SECRET_KEY`     | _(none)_            | If set, encrypts secrets at rest (bank credentials, mailbox sign-ins and app passwords, AI keys, 2FA & push keys). Reading bank mails needs it. Use a **strong, high-entropy** value — generate one with `openssl rand -base64 48` rather than a hand-picked passphrase. Keep it **stable** — losing it makes encrypted secrets unrecoverable. |
| `CB_BANK_SYNC_INTERVAL` | `1h`            | How often the background job checks for connections due to sync. Each connection has its own interval (default daily, configurable per connection), so this only bounds how promptly a due one is picked up. Set `0`/`off` to disable background sync (manual "Sync now" still works). |
| `CB_MS_CLIENT_ID` | CloudBank's own | The Microsoft application id used to read bank notification mails from an Outlook.com mailbox. Not a secret; set it only to use your own registration. Reading mail also needs `CB_SECRET_KEY`. |
| `CB_MS_AUTHORITY`, `CB_MS_IMAP` | _(Microsoft's)_ | Testing only: send the Outlook.com sign-in (an `https` URL, or `http` on localhost) and its IMAP connection (`host:port`, TLS unless on localhost) to a pretend Microsoft, as the end-to-end tests do. Leave unset. |
| `CB_MAIL_LOCAL_IMAP` | _(none)_ | Testing only: one IMAP server on this machine (`host:port`, loopback) that mailboxes connected with an app password may use without TLS, as the end-to-end tests do. Every other server must be on the public internet and encrypted. Leave unset. |
| `CB_UPDATE_CHECK`   | `true`              | Once a day the server reads the list of published versions on GitHub and tells admins when a newer CloudBank is out. Nothing is sent. Set `false` to turn it off for the whole installation; admins can also turn it off in **Settings → Administration**. |
| `CB_ENABLEBANKING_BASE_URL` | _(Enable Banking's API)_ | Diagnostics and testing only: points Enable Banking calls at another API root. |
| `CB_BANK_SYNC_DEBUG_PENDING` | _(off)_    | Diagnostics only. When set, each auto-sync makes one extra `transaction_status=PDNG` call per account and logs the provider's exact response, to investigate why an ASPSP returns no pending transactions. Leave off in normal use — the extra call spends the PSD2 daily budget. |
| `CB_OIDC_ISSUER`    | _(none)_            | OIDC/SSO issuer URL (e.g. `https://auth.example.com/realms/main`). Setting issuer + client id + client secret + redirect URL enables a "Sign in with …" button alongside local login. |
| `CB_OIDC_CLIENT_ID` | _(none)_            | OIDC client id registered with the provider.                |
| `CB_OIDC_CLIENT_SECRET` | _(none)_        | OIDC client secret.                                         |
| `CB_OIDC_REDIRECT_URL` | _(none)_         | Absolute callback URL registered with the provider: `https://<your-host>/api/v1/auth/oidc/callback`. |
| `CB_OIDC_SCOPES`    | `openid profile email` | Space-separated scopes requested (must include `openid`). |
| `CB_OIDC_NAME`      | `SSO`               | Label shown on the sign-in button ("Sign in with _\<name\>_"). |
| `CB_OIDC_AUTO_PROVISION` | `false`        | When `true`, first SSO login for an unknown identity creates a local (non-admin) account; otherwise the account must already exist (matched by verified email) or login is refused. |
| `CB_PASSWORD_LOGIN` | `true`              | Set `false` to sign in through OIDC only: no password form, the first SSO sign-in becomes the administrator, and each user keeps one-time recovery codes for when the provider is down. Needs OIDC set, or the server does not start. See [docs/sso.md](docs/sso.md). |
| `CB_OIDC_ADMIN_EMAIL` | _(none)_          | With `CB_PASSWORD_LOGIN=false`: only the SSO identity with this verified email can be that first administrator. Recommended with a provider open to anyone, such as Google. |

The `:demo` build reads a few more, all prefixed `CB_DEMO_` (idle timeout, user and
transaction limits, the per-address rate, proxy hops); they are listed with their
defaults in [`server/internal/config`](server/internal/config/config.go) and do
nothing in an ordinary build.

## Container images and tag convention

Images are published to **GHCR**: `ghcr.io/easly1989/cloudbank`.

> ⚠️ **Read this — the tag scheme is intentional and unconventional:**
>
> | Tag       | Meaning                                                                |
> | --------- | ---------------------------------------------------------------------- |
> | `:main`   | **Latest stable release** — use this for a stable self-hosted install. |
> | `:latest` | **Nightly build** from the `main` branch — bleeding edge, may break.    |
> | `:vX.Y.Z` | A specific released version (e.g. `:v3.1.5`). Also `:vX.Y`.             |
> | `:demo`   | **The public demo** — throwaway accounts, never for real money.         |
>
> In other words, `:latest` is the development nightly, and `:main` is the stable release. This is the opposite of the usual Docker convention, so pin deliberately.

**Availability:** `:latest` is published on every push to `main` (nightly
workflow). **`:main`** and the version tags are published by the **Release**
workflow — either by publishing a GitHub Release, or by running that workflow
manually from the **Actions** tab (it has a `workflow_dispatch` trigger, with an
optional version input). If a pull fails with `unauthorized`, the GHCR package is
private: make it public (package → Settings → Change visibility) or
`docker login ghcr.io` with a token that has `read:packages`.

**`:demo`** is a different program, built with `--build-arg DEMO=1` and published by the **Docker
demo** workflow: with every published release (not prereleases), from the release's tag, and when the
workflow is run by hand. There is no setup and no login: one button makes an account
with a year of made-up data. Accounts are deleted after two hours without use and every night at 03:00
UTC. Admin, restore, attachments, AI, push, API tokens, two-factor, passkeys and OIDC are switched off, and bank
sync talks to a pretend bank. Run it **without a volume**, so a redeploy starts empty; it refuses to
start on a data directory that holds real accounts. It is tuned with `CB_DEMO_*` variables (see
`server/internal/config`); behind a proxy, set `CB_DEMO_PROXY_HOPS` so the per-address limit sees
the visitor and not the proxy. What a visitor sees is described in [docs/demo.md](docs/demo.md).

## License

CloudBank is licensed under the **GNU Affero General Public License v3.0** — see [LICENSE](LICENSE). If you run a modified version as a network service, the AGPL requires you to offer your modified source to its users.

## Support the project

CloudBank is an open-source labour of love. If it's useful to you, consider a
donation — it genuinely helps and is much appreciated. ♥ The easiest way is
[**Buy Me a Coffee**](https://buymeacoffee.com/easly1989). If you prefer another,
the [donation page](https://easly1989.github.io/donate.html) lists them all:
[PayPal](https://paypal.me/carloruggiero),
[Stripe](https://buy.stripe.com/8x26oAeqA7h6dPk80hfbq00),
[Liberapay](https://liberapay.com/amon2126/donate) or
[GitHub Sponsors](https://github.com/sponsors/easly1989).

## Credits

Inspired by and aiming for parity with [HomeBank](https://www.gethomebank.org/) by Maxime Doyen. CloudBank is built and maintained by Carlo Ruggiero ([@easly1989](https://github.com/easly1989)) and is not affiliated with or endorsed by the HomeBank project.

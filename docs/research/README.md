# Research notes

What was looked into before a technical decision, and what the measurements
said. These notes are for maintainers, not readers of the user guides. When the
question comes back, start here instead of from scratch.

| Note | Question | Verdict |
|---|---|---|
| [sqlite-load-test.md](sqlite-load-test.md) | Does SQLite hold up at 100k transactions, and where does the time go? | Keep SQLite; the slow reports were one non-covering index (#541, #542). |
| [speed-baseline.md](speed-baseline.md) | Where does the time go on the main pages, how much memory does the server need, and which fixes do the numbers justify? | Not the engine: the whole-account register (19 MB), no 304s under 30 s polling, four `dashboard` calls per load, and an unbounded server under concurrency. Targets and nine ranked fixes for #808. |
| [turso-libsql.md](turso-libsql.md) | Would turso or libSQL be a better engine than `modernc.org/sqlite`? | Not now: turso lacks explicit window frames and is pre-1.0; libSQL's Go driver needs cgo and has no Windows build. |
| [i18n-terms.md](i18n-terms.md) | Which terms do personal-finance apps and banks use for CloudBank's concepts in es / fr / de / pt-BR? | Terms found for all 22 concepts; the five open ambiguities were settled in #596, and the result is the [translation glossary](../i18n/glossary.md). |
| [imap-mail-ingest.md](imap-mail-ingest.md) | Which mail providers let a self-hosted server read a folder over IMAP with an app password, and which Go library to use? | Gmail, Libero, Virgilio, iCloud, Yahoo and Fastmail take app passwords; Outlook.com needs OAuth (device code); `emersion/go-imap` v2 behind a thin interface. |
| [notifications.md](notifications.md) | Which library, or direct implementation, for per-user notification channels (SMTP, ntfy, Gotify, Telegram, webhooks, Pushover, Home Assistant)? | Direct senders behind a small interface plus `wneessen/go-mail` for SMTP; `nicholas-fedor/shoutrrr` (the live fork; the original is dormant) is the fallback, `nikoksr/notify` lacks ntfy, Gotify and Home Assistant. |
| [native-android.md](native-android.md) | Are native screens in the Android app enough faster than the web pages to build them all? | They open in 0.18 s instead of 0.76 s, save in half the time and need a third of the memory; scrolling is equal. The owner chose to go on (#1093). |

## Writing one

- **One question per note.** Put the question first and the verdict last.
- **Date it.** Tools move, and a finding is only as good as the day it was
  checked.
- **Primary sources only.** Link each claim to where it comes from: the
  project's own docs, source or release notes. If something cannot be
  confirmed, say "unconfirmed".
- **Numbers come with their conditions** (machine, data, versions), and with the
  script that produced them, in a folder next to the note.
- **Keep the scripts' output out of git.** Scripts write to their own `out/`,
  which a `.gitignore` excludes.

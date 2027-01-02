# CloudBank for Android

The app contains the CloudBank server (`server/`, built for Android) as a program and runs it on the
phone, on an address that only the phone can reach. It shows that server's own pages.

- `app/`: the app. `LocalServer.kt` is the only code that starts, watches and stops the server.
  `MainActivity.kt` shows the pages and gives them the cookie `cb_app`, with the secret of the server that
  runs. `PageClient.kt` keeps them on the server's exact address: cookies go to every port of 127.0.0.1, so
  nothing may load from another one. `AppPort.kt` opens the server's port once and keeps it until the app
  dies; each server only borrows it. So no other app can get what an open page sends after a server has died.
  It waits for the next server, which has another secret and closes the connection: the first may have saved it.
  `MainActivity.kt` also has the start and failure screens, which are not pages (`res/layout`, texts in
  `res/values*`). A server that is not ready after two minutes gets the failure screen but goes on: its page
  comes when it is ready after all. "Try again" ends it, which loses nothing that was saved. While a restore
  is being put in place (`restore/apply-*` in the server's folder) that screen waits for ten minutes instead:
  after three starts that fail or are killed, the server takes the old data back. A page that is not there a
  minute after its server, or that fails again and again, gets the failure screen too. `DataCopy.kt` is
  "Save a copy of the data": it reads the files as they are, so it runs only inside
  `LocalServer.withoutServer`, and a restore takes what it makes. `Report.kt` is "Report the problem". Of the
  server's lines it lets through only words on its list: a new message of a failing start needs its place there.
  `Files.kt` saves, opens and chooses files through the phone's own screens. A page asks it through
  `window.cloudbankApp`, which only `web/src/saveFile.ts` uses. It gets the server's files by itself, so that
  a large one never passes through the page. It opens the chosen place only when its own copy is whole: that
  place can be an older backup, and opening empties it. So a save needs space for two copies for a moment.
  That copy is not in the cache, which Android empties when space is short, also while a file is written.
  `Backup.kt` is the automatic backup. The server makes the file (`POST /api/v1/app/backup`), and says when nothing
  has changed since the last one. It runs in a system job that the app asks for when the person leaves it, and
  again when it opens, for a job that did not come. `Shelf.kt` decides which file comes and which goes. It deletes
  only what is on its own list and still has the name and the SHA-256 that it wrote, and only after the new file was
  written, read back and shown. `Places.kt` has the two kinds of folder: Download/CloudBank, and one that the person
  chose. Google's backup of the phone, and the move to a new phone, get `files/google/cloudbank.zip` and nothing
  else (`res/xml/google_copy.xml`, and `google_copy_old.xml` for Android 10 and 11). `copyForGoogle` in `Backup.kt`
  is the one place that decides what is in it. Android checks before each upload that the copy will be encrypted,
  which needs a screen lock. `Brought.kt` takes what Android puts back, on a new phone or over accounts in use. Without an
  agent Android would first delete all of the app's data. The file goes to a folder of its own. A phone without
  accounts offers it at the start. One with accounts moves it to Download/CloudBank at the next backup.
  `Line.kt` runs the tasks. A folder that never answers blocks its line, so another choice of folder begins a
  new one.
  `Reminders.kt` is the morning reminder. A system job comes once a day around 8, when Android finds it convenient, and
  asks the server what is new in the bell (`POST /api/v1/app/reminders`). It uses the server that runs, or starts one and
  ends it. What was told is noted in the server's data (`/reminders/seen`), and what is being shown in the app's own, so an
  app that is killed in between neither repeats a reminder nor loses one. When something fails Android calls the
  job again after ten minutes, and then less and less often. Nobody books the job after a start of the phone, an update
  or a change of the clock but `ReminderClock`. The text has no amount and no payee, because a locked phone may show it.
  A tap comes through `ReminderTap`, a second name of the screen that other apps cannot open.
  A server that the app starts while it is not on the screen gets `CB_APP_CLOSED`: it refreshes no exchange rates and
  does not use the AI by itself until the app is opened.
- `devicetest/`: the tests for a running phone or emulator. They are an app of their own, which
  drives the installed app from outside.

## Build

You need Go, Node, JDK 21 and the Android SDK, with `ANDROID_HOME` set. `build-server.sh` names the NDK
to install when it is missing. On Windows run this in Git Bash.

```bash
(cd web && npm ci && npm run build)   # the pages, which the server contains
bash android/build-server.sh          # the server, for phones and for the emulator
cd android
./gradlew :app:lintDevDebug :app:testDevDebugUnitTest :app:assembleDevDebug
```

The APK is `app/build/outputs/apk/dev/debug/app-dev-debug.apk`. Gradle does not build the server: after
a change in `server/` or `web/`, run the steps before it again. `build-server.sh` also writes the licences of
all that is in the app, which the server gives at `/licences.txt` (`server/cmd/licences`). It stops at a licence
that is not on the list there.

| Variant | Id | Signed with |
| --- | --- | --- |
| `devDebug` | `io.github.easly1989.cloudbank.dev` | the debug key of the machine that built it |
| `devMeasure` | `io.github.easly1989.cloudbank.today` | the same key; a release to measure beside the native app (`native/README.md`) |
| `realRelease` | `io.github.easly1989.cloudbank` | the real key, by `release.sh` |

The real id has no debug variant on purpose. An app signed with another key cannot be updated, only
uninstalled, and that deletes the accounts in it.

These builds say that they are version `dev`, with code 1. Only a release has a number:
[RELEASING.md](RELEASING.md) says how it is made, signed and tried.

The pages need Chrome 111 or later in Android System WebView, because that is what Vite builds for. When
Vite's default changes, change the number in `MainActivity.kt` and `PageTest.kt` too.

## Tests on an emulator

The tests need an image with `su`: a `google_apis` one, not `google_play`. The images of Android 10 to 12
and 13 have a WebView that is too old for the pages, so most of `PagesOnPhoneTest.kt` and
`BackupOnPhoneTest.kt`, a part of `RemindersOnPhoneTest.kt` and all of `FilesOnPhoneTest.kt` is skipped there; the one of
Android 12L has WebView 120. The end of the run says how many were skipped. With one emulator running:

```bash
./gradlew :app:assembleDevDebug :devicetest:assembleDebug
bash emulator-tests.sh apk
```

`StartOnPhoneTest.kt`, `RemindersOnPhoneTest.kt` and then `BackupOnPhoneTest.kt` run after the others, each in a call of
its own with its own time limit: a hang in one leaves the others to run. The end counts all of them. The tests set the day
of a backup, the clock of the reminder and the state of both through `PageProbe` of the debug build. The test app sees
the reminders as a watch would (`Notices.kt`). In the place of Google they put Android's own
`LocalTransport`. It can only say that it encrypts from Android 12 on, so on Android 10 they check just that nothing
leaves the phone without a screen lock.

`emulator-tests.sh bundle` installs from the app bundle instead, as Google Play does. The workflow
`android.yml` runs the first on pull requests. On `main` it also runs the second, on Android 10, on Android 12L,
on Android 14 and on a phone with 16 KB memory pages. To run all of them for a pull request, start it by hand with
`gh workflow run android.yml --ref BRANCH`. A manual run also keeps a test APK for seven days.

`gh workflow run android.yml --ref BRANCH -f screenshots=true` runs no tests, but takes pictures of the app's own
screens and of Settings › App on Android 16 (`ScreenshotsOnPhoneTest.kt`), and keeps them for one day. It also
checks that the failure screen can be read with the phone's text at 200 %. On an emulator of your own:
`bash emulator-tests.sh apk screenshots`, and the pictures are in `out/shots`.

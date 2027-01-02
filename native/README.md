# The native app, a proof (#1098)

The screens are native, and the server is the one of `android/`: a program inside the app, which works without a
network. This app has its own id, so it is installed beside today's.

- `ui`: the screens, their models and the client, in Compose Multiplatform for Android, the JVM (tests) and the iPhone.
  `Door` in `Api.kt` is the only way to the server: a request goes in, an answer comes out. An iPhone app needs its own
  `Door` and its own `Keep`, for two small files.
- `app`: the Android app. It compiles the sources of `android/app/src/main` where they are, and uses what starts,
  watches and stops the server. Changes there reach both apps.

It is a build of its own because Kotlin 2.5.0 would also compile today's app if it were one with `android/`.

## Build

JDK 21, and the SDK platform `android-37.1`. First the web pages (`npm run build` in `web/`, only today's app shows them)
and the server (`android/build-server.sh`), then here:

    ./gradlew :app:assembleRelease      # app/build/outputs/apk/release, signed with the debug key
    cd ../android && ./gradlew :app:assembleDevMeasure

## Checks

    ./gradlew :ui:jvmTest :app:testDebugUnitTest :ui:compileKotlinIosArm64 :ui:compileKotlinIosSimulatorArm64

The pictures of the screens are then in `ui/build/shots`. Compiling for the iPhone works on any computer. Linking and
running need a Mac.

`RealServerTest` runs only when `CLOUDBANK_PHONE` names a server for this computer (`go build -tags phone ./cmd/cloudbank`
in `server/`, with a C compiler) and `CLOUDBANK_ROWS` a data folder with many rows, such as the next script makes.

## Times

`measure.sh` measures both apps on one phone, each as a release with the same server (`:app:assembleDevMeasure` in
`android/`, its own id too). It needs `proof.apk`, `today.apk` and `cloudbank.zip` in `out/`. The last one is a backup:
`python make-backup.py SERVER NEW_FOLDER` makes 57,000 rows and `NEW_FOLDER/backup/cloudbank.zip`.

    bash measure.sh install     # then open the backup by hand in both apps, until each shows its accounts
    bash measure.sh run         # ten of each, and the table, which stays in out/
    bash measure.sh undo        # takes away those two apps and its own files, nothing else

It saves with the server as it is (`NORMAL`) and with one that waits for the disk at each save (`FULL`, which the
start of the app asks for with `--es sync FULL`). In the measured build of today's app the automatic backup is off,
since it would write in the person's Download folder.

To read the times of one start:

    adb logcat -s cloudbank-times ActivityTaskManager

Each line has the milliseconds since Android began the app's process.

| Line | What was there |
| --- | --- |
| `frame` | the first frame (native only; for both apps Android logs `Displayed`) |
| `last rows` | the rows of the last time (native only) |
| `server` | the server answers (today's: the page is asked for, which is at once) |
| `page` | the page itself, without its data (today's only) |
| `answer` | the first answer of the register |
| `rows` | the rows from the server are drawn: the first usable row |
| `save`, `saved row` | the tap on Save, and the new row is drawn: the time is between the two |

## Frames

Android's own frame timeline (Perfetto) counts the frames of both apps in the same way: a WebView draws inside the
frame of its app. `frames.sql` takes the rate from the first second in which the list moves, and says how long it
moved: when that differs much between the two, the flings were not the same and the rates say little. What no count
shows is a row that is not there yet: both apps then show an empty place, in time. `measure.sh` films a fling of each
app for that (`out/fling-*.mp4`).

## On an emulator

`emulator-tests.sh` plays the app through: a backup, the register, a date, a search, a save, and the app or the server
killed at the worst moment. Then it tries `measure.sh`, and that its `undo` leaves another CloudBank alone. The numbers of
an emulator say nothing about a phone. The job `native` of `android.yml` runs it. By hand, with pictures:

    gh workflow run android.yml --ref BRANCH -f native=true

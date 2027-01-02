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
    cd ../android && ./gradlew :app:assembleDevDebug

## Checks

    ./gradlew :ui:jvmTest :app:testDebugUnitTest :ui:compileKotlinIosArm64 :ui:compileKotlinIosSimulatorArm64

The pictures of the screens are then in `ui/build/shots`. Compiling for the iPhone works on any computer. Linking and
running need a Mac.

`RealServerTest` runs only when `CLOUDBANK_PHONE` names a server for this computer (`go build -tags phone ./cmd/cloudbank`
in `server/`, with a C compiler) and `CLOUDBANK_ROWS` a data folder with many rows, such as the next script makes.

## Times

`python make-backup.py SERVER NEW_FOLDER` makes 57,000 rows and the backup `NEW_FOLDER/backup/cloudbank.zip`. Put it on the
phone and open it in both apps, in a new install of each. Then, for each app, several times:

    adb shell am force-stop io.github.easly1989.cloudbank.proof
    adb shell am start -W -n io.github.easly1989.cloudbank.proof/.MainActivity
    adb shell am force-stop io.github.easly1989.cloudbank.dev
    adb shell am start -W -n io.github.easly1989.cloudbank.dev/io.github.easly1989.cloudbank.MainActivity --es place /transactions
    adb logcat -s cloudbank-times ActivityTaskManager

Each line has the milliseconds since Android began the app's process. The native app is a release here and today's is not:
only its test build has these lines, and most of its work is in the page and the server, which are the same in both.

| Line | What was there |
| --- | --- |
| `frame` | the first frame (native only; for both apps Android logs `Displayed`) |
| `last rows` | the rows of the last time (native only) |
| `server` | the server answers (today's: the page is asked for, which is at once) |
| `page` | the page itself, without its data (today's only) |
| `answer` | the first answer of the register |
| `rows` | the rows from the server are drawn: the first usable row |
| `save`, `saved row` | the tap on Save, and the new row is drawn: the time is between the two |

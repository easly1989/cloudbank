# CloudBank for Android

The app contains the CloudBank server (`server/`, built for Android) as a program and runs it on the
phone, on an address that only the phone can reach. So far it has one placeholder screen.

- `app/`: the app. `LocalServer.kt` is the only code that starts, watches and stops the server.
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
a change in `server/` or `web/`, run the steps before it again.

| Variant | Id | Signed with |
| --- | --- | --- |
| `devDebug` | `io.github.easly1989.cloudbank.dev` | the debug key of the machine that built it |
| `realRelease` | `io.github.easly1989.cloudbank` | nothing |

The real id has no debug variant on purpose. An app signed with another key cannot be updated, only
uninstalled, and that deletes the accounts in it.

## Tests on an emulator

The tests need an image with `su`: a `google_apis` one, not `google_play`. With one emulator running:

```bash
./gradlew :app:assembleDevDebug :devicetest:assembleDebug
bash emulator-tests.sh apk
```

`emulator-tests.sh bundle` installs from the app bundle instead, as Google Play does. The workflow
`android.yml` runs the first on pull requests. On `main` it also runs the second, on Android 10 and on a
phone with 16 KB memory pages. To run all of them for a pull request, push its commit to a branch named
`android-full/…`, then delete that branch. A manual run also keeps a test APK for seven days.

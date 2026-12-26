#!/usr/bin/env bash
# Installs the app on a running emulator and runs the tests of devicetest.
#
#   emulator-tests.sh apk       # the debug APK
#   emulator-tests.sh bundle    # from the AAB, as Google Play installs it; needs
#                               # BUNDLETOOL, the path of bundletool's jar
#
# PAGE_SIZE, when set, is the memory page size the emulator must have.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p out
adb logcat -G 16M
trap 'adb logcat -d > out/logcat.txt || true; adb exec-out screencap -p > out/screen.png || true' EXIT

page=$(adb shell getconf PAGE_SIZE | tr -d '\r')
echo "Memory pages: $page bytes"
[ "$page" = "${PAGE_SIZE:-$page}" ]

if [ "$1" = bundle ]; then
  # A key for this run only: where Gradle keeps its debug key differs by machine.
  key=$(mktemp -d)/key
  keytool -genkeypair -keystore "$key" -storepass android -alias test -dname CN=test -keyalg RSA -validity 2
  java -jar "$BUNDLETOOL" build-apks --connected-device --overwrite \
    --ks "$key" --ks-pass pass:android --ks-key-alias test \
    --bundle app/build/outputs/bundle/devDebug/app-dev-debug.aab --output out/app.apks
  java -jar "$BUNDLETOOL" install-apks --apks out/app.apks
  rm out/app.apks
else
  adb install -r app/build/outputs/apk/dev/debug/app-dev-debug.apk
fi
adb install -r devicetest/build/outputs/apk/debug/devicetest-debug.apk

id=io.github.easly1989.cloudbank.devicetest
adb shell am instrument -w "$id/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tee out/tests.txt
# "OK" counts skipped tests too: say how many of the pages' tests did not run.
adb logcat -d -v raw -s TestRunner | awk '
  /^run started: /{ all = skipped = 0 }
  /^started: .*PagesOnPhoneTest/{ all++ }
  /^assumption failed: .*PagesOnPhoneTest/{ skipped++ }
  END { print "Tests of the pages: " skipped + 0 " of " all + 0 " skipped" }' | tee out/skipped.txt
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  sed 's/^/- /' out/skipped.txt >> "$GITHUB_STEP_SUMMARY"
  adb logcat -d -v raw -s cloudbank-answers:I | sed -n 's/^Android/- &/p' >> "$GITHUB_STEP_SUMMARY"
fi
# am instrument succeeds even when tests fail, or when there are none.
grep -q '^OK ([1-9]' out/tests.txt

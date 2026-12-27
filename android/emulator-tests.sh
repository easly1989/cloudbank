#!/usr/bin/env bash
# Installs the app on a running emulator and runs the tests of devicetest.
#
#   emulator-tests.sh apk       # the debug APK
#   emulator-tests.sh bundle    # from the AAB, as Google Play installs it; needs
#                               # BUNDLETOOL, the path of bundletool's jar
#   emulator-tests.sh apk screenshots    # no tests, only pictures, in out/shots
#
# PAGE_SIZE, when set, is the memory page size the emulator must have.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p out
adb logcat -G 16M
# Written as it comes, so that a run that hangs or is cancelled has it too.
adb logcat > out/logcat.txt 2>&1 &
log=$!
# What Android writes about a program that hangs, itself too, says which one held it up.
trap 'if [ "${2:-}" = screenshots ]; then timeout --foreground 60 adb pull /data/local/tmp/shots out/ || true; fi
  timeout --foreground 30 adb exec-out screencap -p > out/screen.png || true
  timeout --foreground 60 adb shell "su 0 sh -c \"cat /data/anr/*\"" > out/hangs.txt || true
  kill $log || true' EXIT

page=$(adb shell getconf PAGE_SIZE | tr -d '\r')
echo "Memory pages: $page bytes"
[ "$page" = "${PAGE_SIZE:-$page}" ]

# This emulator does not tell the Android 10 image how much memory a program may
# use. Android then takes 16 MB, too little for the system itself: it can crash.
if [ -z "$(adb shell getprop dalvik.vm.heapsize | tr -d '\r')" ]; then
  adb shell su 0 setprop dalvik.vm.heapsize 512m
  adb shell su 0 setprop sys.boot_completed 0
  adb shell su 0 stop
  adb shell su 0 start
  timeout --foreground 180 bash -c 'until [ "$(adb shell getprop sys.boot_completed | tr -d "\r")" = 1 ]; do sleep 2; done'
  adb shell input keyevent 82 # unlocks it
  echo "Android started again, with more memory for each program"
fi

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
# The pictures are for a person to look at, so the tests leave them out.
only=(-e notClass "$id.ScreenshotsOnPhoneTest")
if [ "${2:-}" = screenshots ]; then
  only=(-e class "$id.ScreenshotsOnPhoneTest")
  adb shell rm -rf /data/local/tmp/shots
fi
# Each test has a limit of its own. This one is for when the phone itself hangs.
if ! timeout --foreground 1260 adb shell am instrument -w "${only[@]}" "$id/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tee out/tests.txt; then
  echo "The tests did not end within 21 minutes, or lost the phone. The last one was:"
  grep 'TestRunner: started: ' out/logcat.txt | tail -1
  exit 1
fi
# "OK" counts skipped tests too: say how many of the pages' tests did not run.
adb logcat -d -v raw -s TestRunner | awk '
  /^run started: /{ all = skipped = 0 }
  /^started: .*(Pages|Files)OnPhoneTest/{ all++ }
  /^assumption failed: .*(Pages|Files)OnPhoneTest/{ skipped++ }
  END { print "Tests of the pages: " skipped + 0 " of " all + 0 " skipped" }' | tee out/skipped.txt
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  sed 's/^/- /' out/skipped.txt >> "$GITHUB_STEP_SUMMARY"
  adb logcat -d -v raw -s cloudbank-answers:I | sed -n 's/^Android/- &/p' >> "$GITHUB_STEP_SUMMARY"
fi
# am instrument succeeds even when tests fail, or when there are none.
grep -q '^OK ([1-9]' out/tests.txt

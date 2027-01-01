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
# The connection can drop once just after Android has started: wait until it has held for 10 seconds.
timeout --foreground 120 bash -c 'held=0; while [ $held -lt 10 ]; do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ]; then held=$((held + 1)); else held=0; fi
  sleep 1
done'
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
# Each test has a limit of its own. The one here, in seconds, is for when the phone itself hangs.
run() { # NAME SECONDS ARGUMENTS...
  local out=out/$1.txt limit=$2
  shift 2
  if ! timeout --foreground "$limit" adb shell am instrument -w "$@" "$id/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tee "$out"; then
    echo "The tests did not end within $limit seconds, or lost the phone. The last one was:"
    grep 'TestRunner: started: ' out/logcat.txt | tail -1
    timeout --foreground 30 adb shell am force-stop "$id" || true
    return 1
  fi
  # am instrument succeeds even when tests fail, or when there are none.
  grep -q '^OK ([1-9]' "$out"
}
# What the log has from before is not of these tests.
adb shell log -t cloudbank-tests begin
failed=
if [ "${2:-}" = screenshots ]; then
  adb shell rm -rf /data/local/tmp/shots
  run tests 2100 -e class "$id.ScreenshotsOnPhoneTest" || failed=1
else
  # The pictures are for a person to look at, so they are left out. The tests of the start take
  # long, and hang the server and the WebView: on their own, they cannot keep the others from running.
  run tests 1080 -e notClass "$id.ScreenshotsOnPhoneTest,$id.StartOnPhoneTest,$id.RemindersOnPhoneTest,$id.BackupOnPhoneTest" || failed=1
  run start 600 -e class "$id.StartOnPhoneTest" || failed=1
  # Also on their own: they close the app again and again.
  run reminders 900 -e class "$id.RemindersOnPhoneTest" || failed=1
  # On their own too: they fill the phone and its folders.
  run backup 2100 -e class "$id.BackupOnPhoneTest" || failed=1
fi
sleep 2 # the end of the log is on its way
# "OK" counts skipped tests too: say how many of the pages' tests did not run.
awk '
  / cloudbank-tests: begin/{ all = bad = pages = skipped = 0 }
  / TestRunner: started: /{ all++ }
  / TestRunner: failed: /{ bad++ }
  / TestRunner: started: .*(Pages|Files|Backup|Reminders)OnPhoneTest/{ pages++ }
  / TestRunner: assumption failed: .*(Pages|Files|Backup|Reminders)OnPhoneTest/{ skipped++ }
  END {
    print "Tests started: " all + 0 ", failed: " bad + 0
    print "Tests of the pages: " skipped + 0 " of " pages + 0 " skipped"
  }' out/logcat.txt | tee out/skipped.txt
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  sed 's/^/- /' out/skipped.txt >> "$GITHUB_STEP_SUMMARY"
  sed -n 's/^.* cloudbank-answers: Android/- Android/p' out/logcat.txt >> "$GITHUB_STEP_SUMMARY"
fi
[ -z "$failed" ]

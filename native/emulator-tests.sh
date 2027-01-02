#!/usr/bin/env bash
# Plays through the native app on a running emulator with `su`, and then tries measure.sh there.
#
#   emulator-tests.sh [pictures]    # with pictures: of each state, light and dark, in out/shots
#
# out has what measure.sh needs, and: small.zip (a backup with few rows), dev.apk (today's test app, in the place of one
# that the person has already), debug.apk and debug-test.apk. A step that fails is noted, and the next ones still run.
set -uo pipefail
cd "$(dirname "$0")"
. ./phone.sh
mkdir -p out/shots out/failed
pictures=${1:-}
bad=
wallet=/wallets/1/transactions/register # of make-backup.py: one wallet, one account
timeout 120 bash -c 'held=0; while [ $held -lt 10 ]; do # as android/emulator-tests.sh
  if [ "$('"$adb"' shell getprop sys.boot_completed 2> /dev/null | tr -d "\r")" = 1 ]; then held=$((held + 1)); else held=0; fi
  sleep 1
done'
[[ "$("$adb" get-serialno)" == emulator-* ]] || { echo "Only for an emulator: this removes apps and writes in Download." >&2; exit 1; }
"$adb" logcat -G 16M
"$adb" logcat > out/logcat.txt 2>&1 &
log=$!
trap 'kill $log' EXIT

step() { # NAME FUNCTION...
  echo "::group::$1"
  if "${@:2}"; then echo "::endgroup::"; echo "ok: $1"; else
    bad+=" $1,"
    "$adb" exec-out screencap -p > "out/failed/$1.png"
    screen > "out/failed/$1.xml"
    echo "::endgroup::"
    echo "FAILED: $1"
  fi
}

picture() {
  [ -n "$pictures" ] || return 0
  local look
  for look in yes no; do
    on cmd uimode night $look > /dev/null
    sleep 3
    "$adb" exec-out screencap -p > "out/shots/$1-$([ $look = yes ] && echo dark || echo light).png"
  done
}

says() { screen | grep -E "(text|content-desc)=\"[^\"]*$1" > /dev/null; }
until_true() { # SECONDS COMMAND...
  local end=$((SECONDS + $1))
  until "${@:2}"; do
    [ $SECONDS -lt $end ] || { echo "Waited $1 seconds for: ${*:2}"; return 1; }
    sleep 1
  done
}
server() { # [APP]
  on ps -A -o PID,PPID,NAME | awk -v app="$(on pidof -s "${1:-$native}")" '$2 == app && /cloudbank/ { print $1 }'
}
saved() { # MEMO COUNT: whether the server of the native app has so many rows with it
  local port secret
  port=$(on su 0 cat /data/data/$native/files/port)
  secret=$(on su 0 cat "/proc/$(server)/environ" | tr '\0' '\n' | sed -n 's/^CB_APP_SECRET=//p')
  "$adb" forward "tcp:$port" "tcp:$port" > /dev/null
  curl -s -m 10 -H "Cookie: cb_app=$secret" "http://127.0.0.1:$port/api/v1$wallet?accountId=1&today=$(date +%F)&offset=0&limit=1&q=$1" |
    python3 -c "import json, sys; n = json.load(sys.stdin)['total']; print('rows with $1:', n); sys.exit(n != $2)"
}
shown_once() { [ "$(screen | grep -cE "text=\"[^\"]*$1")" = 1 ]; }

pick() { # FILE, in the phone's own screen for files
  local at
  at=$(locate "$1" 8) || { on input tap $(locate 'Show roots') && sleep 1 && on input tap $(locate Downloads) && at=$(locate "$1"); } || return
  on input tap $at
}

form() { # MEMO: a new entry, ready to save
  tap $native 'Add transaction' && sleep 1 && tap $native Memo && sleep 1 && on input text "$1" && tap $native Amount && sleep 1 && on input text 5001.11
}

androids_http() {
  "$adb" install -r out/debug.apk && "$adb" install -r out/debug-test.apk &&
    on am instrument -w $native.test/androidx.test.runner.AndroidJUnitRunner | tee out/device-tests.txt &&
    grep '^OK ([1-9]' out/device-tests.txt > /dev/null
  local good=$?
  "$adb" uninstall $native.test
  "$adb" uninstall $native
  return $good
}

theirs() { # what the person has: another CloudBank with data, and a backup in Download
  on pm path $theirs
  on su 0 ls /data/data/$theirs/files/cloudbank | grep '^cloudbank.db$'
  on ls -l /sdcard/Download/CloudBank
}
prepare() {
  theirs=io.github.easly1989.cloudbank.dev
  "$adb" install -r out/dev.apk && on am start -n $theirs/io.github.easly1989.cloudbank.MainActivity &&
    until_true 90 eval 'on su 0 ls /data/data/$theirs/files/cloudbank | grep "^cloudbank.db$"' &&
    on mkdir -p /sdcard/Download/CloudBank && on 'echo theirs > /sdcard/Download/CloudBank/cloudbank-backup-theirs.zip' &&
    on input keyevent KEYCODE_HOME && theirs > out/theirs-before.txt && bash measure.sh install &&
    "$adb" push out/small.zip /sdcard/Download/cloudbank-small.zip
}

open_native() { # FILE
  start $native && until_true 60 says 'There are no accounts here yet' && picture empty && tap $native 'Open a backup' && pick "$1" &&
    time_of $native rows && until_true 10 says Everyday
}
open_today() { # FILE
  start $today && tap $today 'I have a backup' 60 && pick "$1" && tap $today 'Restore these accounts' 60 && tap $today 'Open CloudBank' 90 && sleep 5 &&
    start $today && time_of $today rows && picture today
}

register() {
  says "Reconciled" && picture register && for _ in 1 2 3; do on input swipe 500 1500 500 500 120; done &&
    sleep 2 && ! says 'Loading this' && says ' · ' && picture scrolled
}
jump() {
  local day days
  day=$(date -d "$(date +%Y-%m-15) -1 month" '+%B 15, %Y')
  tap $native 'Go to a date' && sleep 1 && { [ -z "$pictures" ] || "$adb" exec-out screencap -p > out/shots/choose-a-date.png; } &&
    tap $native '[^"]*previous month' && sleep 1 && tap $native "[^\"]*$day[^\"]*" && tap $native Confirm && sleep 2 &&
    days=$(screen | grep -oE "$(date -d "$day" +%Y-%m)-[0-9]{2}" | sort -u) && echo "$days" && grep -E -- '-(09|1[0-5])$' <<< "$days" > /dev/null && picture date
}
search() {
  tap $native 'Search the register' && sleep 1 && on input text school && sleep 2 && says '[sS]chool' && picture search &&
    tap $native 'Clear search' && until_true 10 says Reconciled
}
save() {
  form once1 && says 'Discard' && picture entry && tap $native Save && time_of $native 'saved row' && until_true 10 shown_once once1 && saved once1 1 && picture saved
}
# The saved row is among those that the next start shows first. ScreenTest sees them: here the server can be sooner.
kill_app() {
  on am force-stop $native
  on su 0 grep -c once1 /data/data/$native/files/proof/register && start $native && time_of $native rows && times $native && shown_once once1
}
# The server dies while it waits for the database, which someone else holds: nothing can be saved.
killed_before() {
  local at db=/data/data/$native/files/cloudbank/cloudbank.db
  on su 0 which sqlite3 && form never1 && at=$(locate Save) || return
  "$adb" shell "su 0 sh -c '(echo \"BEGIN IMMEDIATE;\"; sleep 8) | sqlite3 $db'" < /dev/null &
  local holds=$!
  sleep 1
  touch_in $native tap $at && sleep 1 && on su 0 kill -9 "$(server)" && kill -0 $holds &&
    echo "rows with never1 now: $(on su 0 "sqlite3 $db \"SELECT count(*) FROM transactions WHERE memo = 'never1'\"")" && until_true 90 says 'did not answer' && picture unanswered || return
  wait $holds
  tap $native Save && until_true 60 shown_once never1 && saved never1 1
}
# The server has saved it and dies before the app gets the answer. Then the app dies too.
killed_after() {
  local rule="OUTPUT -o lo -p tcp -m string --algo bm --string '201 Created' -j REJECT --reject-with tcp-reset"
  form lost1 && on su 0 "iptables -I $rule" || return
  tap $native Save && until_true 20 saved lost1 1 && on su 0 kill -9 "$(server)" && until_true 90 says 'did not answer'
  local good=$?
  on su 0 "iptables -D $rule"
  [ $good = 0 ] && start $native && until_true 30 says 'did not answer' && time_of $native rows && tap $native Save &&
    until_true 60 shown_once lost1 && saved lost1 1
}

measure() {
  on settings put global animator_duration_scale 1 # as on a phone: the emulator starts without animations
  on pm clear $native && on pm clear $today && open_native cloudbank-measure.zip && open_today cloudbank-measure.zip && bash measure.sh run 3
}
full() { # both servers get what measure.sh asks for
  local app
  for app in $native $today; do
    start $app --es sync FULL && time_of $app rows && on su 0 cat "/proc/$(server $app)/environ" | tr '\0' '\n' | grep -x CB_SYNCHRONOUS=FULL || return
  done
}
undo() {
  bash measure.sh undo && ! on pm list packages | grep -E "$native|$today" && ! on ls /sdcard/Download/cloudbank-measure.zip &&
    theirs > out/theirs-after.txt && diff out/theirs-before.txt out/theirs-after.txt
}

step android-http androids_http
step prepare prepare
step open-backup open_native cloudbank-small.zip
step register register
step jump jump
step search search
step save save
step kill-app kill_app
step killed-before-it-was-saved killed_before
step killed-after-it-was-saved killed_after
step today open_today cloudbank-small.zip
step measure measure
step full full
step undo undo
on cmd uimode night no > /dev/null
[ -z "$bad" ] || { echo "Failed:$bad see out/failed"; exit 1; }

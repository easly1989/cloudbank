#!/usr/bin/env bash
# Measures the native app and today's on one phone (README.md, "Times").
#
#   measure.sh install     # puts both apps and the backup on the phone. Then open the backup in both, by hand
#   measure.sh run [N]     # N times each (10), and the table. Nobody may touch the phone meanwhile
#   measure.sh undo        # takes away those two apps and the files of this script, and nothing else
#
# FOLDER (out) has proof.apk, today.apk and cloudbank.zip, and gets the results.
set -euo pipefail
here=$(cd "$(dirname "$0")" && { pwd -W 2> /dev/null || pwd; }) # adb.exe wants C:/, not /c/
. "$here/phone.sh"
folder=${FOLDER:-$here/out}
backup=/sdcard/Download/cloudbank-measure.zip
trace=/data/misc/perfetto-traces/cloudbank-measure.pb
film=/data/local/tmp/cloudbank-measure.mp4

[[ "${1:-}" != @(install|run|undo) ]] || [ "$("$adb" devices | grep -cE '[[:space:]]device[[:space:]]*$')" = 1 ] || [ -n "${ANDROID_SERIAL:-}" ] || {
  echo "Connect one phone with USB debugging on, or set ANDROID_SERIAL:" >&2
  "$adb" devices >&2
  exit 1
}

perfetto() { # reads what the phone recorded
  local dir=$folder/perfetto file hash
  case "$(uname -s)" in
    Linux) file=linux-amd64 hash=62c848fba22e66fb870e2832f697ba0a6a7ce91305b2b16454dadf20051d8e10 ;;
    *) file=windows-amd64 hash=4c9d4e3180da2c6306d4e877ae55ff03877289724ba2f7bb0e87d07a74a8f177 ;;
  esac
  reader=$(ls "$dir"/trace_processor_shell* 2> /dev/null) && return
  mkdir -p "$dir"
  curl -fsSL --retry 3 -o "$dir/all.zip" "https://github.com/google/perfetto/releases/download/v60.0/$file.zip"
  echo "$hash  $dir/all.zip" | sha256sum -c
  unzip -oqj "$dir/all.zip" '*/trace_processor_shell' '*/trace_processor_shell.exe' -d "$dir" 2> /dev/null || true # one of the two
  reader=$(ls "$dir"/trace_processor_shell*)
  chmod +x "$reader"
}

note() { # MEASURE APP VALUE
  echo "$1;$([ "$2" = $native ] && echo native || echo today);$3" | tee -a "$results"
}

starts() { # N: one of each in turn, so that a phone that gets warm is the same for both
  local i app first what at
  for i in $(seq 0 "$1"); do # the first ones are not counted
    for app in $native $today; do
      first=$(start $app)
      time_of $app rows > /dev/null || continue
      sleep 1
      if [ "$i" = 0 ]; then continue; fi
      note "1 first frame, ms" $app "$first"
      for what in '2 last rows' '3 server' '4 answer' '5 rows'; do
        at=$(times $app | sed -n "s/^${what#* } //p" | sed -n 1p)
        [ -z "$at" ] || note "$what, ms" $app "$at"
      done
    done
  done
}

fling() { # APP N: one more, recorded by Android's own frame timeline
  printf '%s' 'buffers { size_kb: 32768 } data_sources { config { name: "android.surfaceflinger.frametimeline" } } duration_ms: 4000' |
    "$adb" shell perfetto --txt -c - -o $trace > "$folder/perfetto.log" 2>&1 &
  local recording=$! file=$folder/frames-$1-$2 rate late wait moved
  sleep 1.5
  touch_in "$1" swipe $((width / 2)) $((height * 3 / 4)) $((width / 2)) $((height * 3 / 10)) 120 || { wait $recording; return 1; }
  wait $recording && "$adb" pull $trace "$file.pb" > /dev/null || return
  on rm -f $trace
  sed "s/APP/$1/" "$here/frames.sql" > "$file.sql"
  read -r rate late wait moved <<< "$("$reader" query --quiet --format csv -f "$file.sql" "$file.pb" | tail -1 | tr ',' ' ' | tr -d '\r')"
  [[ "$rate" = [0-9]* ]] || { echo "No moving list in $file.pb" >&2; return 1; }
  note "6 frames per second of a fling" "$1" "$rate"
  note "7 of these late, %" "$1" "$late"
  note "8 longest wait for a frame, ms" "$1" "$wait"
  note "9 how long the list moved, ms" "$1" "$moved"
}

renderers() { on ps -A -o PID,NAME | awk '/:sandboxed_process/ { print $1 }' | sort; }

# Rows that come late are no late frames: the app shows an empty place in time. That is for the eye.
film() { # APP
  on screenrecord --time-limit 5 $film &
  local recording=$!
  sleep 1.5
  for _ in 1 2 3; do touch_in "$1" swipe $((width / 2)) $((height * 3 / 4)) $((width / 2)) $((height * 3 / 10)) 120; done
  wait $recording && "$adb" pull $film "$folder/fling-$1.mp4" > /dev/null || echo "No film of $1" >&2
  on rm -f $film
}

memory() { # APP RENDERERS: of all its processes. Those renderers were there before the app, so they are others'
  local pid pids kb all=0
  pid=$(on pidof -s "$1")
  pids="$pid $(on ps -A -o PID,PPID | awk -v app="$pid" '$2 == app { print $1 }') $(comm -13 <(echo "$2") <(renderers))"
  for pid in $pids; do
    kb=$(on dumpsys meminfo "$pid" | sed -nE 's/.*TOTAL( PSS)?:? +([0-9]+).*/\2/p' | sed -n 1p)
    [ -n "$kb" ] || { echo "No memory number for process $pid of $1, so none at all" >&2; return; }
    echo "memory of $1: process $pid, $(on ps -o NAME -p "$pid" | sed -n 2p), $kb KB" | tee -a "$folder/memory.txt"
    all=$((all + kb))
  done
  note "10 memory after the flings, MB" "$1" $((all / 1024))
}

one_save() { # APP NTH AMOUNT MODE: the nth since the app was started
  local drawn tapped
  sleep 2
  touch_in "$1" tap $add && sleep 2 && touch_in "$1" tap $amount && sleep 1 && touch_in "$1" text "$3" && sleep 1 && touch_in "$1" tap $save &&
    drawn=$(time_of "$1" 'saved row' "$2") && tapped=$(time_of "$1" save "$2") && note "11 save to its row, $4, ms" "$1" $((drawn - tapped))
}

saves() { # APP N MODE: how the server writes: NORMAL as it does today, or FULL, which waits for the disk
  local i nth=0 add amount save
  start "$1" > /dev/null
  time_of "$1" rows > /dev/null
  # Where things are. Asking for it slows both apps down, so that is done before, in a start of its own.
  add=$(locate 'Add transaction|Aggiungi transazione')
  touch_in "$1" tap $add
  sleep 2
  amount=$(locate 'Amount|Importo')
  touch_in "$1" tap $amount
  sleep 1
  touch_in "$1" text 7000
  sleep 1
  save=$(locate 'Save|Salva')
  touch_in "$1" tap $save
  time_of "$1" 'saved row' > /dev/null
  start "$1" --es sync "$3" > /dev/null
  time_of "$1" rows > /dev/null
  for i in $(seq "$2"); do
    nth=$((nth + 1))
    one_save "$1" $nth $((7000 + i)) "$3" && continue
    echo "Save $i of $1 is not counted" >&2
    nth=0
    start "$1" --es sync "$3" > /dev/null
    time_of "$1" rows > /dev/null
  done
}

table() {
  echo "$(on getprop ro.product.model), Android $(on getprop ro.build.version.release), $(on dumpsys display | grep -oE 'refreshRate=[0-9.]+|fps=[0-9.]+' | sort -t '=' -k2 -rn | sed -n 1p), animations x$(on settings get global animator_duration_scale), $(date +%F)"
  echo "Median and worst. The numbers of an emulator say only that this script works."
  # Of frames the fewest are the worst. How long a list moves is neither good nor bad, but has to be much the same.
  sort -t';' -k1,1n -k1,1 -k2,2 -k3,3n "$results" | awk -F';' '
    function done() { if (n) { m = n % 2 ? v[(n + 1) / 2] : (v[n / 2] + v[n / 2 + 1]) / 2
      got[what, app] = sprintf("%8.5g %8.5g %4d", m, what ~ /^6/ ? v[1] : v[n], n) } n = 0 }
    $1 != what || $2 != app { done(); if ($1 != what) order[++rows] = $1; what = $1; app = $2 }
    { v[++n] = $3 }
    END { done(); printf "%-38s %22s   %22s\n%-38s %8s %8s %4s   %8s %8s %4s\n", "", "native", "today", "", "median", "worst", "n", "median", "worst", "n"
      for (i = 1; i <= rows; i++) { name = order[i]; sub(/^[0-9]+ /, "", name); printf "%-38s %22s   %22s\n", name, got[order[i], "native"], got[order[i], "today"] } }'
}

case "${1:-}" in
  install)
    "$adb" install -r "$folder/proof.apk"
    "$adb" install -r "$folder/today.apk"
    "$adb" push "$folder/cloudbank.zip" $backup
    echo "Now open 'CloudBank proof' and 'CloudBank today', and in each open the backup cloudbank-measure.zip, in Download. CloudBank today also wants a tap on 'Open CloudBank' after it."
    ;;
  run)
    n=${2:-10}
    results=$folder/results-$(date +%Y%m%d-%H%M%S).csv
    perfetto
    trap '[ ! -s "$results" ] || table | tee "${results%.csv}.txt"' EXIT # what there is, when something stops it too
    on input keyevent KEYCODE_WAKEUP
    read -r width height <<< "$(on wm size | tail -1 | sed -E 's/.*: ([0-9]+)x([0-9]+)/\1 \2/')"
    starts "$n"
    for app in $native $today; do
      on am force-stop $native
      on am force-stop $today
      sleep 2
      others=$(renderers)
      start $app > /dev/null
      time_of $app rows > /dev/null
      sleep 3
      for i in $(seq "$n"); do fling $app "$i" || echo "Fling $i of $app is not counted" >&2; done
      memory $app "$others"
      film $app
    done
    for mode in NORMAL FULL; do for app in $native $today; do saves $app "$n" $mode; done; done
    on am force-stop $native
    on am force-stop $today
    ;;
  table) results=$2 && table ;;
  undo)
    for app in $native $today; do "$adb" uninstall $app || echo "$app was not there"; done
    on rm -f $backup $trace $film $seen
    ;;
  *) sed -n '2,8s/^# \{0,1\}//p' "$0" ;;
esac

# What measure.sh and emulator-tests.sh share. Nothing here needs more than adb may do on any phone.
# Nothing ends before it has read all it gets: with pipefail that would fail what writes to it.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' # else Git Bash makes a Windows path of /sdcard
adb=${ADB:-C:/dev/android-sdk/platform-tools/adb.exe}
command -v "$adb" > /dev/null || adb=adb
native=io.github.easly1989.cloudbank.proof
today=io.github.easly1989.cloudbank.today
seen=/data/local/tmp/cloudbank-measure.xml

on() { "$adb" shell "$@" < /dev/null | tr -d '\r'; }

# One line for each thing on the screen, as a screen reader gets it.
screen() {
  local all
  for _ in 1 2 3 4 5; do # it fails while something moves
    on uiautomator dump $seen > /dev/null 2>&1 || true
    all=$(on cat $seen 2> /dev/null | tr '>' '\n') || true
    on rm -f $seen
    if [ -n "$all" ]; then echo "$all"; return; fi
  done
}

# The middle of the last thing with these words, a pattern without brackets. A field comes after its label.
where() {
  screen | sed -nE "s/.* (text|content-desc)=\"($1)\".* bounds=\"\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]\".*/\3 \4 \5 \6/p" |
    awk '{ at = int(($1 + $3) / 2) " " int(($2 + $4) / 2) } END { if (at) print at }'
}

locate() { # WORDS [TRIES]: where they are, once they are there
  local at
  for _ in $(seq "${2:-15}"); do
    at=$(where "$1")
    if [ -n "$at" ]; then echo "$at"; return; fi
    sleep 1
  done
  echo "Not on the screen: $1" >&2
  return 1
}

# Touches the screen only while that app has it: a call, another app or the notifications can come in between.
touch_in() { # APP WHAT...: as Android's "input"
  local front
  front=$(on dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp=') || true
  [[ "$front" == *"mFocusedApp="*" $1/"* && "$front" != *NotificationShade* ]] || {
    echo "$1 is not in front, or the phone is locked. Nothing was touched." >&2
    return 1
  }
  on input "${@:2}"
}

tap() { # APP WORDS [TRIES]
  local at
  at=$(locate "$2" "${3:-15}") && touch_in "$1" tap $at
}

start() { # APP [EXTRAS...]: opens it on the register, and prints the milliseconds to its first frame
  local class=.MainActivity
  [ "$1" = $today ] || class=.proof.MainActivity
  on am force-stop "$1"
  sleep 2
  on am start -W -n "$1/io.github.easly1989.cloudbank$class" --es place /transactions "${@:2}" |
    sed -n 's/^TotalTime: //p'
}

times() { # APP: what the running app has logged (README.md, "Times")
  local pid
  pid=$(on pidof -s "$1") && on logcat -d -v raw --pid="$pid" -s cloudbank-times
}

time_of() { # APP NAME [N]: the Nth time with that name, once it is there
  local end=$((SECONDS + 90)) at
  while [ $SECONDS -lt $end ]; do
    at=$(times "$1" | sed -nE "s/^$2 ([0-9]+)$/\1/p" | sed -n "${3:-1}p") || true
    if [ -n "$at" ]; then echo "$at"; return; fi
    sleep 0.5
  done
  echo "$1 never logged: $2 (${3:-1})" >&2
  return 1
}

#!/usr/bin/env bash
# Tests version.sh.
set -euo pipefail
version="$(dirname "$0")/version.sh"

expect() { # what it has to say, its arguments
  local want=$1 got
  shift
  got=$(bash "$version" "$@" 2> /dev/null) || got=refused
  if [ "$got" != "$want" ]; then
    echo "version.sh $*: '$got', expected '$want'" >&2
    exit 1
  fi
}

expect "3.24.0 3240000" v3.24.0
expect "3.24.0 3240007" v3.24.0 7
expect "3.8.9 3080910" v3.8.9 10
expect "99.99.99 99999999" v99.99.99 99
for tag in "" 3.24.0 v3.24 v3.24.0.1 v3.24.0-rc1 v3.100.0 v3.24.100 v100.0.0 v3.08.0 "v3.24.0 1" "v3.24.0;id" $'v3.24.0\nid'; do
  expect refused "$tag"
done
for rebuild in 100 -1 x 01; do
  expect refused v3.24.0 "$rebuild"
done
echo "version.sh: ok"

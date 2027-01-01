#!/usr/bin/env bash
# The version name and code of the app for a release tag: version.sh vX.Y.Z [N]
# N counts the rebuilds of one release. A phone takes only a higher code.
set -euo pipefail
part='(0|[1-9][0-9]?)'
if ! [[ "${1:-} ${2:-0}" =~ ^v$part\.$part\.$part\ $part$ ]]; then
  echo "Not a release: '${1:-}', rebuild '${2:-0}'. Expected vX.Y.Z, each number from 0 to 99." >&2
  exit 1
fi
v=("${BASH_REMATCH[@]:1}")
echo "${v[0]}.${v[1]}.${v[2]} $((v[0] * 1000000 + v[1] * 10000 + v[2] * 100 + v[3]))"

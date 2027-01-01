#!/usr/bin/env bash
# Builds the server for phones (arm64-v8a) and for the emulator (x86_64) and
# puts it where Gradle takes native libraries from. Build the web app first, or
# the server shows a placeholder. Works in Git Bash on Windows too.
#   build-server.sh [X.Y.Z]   the version that the server says it is, else "dev"
set -euo pipefail
version=${1:-dev}
root=$(cd "$(dirname "$0")/.." && pwd)
# The NDK that CI's server-android job tests with, so that there is one version.
ndk=$(sed -n 's/^ *NDK_VERSION: //p' "$root/.github/workflows/ci.yml")
case "$(uname -s)" in
  Linux) host=linux-x86_64 ext= ;;
  Darwin) host=darwin-x86_64 ext= ;;
  *) host=windows-x86_64 ext=.cmd ;;
esac
bin="$ANDROID_HOME/ndk/$ndk/toolchains/llvm/prebuilt/$host/bin"
if [ ! -d "$bin" ]; then
  echo "Install the NDK first: sdkmanager --install 'ndk;$ndk'" >&2
  exit 1
fi
# The server gives the licences of all that is in the app: they go in with its pages.
(cd "$root/android" && ./gradlew --quiet :app:licencePoms)
(cd "$root/server" && go run ./cmd/licences -version "$version" -android "$root/android/app/build/licence-poms")
export CGO_ENABLED=1 GOOS=android
build() { # ABI, GOARCH, clang's name for it
  out="$root/android/app/src/main/jniLibs/$1"
  mkdir -p "$out"
  (cd "$root/server" && GOARCH=$2 CC="$bin/$3-linux-android29-clang$ext" \
    go build -trimpath -ldflags "-s -w -X main.version=$version" -o "$out/libcloudbank.so" ./cmd/cloudbank)
}
build arm64-v8a arm64 aarch64
build x86_64 amd64 x86_64

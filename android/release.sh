#!/usr/bin/env bash
# Makes the app that people get. RELEASING.md says how a release uses this.
#   release.sh build vX.Y.Z [N]   the pages, the server and the app, not signed. N is the rebuild, see version.sh
#   release.sh sign vX.Y.Z [N]    signs and checks what build made, and puts it in out/release
# sign takes the key from the variables below, and signs only when signing-cert.sha256 names that key. With DRY_RUN=true it makes a key of its own instead, and
# deletes what it signed with it: a phone with that app could never update to the real one.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
numbers=$(bash "$root/android/version.sh" "${2:-}" "${3:-0}")
read -r version code <<< "$numbers"

build() {
  (cd "$root/web" && npm ci && npm run build)
  bash "$root/android/build-server.sh" "$version"
  (cd "$root/android" && ./gradlew :app:assembleRealRelease :app:bundleRealRelease \
    "-PappVersionName=$version" "-PappVersionCode=$code")
}

fail() {
  echo "$*" >&2
  exit 1
}

sign() {
  local jdk="$JAVA_HOME/bin" tools out="$root/android/out/release" made="$root/android/app/build/outputs" bat='' name missing='' cert
  tools=$ANDROID_HOME/build-tools/$(sed -n 's/^ *buildToolsVersion = "\(.*\)".*/\1/p' "$root/android/app/build.gradle.kts")
  [ -d "${tools%/}" ] && [ "${tools##*/}" ] || fail "Install the build tools first: $tools"
  case "$(uname -s)" in Linux | Darwin) ;; *) bat=.bat ;; esac
  local apk="$out/cloudbank-$version.apk" aab="$out/cloudbank-$version.aab"
  rm -rf "$out"
  mkdir -p "$out"

  umask 077
  keys=$(mktemp -d)
  trap 'rm -rf "$keys"' EXIT
  if [ "${DRY_RUN:-}" = true ]; then
    trap 'rm -rf "$keys" "$root/android/out/release"' EXIT
    ANDROID_KEYSTORE_PASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
    export ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_PASSWORD=$ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS=dry-run
    "$jdk/keytool" -genkeypair -keystore "$keys/dry-run" -storetype PKCS12 -storepass:env ANDROID_KEYSTORE_PASSWORD \
      -alias "$ANDROID_KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 1 -dname "CN=Dry run"
    ANDROID_KEYSTORE_BASE64=$(base64 < "$keys/dry-run")
  fi
  for name in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
    [ -n "${!name:-}" ] || missing+=" $name"
  done
  [ -z "$missing" ] || fail "Nothing was signed. These secrets are missing:$missing"

  printf %s "$ANDROID_KEYSTORE_BASE64" | base64 -di > "$keys/key"
  cert=$("$jdk/keytool" -exportcert -keystore "$keys/key" -storepass:env ANDROID_KEYSTORE_PASSWORD \
    -alias "$ANDROID_KEY_ALIAS" | sha256sum | cut -c 1-64) ||
    fail "The key does not open: is it whole, and are its password and alias right?"
  if [ "${DRY_RUN:-}" != true ]; then
    local file="$root/android/signing-cert.sha256" expected=''
    [ ! -f "$file" ] || expected=$(< "$file")
    [[ "$expected" =~ ^[0-9a-f]{64}$ ]] ||
      fail "Nothing was signed. android/signing-cert.sha256 has to be the fingerprint of the key: see RELEASING.md."
    [ "$cert" = "$expected" ] ||
      fail "Nothing was signed. This is not the key of android/signing-cert.sha256: its fingerprint is $cert."
  fi
  "$tools/apksigner$bat" sign --ks "$keys/key" --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
    --ks-key-alias "$ANDROID_KEY_ALIAS" --key-pass env:ANDROID_KEY_PASSWORD \
    --v4-signing-enabled false --out "$apk" "$made/apk/real/release/app-real-release-unsigned.apk"
  "$jdk/jarsigner" -keystore "$keys/key" -storepass:env ANDROID_KEYSTORE_PASSWORD -keypass:env ANDROID_KEY_PASSWORD \
    -signedjar "$aab" "$made/bundle/realRelease/app-real-release.aab" "$ANDROID_KEY_ALIAS" > /dev/null
  rm -rf "$keys"

  # Both have the signature of that key.
  "$tools/apksigner$bat" verify --print-certs "$apk" | grep -F "certificate SHA-256 digest: $cert" ||
    fail "The APK does not have the signature of the key."
  "$jdk/jarsigner" -J-Duser.language=en -verify "$aab" | grep -F "jar verified." || fail "The bundle is not signed."
  "$jdk/keytool" -printcert -jarfile "$aab" | tr -d ':' | grep -iF "$cert" > /dev/null ||
    fail "The bundle does not have the signature of the key."
  # Both are this app in this version.
  "$tools/zipalign" -c -P 16 4 "$apk" || fail "The APK is not aligned."
  "$tools/aapt2" dump badging "$apk" |
    grep -F "package: name='io.github.easly1989.cloudbank' versionCode='$code' versionName='$version' " ||
    fail "The APK is not io.github.easly1989.cloudbank $version ($code)."
  for name in io.github.easly1989.cloudbank "$version" "$code"; do # no tool here reads a bundle's manifest
    unzip -p "$aab" base/manifest/AndroidManifest.xml | grep -acF "$name" > /dev/null || fail "The bundle is not $name."
  done
  (cd "$out" && sha256sum -- *.apk *.aab | tee "cloudbank-$version.sha256")
}

case "${1:-}" in
  build) build ;;
  sign) sign ;;
  *) fail "release.sh build|sign vX.Y.Z [N]" ;;
esac

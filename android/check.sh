#!/usr/bin/env bash
# Starts the app on a running emulator, in the "on this phone" mode, and
# measures the server inside it through a forwarded port.
set -euo pipefail
cd "$(dirname "$0")"
pkg=io.github.easly1989.cloudbank.proto
activity=$pkg/io.github.easly1989.cloudbank.MainActivity
mkdir -p out
trap 'adb logcat -d -s cloudbank AndroidRuntime > out/log.txt || true' EXIT

adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -W -n "$activity"
sleep 3
adb exec-out screencap -p > out/1-choose.png

# Choose "on this phone" the way the button does.
adb shell am force-stop $pkg
echo '<map><string name="server"></string></map>' |
  adb shell "run-as $pkg sh -c 'mkdir -p shared_prefs && cat > shared_prefs/app.xml'"

start() {
  adb logcat -c
  adb shell am start -W -n "$activity" | grep TotalTime
  for _ in $(seq 60); do
    if adb logcat -d -s cloudbank | grep -q "ready in"; then
      adb logcat -d -s cloudbank | grep -o "ready in .*"
      return
    fi
    sleep 1
  done
  adb logcat -d | tail -n 80
  echo "the server did not start"
  exit 1
}
echo "== first start (creates the database)"
start
port=$(adb shell "run-as $pkg cat shared_prefs/app.xml" | grep -o 'name="port" value="[0-9]*"' | grep -o '[0-9]\+')
adb forward tcp:18080 tcp:"$port"
sleep 5
adb exec-out screencap -p > out/2-first-page.png

echo "== data and timings"
python3 - <<'PY'
import http.cookiejar, json, time, urllib.error, urllib.request

base = "http://127.0.0.1:18080/api/v1"
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def call(method, path, body=None):
    req = urllib.request.Request(base + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest"})
    with opener.open(req) as r:
        raw = r.read()
    return json.loads(raw) if raw else None

call("POST", "/setup", {"username": "test", "email": "test@example.com", "password": "emulator-only-1"})
wallet = call("POST", "/wallets", {"title": "Phone", "baseCurrency": "EUR"})["id"]
account = call("POST", f"/wallets/{wallet}/accounts", {"name": "Bank", "type": "bank"})["id"]
n = 2000
began = time.time()
for i in range(n):
    call("POST", f"/wallets/{wallet}/transactions",
         {"accountId": account, "date": f"2026-{i % 12 + 1:02d}-{i % 28 + 1:02d}", "amount": -100 - i, "memo": f"Row {i}"})
print(f"{n} transactions added one by one: {(time.time() - began) * 1000 / n:.1f} ms each")
for path in (f"/wallets/{wallet}/accounts", f"/wallets/{wallet}/transactions/register?accountId={account}&limit=200",
             f"/wallets/{wallet}/transactions/register?accountId={account}"):
    times = []
    for _ in range(10):
        began = time.time()
        try:
            call("GET", path)
        except urllib.error.HTTPError as e:
            print(path, e.code)
            break
        times.append((time.time() - began) * 1000)
    if times:
        print(f"GET {path}: {sorted(times)[len(times) // 2]:.0f} ms")
PY

echo "== second start, data still there"
adb shell am force-stop $pkg
start
sleep 5
adb exec-out screencap -p > out/3-after-restart.png
curl -sf http://127.0.0.1:18080/healthz && echo " healthy"
adb shell dumpsys meminfo $pkg | grep -E "TOTAL PSS|TOTAL:" | head -n1
adb shell "ps -A -o RSS,NAME" | grep -E "libcloudbank|cloudbank.proto" || true

echo "== a server opens in the browser, inside the app"
adb shell am force-stop $pkg
echo '<map><string name="server">https://easly1989.github.io/cloudbank/</string></map>' |
  adb shell "run-as $pkg sh -c 'cat > shared_prefs/app.xml'"
adb shell am start -W -n "$activity"
sleep 12
adb exec-out screencap -p > out/4-server.png
adb shell dumpsys activity activities | grep -E "topResumedActivity|ResumedActivity" | head -n 2

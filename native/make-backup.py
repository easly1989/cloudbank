"""Makes a phone's backup with made-up rows, to measure two apps with the same data.

    python make-backup.py SERVER NEW_FOLDER [ROWS]

SERVER is the phone's server for this computer, from server/:
    CGO_ENABLED=1 go build -tags phone -o cloudbank-phone ./cmd/cloudbank
NEW_FOLDER gets its data; the file to restore in both apps is NEW_FOLDER/backup/cloudbank.zip.
"""
import base64, datetime, json, os, random, secrets, subprocess, sys, urllib.request

server, folder = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
rows = int(sys.argv[3]) if len(sys.argv) > 3 else 57_000
os.makedirs(folder)  # never into data that is there
secret = secrets.token_urlsafe(32)
process = subprocess.Popen([server], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env={
    **os.environ, "CB_ADDR": "127.0.0.1:0", "CB_DATA_DIR": folder, "CB_APP_SECRET": secret, "TMPDIR": folder, "TZ": "Europe/Rome",
    "CB_SECRET_KEY": base64.b64encode(secrets.token_bytes(32)).decode(),
})
url = process.stdout.readline().split()[1]


def send(method, path, body=None):
    request = urllib.request.Request(url + "/api/v1" + path, method=method, data=json.dumps(body or {}).encode(), headers={
        "Cookie": "cb_app=" + secret, "X-Requested-With": "CloudBank", "Content-Type": "application/json"})
    with urllib.request.urlopen(request) as answer:
        text = answer.read()
    return json.loads(text) if text else None


send("POST", "/app/start")
send("PATCH", "/auth/me", {"preferences": {"tutorialSeen": True, "tourOffers": False}})
wallet = send("POST", "/wallets", {"title": "Made up", "baseCurrency": "EUR"})["id"]
account = send("POST", f"/wallets/{wallet}/accounts", {"name": "Everyday", "type": "bank"})["id"]

pick = random.Random(1)
words = "market train lunch rent phone doctor books garden cinema coffee repair gift holiday school power water".split()
payees = [f"{pick.choice(words).title()} {pick.choice(words)} {n}" for n in range(400)]
categories = [word.title() for word in words]
today = datetime.date.today()
made = []
for n in range(rows):
    amount = pick.randint(100_000, 300_000) if n % 40 == 0 else -pick.randint(100, 9_000)
    made.append({
        "date": str(today - datetime.timedelta(days=(rows - n) * 5475 // rows)), "amount": amount, "payee": pick.choice(payees),
        "category": pick.choice(categories), "memo": " ".join(pick.choices(words, k=pick.randint(0, 6))), "status": 2 if n < rows * 0.95 else pick.randint(0, 1),
        "tags": [pick.choice(words)] if n % 9 == 0 else [],
    })
for start in range(0, rows, 3000):  # a request has at most 1 MB
    send("POST", f"/wallets/{wallet}/import/commit", {"accountId": account, "rows": made[start:start + 3000]})
print(send("POST", "/app/backup"))
process.stdin.close()  # the way the app stops it
process.wait()

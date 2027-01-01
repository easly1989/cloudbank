# Backups, upgrades and restoring

Everything CloudBank keeps lives in its data directory, `/data` in the
container:

- `cloudbank.db`: the SQLite database. It holds every wallet, person and
  setting.
- `attachments/`: the files attached to transactions.
- `backups/`: the copies [scheduled backups](#scheduled-backups) made, if any.

One thing lives outside it: `CB_SECRET_KEY`, if you set it. It encrypts bank
credentials, AI keys and two-factor secrets in the database. A database restored
without the same key loses those secrets, and they have to be set up again.
**Keep a copy of the key somewhere safe, apart from the backups.**

## Three kinds of backup

| | Full database | Wallet backup | Copy of `/data` |
| --- | --- | --- | --- |
| **Where** | Settings → Backup & maintenance, or Settings → Administration → **Full database backup** (administrators) | Settings → Backup & maintenance, or Settings → Wallet → Backup & integrity → **Download backup** | Outside CloudBank, see below |
| **Holds** | Every wallet, person and setting | One wallet | Everything |
| **Attachments** | No | Yes | Yes |
| **Needs the app stopped** | No | No | Yes |
| **On a schedule** | Yes, kept in `/data/backups/db/` | Yes, kept in `/data/backups/wallets/` | With a job of your own |
| **Restores** | The whole server, as it was | A new wallet next to the others | The whole server, as it was |

### Full database

- **What it is:** a consistent snapshot of the whole database, taken while
  CloudBank runs. The file is named after the moment it was taken, such as
  `cloudbank-20260928-101500.db`.
- **What it leaves out:** attachments. If you attach receipts to transactions,
  copy `attachments/` as well, or use a copy of `/data` instead.

### Wallet backup

- **What it is:** one wallet in a single JSON file. It includes:
  - currencies, accounts and their valuations;
  - payees, categories and tags;
  - transactions with their splits, transfers, attachments and bank references;
  - templates, schedules, rules, budgets and goals;
  - vehicles, and which transactions belong to each. Backups taken with
    3.5.1 or earlier lack them.
- **What it leaves out:**
  - bank connections, which you connect again;
  - what you answered on Review and in the integrity check, such as "It's fine";
  - the people, their preferences, two-factor, passkeys, linked phones and API tokens.
- **Restoring:** see [One wallet, from a wallet backup](#one-wallet-from-a-wallet-backup).
  Files up to 256 MiB are accepted. Behind nginx, raise its upload limit first
  ([the reverse-proxy guide](reverse-proxy.md)).

**Export .xhb**, next to it, writes the wallet as a HomeBank file. It is your
way back to HomeBank, not a backup: HomeBank has no place for what only
CloudBank keeps, such as goals and attachments.

### Scheduled backups

**Settings → Backup & maintenance** can take both backups above by itself,
daily or weekly:

- **The full database**, set by an administrator. The copies go to
  `/data/backups/db/`, named like the download, such as
  `cloudbank-20260928-101500.db`.
- **A wallet backup**, set by the wallet's owner for that wallet. The copies go
  to a folder of its own under `/data/backups/wallets/`, named after the wallet's
  number and the time it was created: `3-20260104-183000/`, say, with
  `wallet-3-20260928-101500.json` in it. They stay when the wallet is deleted: copy
  one off the server and choose it under **Restore** to bring the wallet back.

After each new copy, CloudBank keeps the newest few, 7 unless you choose
another number from 1 to 90, and deletes the older ones. The same page lists the
copies kept, to download or delete. A copy is written under a temporary name and
renamed when it is complete, so a listed copy is never half written. Times in
the names are UTC.

CloudBank looks for a backup that is due every 5 minutes (`CB_BACKUP_INTERVAL`,
`0` turns scheduled backups off), so the first copy is made a few minutes after
you turn a schedule on, and the next one a day or a week later. If a copy fails,
or CloudBank stops in the middle of one, the page says why, the copies already
kept stay, and it is tried again an hour later. The full error is in the
server's log.

A wallet whose backup would be larger than 256 MiB is not copied, because a
restore would refuse the file: use the full database and a copy of
`attachments/` for it.

**These copies are on the same disk as the database.** They help after a
mistake, such as a wrong import or a deleted wallet, but a broken disk or a lost
server takes them along with the database. They do not replace a copy of `/data`
kept on another machine: since they live in `/data`, that copy carries them too.
Remove the folder of a deleted wallet's backups by hand once you no longer need
it. The demo has no scheduled backups.

### A copy of `/data`

The most complete backup, and the only one you can automate outside the app.
Stop CloudBank while you copy: a SQLite database copied while it is being
written can come out inconsistent. With the
[Quick start](../README.md#quick-start)'s `docker-compose.yml`, run this from
the directory you want the backup in:

```bash
docker compose stop cloudbank
docker run --rm --volumes-from cloudbank -v "$PWD:/backup" alpine tar czf "/backup/cloudbank-$(date +%F).tar.gz" -C /data .
docker compose start cloudbank
```

CloudBank is down for as long as the copy takes, usually a few seconds.

### On a phone, in the Android app

With the accounts on the phone itself, the app makes one file of everything:
every wallet, setting and attachment. **Settings → App** has it:

- **By itself:** when you leave the app and something has changed. The file goes to
  `Download/CloudBank` on the phone, named after the day, such as
  `CloudBank-2026-12-24.zip`. There is one per day, and the newest seven stay.
  They stay when the app is uninstalled too.
- **Change folder** puts the next ones in a folder you choose, such as one on a
  memory card. The files in the old folder stay there.
- **Send a copy** gives the newest file to an app you pick, such as your mail.
  **A lost phone takes its own backups with it**, so do this now and then: after
  30 days the page asks for another one.
- **Google's copy** is for a new phone, see below.

The file has no password: whoever has it can read your accounts. Apart from
Google's copy, nothing leaves the phone unless you send it. CloudBank never deletes a file that it did not
make, nor one that you renamed or moved: that one is yours. After the app was
installed again it leaves the earlier files alone, and they do not count among
the seven.

#### Google's copy, for a new phone

Android can keep a copy of an app's data in the phone's Google account, and put it
back on a new phone. CloudBank gives it one file: the newest backup. It never
gives it the live data, the app's secret or its settings.

- **When Google gets it.** Android decides, usually at night. The backup must be
  turned on in the phone's settings. CloudBank cannot see whether it is, or whether
  a copy has arrived, so it gives no date. In the phone's settings, under Google's
  backup, you can look.
- **Google gets nothing** while the phone has no screen lock, because only with one
  is the copy encrypted before it leaves; while the newest file is larger than
  25 MB; and while **Automatic backup** is off. **Settings → App** says so. CloudBank
  cannot know what Google then does with an older copy, so send one yourself.
- **On a new phone,** CloudBank finds the file at its first start and shows what is
  in it. **Restore these accounts** puts them back. **Start from scratch** moves
  the file to `Download/CloudBank`, where **I have a backup** finds it. If that fails,
  as on a full phone, CloudBank keeps the file and tries again. Nothing comes back by
  itself, and until you choose, each start asks again. A phone without room for the
  file does not get it.
- **On a phone that has accounts already,** they stay as they are when Android puts
  the file back. It goes to `Download/CloudBank` too, beside your backups.
- **From phone to phone.** When you copy the old phone to the new one directly, the
  same file goes along, and nothing else. This needs no screen lock, but
  **Automatic backup** must be on, and a file larger than 25 MB does not go along.
- **After you started from scratch,** the first backup of the new accounts takes
  the place of the old copy at Google. The old file in `Download/CloudBank` stays.

## A routine that works

- **Regularly:** a copy of `/data`, from a nightly scheduled job, or at least
  the full database each week. A scheduled full-database backup inside
  CloudBank is a good start, as long as something also copies `/data` off the
  machine.
- **Several of them.** Keep a few generations, somewhere other than the machine
  CloudBank runs on.
- **The key.** Keep `CB_SECRET_KEY` safe too, apart from the backups.
- **Once, a test.** Restore a backup onto a spare install, before you need it
  for real.

A wallet backup is handy before a risky change to one wallet, such as a large
import or a rule applied to everything. It is not a replacement for the above.

## Upgrading

**Knowing when.** Once a day CloudBank looks up the latest published version
and, when yours is older, tells admins: a card at the foot of the menu, and the
same news in **Settings → Administration**. Its **How to update** button shows the steps
below. Only the version number is fetched; nothing about you is sent. Turn it
off in **Settings → Administration**, or for the whole server with
`CB_UPDATE_CHECK=false`.

CloudBank does not update itself. Replacing its own container would need
access to the Docker socket, and whoever holds that socket controls the whole
host. If you want updates to happen on their own, a tool outside CloudBank,
such as [Watchtower](https://containrrr.dev/watchtower/), can pull new images
for you.

1. **Read what changed:** the release notes on
   [GitHub](https://github.com/easly1989/cloudbank/releases), or
   [CHANGELOG.md](../CHANGELOG.md).
2. **Back up**, as above.
3. **Pull the new image and restart:**

   ```bash
   docker compose pull
   docker compose up -d
   ```

At startup, CloudBank updates the database to the new version by itself. There
is nothing to run by hand.

**Which image you run** is set by its tag. `:main` is the latest stable release;
`:latest` is the nightly build, which can break. Pin a version, such as
`:v3.5.1`, to upgrade only when you choose. See
[Container images and tag convention](../README.md#container-images-and-tag-convention).

**Going back to an older version is not supported.** The database only moves
forward, and an older CloudBank is not guaranteed to work on a database a newer
one has updated. To go back, restore the backup you took before upgrading,
together with the older image.

## Restoring

### One wallet, from a wallet backup

In **Settings → Wallet → Backup & integrity**, choose the `.json` file
under **Restore**. The restore creates a **new wallet**, and never overwrites an
existing one. If the new wallet replaces an old one, delete the old one
afterwards, under **Delete wallet** at the bottom of the same page.

Afterwards, reconnect the wallet's banks, which the wallet backup does not hold.

### The whole server, from a full database

Put the downloaded file in the current directory, and use its name in the
second command:

```bash
docker compose stop cloudbank
docker run --rm --volumes-from cloudbank -v "$PWD:/backup" alpine sh -c 'rm -f /data/cloudbank.db-wal /data/cloudbank.db-shm && cp /backup/cloudbank-20260928-101500.db /data/cloudbank.db && chown 65532:65532 /data/cloudbank.db'
docker compose start cloudbank
```

- `rm` removes the old database's pending changes, which would otherwise be
  replayed on top of the snapshot.
- `chown` gives the file to the user CloudBank runs as.

Everything goes back to the moment of the snapshot: every wallet, person and
setting. The `backups/` folder stays in place, with the copies made since. The
copies of a wallet the restore took away stay in their folder, where no page
lists them. If the snapshot is a scheduled copy, **Backup & maintenance** says
that the last database backup did not finish, until the next one is made: the
copy was taken while that backup was running.

A phone unlinked after the snapshot is linked again. Everyone who linked phones
should look at **Settings › Account › Linked phones** and unlink again those
they had removed. The next time a phone that had synced after the snapshot
reaches the server, it takes a new copy of everything. A phone linked after the
snapshot is unknown to the server: it stops syncing, keeps the copy it has, and
must be linked again.

### The whole server, from a copy of `/data`

```bash
docker compose stop cloudbank
docker run --rm --volumes-from cloudbank -v "$PWD:/backup" alpine sh -c 'rm -rf /data/* && tar xzf /backup/cloudbank-2026-09-28.tar.gz -C /data && chown -R 65532:65532 /data'
docker compose start cloudbank
```

Linked phones come back as they were, as with a full database: check them too.

### Moving to another machine

Copy `/data` as above, restore it on the new machine, and give the new install
the same `CB_SECRET_KEY`.

## Checking the data

**Settings → Wallet → Backup & integrity → Run check** looks through
the current wallet for anything inconsistent: split transactions whose lines
do not add up, transfer legs with no other side, amounts whose sign disagrees
with their category, and reconciled transactions dated in the future.

Under each problem it lists the transactions that have it, with date, account,
payee, category and amount; each one opens in the register. Tick some, or
**Select all**, then:

- **Invert sign** or **Move to category** (sign disagrees with the category);
- **It's fine**, for any problem: the transaction is no longer reported for it,
  a refund in an expense category say. The check says how many are set aside;
  **Show set aside** lists them, and **Bring back** reports them again;
- **Fix** (reconciled in the future): downgrades them all to cleared, except the
  ones set aside.

**Invert sign**, **Move to category** and **Fix** ask first when they change
reconciled transactions, and say how many.

The check runs again after each of these. Each list shows the newest 200.

An administrator can check every wallet at once, under **Settings → Backup &
maintenance → Integrity check of every wallet**. It says how many issues each
wallet has; **Open** goes to that wallet's own check, for the details and the
fixes, in the wallets you are a member of.

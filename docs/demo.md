# The live demo

**<https://p01--cloudbank--7dcjw6mlmtky.code.run/>**

The demo is there so you can decide whether to run CloudBank yourself without
installing anything first. It is a real CloudBank with made-up data. It forgets
you on purpose, so read the next few lines before you type anything you care
about into it.

## What you get

- **One button, no sign-up.** **Start the demo** makes an account on the spot:
  no username, email or password. You are signed straight in.
- **A year of made-up money.** A wallet called _Demo wallet_ with a checking
  account, savings, a credit card and cash, and a year of transactions: salary,
  rent, bills, groceries, a summer holiday, transfers between the accounts.
  A few tags run through them: the car's fuel, work lunches to claim back,
  Christmas presents, and the bills of a home office.
  Budgets (six on spending, one on the salary coming in), bills, scheduled
  transactions and savings goals are set up already, so the dashboard, the reports and the schedules calendar have
  something to show. The goals come in every state: two under way, one reached
  and waiting to be closed, and two in the history (one reached, one given up on). Three templates for quick entry (the weekly shop, a coffee,
  a tank of fuel) are ready in the entry sheet's **⋯** menu.
  Two vehicles: a family car, whose fuel payments carry the odometer and the
  litres in their memos, so the Vehicles page and the Vehicle report have a
  year to show; and a scooter with nothing linked, to show how a vehicle starts.
- **Your own copy.** Nobody else sees your account, and you can change anything:
  add, edit and delete transactions, rearrange the dashboard, import a file.
- **Your language.** The data comes in English or Italian, from your browser's
  language.

## What is switched off, and why

These are not bugs, so please don't report them as bugs:

- **Bank sync talks to a pretend bank.** The demo reaches no real bank. Connect
  _Demo Bank_ in Settings → Connections → Bank sync and each sync makes up a few days of card
  payments, which then run through reconciliation and the Review page like the
  real thing. SimpleFIN, Enable Banking and Pluggy are not offered.
- **No attachments, no AI, no bank mails, no notifications outside the bell, no
  API tokens, no linked phones, no two-factor sign-in, no passkeys and no SSO.** Each of these needs something
  a throwaway account should not have: stored files, your API key, your mailbox,
  a device, an address to write to or an identity provider.
- **No restore, no administration, no backups kept on the server.** You can
  download a backup or an `.xhb` export of your demo wallet, but not restore one.
  Settings has no Administration section, no AI section and no Backup &
  maintenance section, and there is no admin account.
- **Limits.** At most 3 wallets, 5,000 transactions and 1 MB per upload. Going
  past one says so ("That is as much as the demo allows").
- **Getting in can be refused.** When too many demos are running, or several
  have been started from your address in the last hour, the front door asks you
  to try again later.

## When it forgets you

Your account and everything in it are deleted:

- **after 2 hours without use**,
- **every night at 03:00 UTC**, and
- **whenever the demo is updated**: with every CloudBank release, and now and
  then in between, at any time of day.

There is no way to keep a demo account, and no warning before one of these
happens. The front door says so before you get in. After that, a one-line band
at the top of every page says the data is made up, and its **What's different
here?** link (an **i** on a phone) opens a notice with all of the above.

## Next: run it for real

If you like what you see, CloudBank is one container and a volume. The
[quick start](../README.md#quick-start) gets you running in a couple of
minutes, and [Migrating from HomeBank](migrate-from-homebank.md) brings your
existing file over.

The demo itself is the `:demo` image, rebuilt with every release, so it runs the
latest version. It is a different build from the one you would install; see [Container images](../README.md#container-images-and-tag-convention)
before running it anywhere.

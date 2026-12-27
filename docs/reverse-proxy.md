# Running CloudBank behind a reverse proxy (HTTPS)

CloudBank serves plain HTTP on port `8080`. For anything beyond a trusted LAN you
should terminate TLS in front of it with a reverse proxy. CloudBank's session
cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` **by default** — so when a
proxy terminates HTTPS, keep the default (`CB_SECURE_COOKIES=true`). Only set
`CB_SECURE_COOKIES=false` for a plain-HTTP install with no TLS at all.

The app needs nothing special from the proxy: forward all paths to `8080`, pass
the usual headers, and allow the response body to stream (file downloads and the
hot backup can be large).

## Caddy

Caddy gets you automatic Let's Encrypt certificates with no extra config:

```caddyfile
finance.example.com {
    reverse_proxy cloudbank:8080
}
```

## Nginx

```nginx
server {
    listen 443 ssl;
    server_name finance.example.com;

    ssl_certificate     /etc/letsencrypt/live/finance.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/finance.example.com/privkey.pem;

    # Backups and the database snapshot can be large; don't cap the body.
    client_max_body_size 0;

    location / {
        proxy_pass http://cloudbank:8080;
        # With HTTP/1.0, nginx's old default, CloudBank makes a backup in memory first.
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Traefik (compose labels)

```yaml
services:
  cloudbank:
    image: ghcr.io/easly1989/cloudbank:main
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.cloudbank.rule=Host(`finance.example.com`)"
      - "traefik.http.routers.cloudbank.entrypoints=websecure"
      - "traefik.http.routers.cloudbank.tls.certresolver=le"
      - "traefik.http.services.cloudbank.loadbalancer.server.port=8080"
    volumes:
      - cloudbank-data:/data
    # Keep CB_SECURE_COOKIES at its default (true) — Traefik terminates TLS.

volumes:
  cloudbank-data:
```

## A sign-in proxy and the Android app

With a sign-in proxy in front (Authelia, Authentik and similar), let
`/api/v1/app-sync/` through without its sign-in. A linked phone syncs there on
its own for months and cannot answer a login page. In Authelia:

```yaml
access_control:
  rules:
    - domain: finance.example.com
      resources: ['^/api/v1/app-sync/']
      policy: bypass
```

This is safe because CloudBank checks every request there itself. It takes only
the credential of a phone you linked, which opens nothing else and stops working
as soon as you unlink the phone in Settings › Account. With it the phone gets a
copy of its user's own wallets, with everything typed in them, account numbers
and notes included. The changes its user made in the app come back the same way,
with that user's permissions of the moment: only what the app may do offline, so
no bank, mail, notification or administration setting, and no deleted wallet. Of
the other people in those wallets it gets the name, the
number CloudBank knows them by, their role, and which transactions they entered.
No password, key or bank access is ever in it. The one call without a
credential exchanges the one-time code of a phone you have just confirmed: the
code lasts two minutes, works once and only for the app that asked. Wrong codes
are limited to 30 a minute per address, which behind a proxy is 30 a minute for
everyone together; they never stop a right one.

If your proxy limits the size of a request, allow 16 MB under that path: photos
of receipts taken offline are in there.

Let nothing else through for the app. The page where you confirm a phone,
`/link-phone`, stays behind the proxy: you sign in to it in the phone's browser.

Two things do not stop a linked phone:

- **Disabling the person in the sign-in proxy.** The phone no longer passes
  through it, so disable them in CloudBank too, under Settings › Administration.
  That is also how an administrator stops someone else's phones: only their
  owner can unlink them. A stopped phone keeps its copy.
- **Changing the password.** It signs out the browsers, not the phones. Unlink a
  lost phone under Settings › Account.

## Health checks

The proxy (or your orchestrator) can probe `GET /healthz`, which returns
`{"status":"ok"}` and `200` when the database is reachable. This endpoint is
unauthenticated.

## Notes

- CloudBank does not need a sub-path; host it at the domain root.
- WebSocket upgrades are not required.
- If you put it on a sub-domain, that's all CloudBank needs — it has no
  hard-coded base URL.
- **Failed sign-ins are counted per address and username**, and the address is
  the TCP peer: CloudBank deliberately ignores `X-Forwarded-For`, which a client
  can forge. Behind a proxy every visitor shares the proxy's address, so ten
  wrong passwords for one username within 15 minutes block that username for
  everyone until the window passes. Successful sign-ins are never counted.
  A passkey's signature cannot be guessed, so failed passkey sign-ins are not
  counted; what is limited is the sign-in challenges, 30 a minute per address,
  which behind a proxy is 30 a minute for everyone together.
- **Passkeys belong to the name CloudBank is reached at.** A passkey made at
  `cloudbank.example.com` signs in only there; a new domain needs new passkeys,
  and an address by IP offers none. The browser offers them only in a secure
  context, like the installable app below.
- **Serving over HTTPS is what makes the installable PWA work.** The web manifest
  and service worker are already inside the image, but browsers only register the
  service worker (offline app shell, opt-in web-push reminders) and offer
  **Install** in a **secure context** — i.e. HTTPS (plain `http://localhost` is the
  only exception). Behind TLS as above it just works; over plain HTTP the browser
  will not offer to install the app. Keep `CB_SECURE_COOKIES` at its default
  (`true`) when there is TLS in front. With a sign-in proxy in front (Authelia,
  Authentik), sign in to it in the browser first, then install.

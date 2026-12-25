# Production

One Hetzner CCX VPS. Nakama and Postgres run in Docker Compose. Caddy runs on the host and terminates TLS. Cloudflare proxies the public names (orange cloud).

Caddy is a host service, and Compose publishes Nakama only on `127.0.0.1:7350`, because that is the upstream the edge proxies. The apex and `play.<domain>` both reverse-proxy `/v2/*` and `/ws` there, and `/ws` is upgraded as a WebSocket. Pages stay on the host that served them. Host Caddy is also covered by ufw. A container that publishes 80 or 443 would accept those ports in Docker's iptables chain, which ufw does not control.

Nothing in this folder calls Hetzner or Cloudflare. It does not contain passwords, tokens, or certificates.

## What Ken provides

Accounts:

- A domain, and the registrar login if the nameservers still need to move to Cloudflare.
- A Hetzner Cloud account, an SSH public key added to that project, and a CCX server. Start with a **CCX23** (4 dedicated vCPUs, 16 GB RAM) and at least 80 GB of disk. A CCX13 (2 dedicated vCPUs, 8 GB RAM) is enough to boot the stack and run the 10-player check. Pick the region closest to the players. Image: Ubuntu 24.04.
- A Cloudflare account with the domain added as a zone.

A Cloudflare API token is not used. DNS, SSL, and cache rules are dashboard steps below. If you later automate them, a token scoped to this zone needs Zone Read, DNS Edit, Cache Rules Edit, and Zone Settings Edit. Do not put that token on the VPS.

Files and secrets, created by you and kept out of git:

- `deploy/.env`, mode `600`, copied from [`.env.example`](.env.example). Generate each secret with `openssl rand -hex 32`. The checker rejects the dev values (`defaultkey`, `localdb`, `localhttpkey`, and the rest of that list).
- The Cloudflare origin certificate and its private key, installed on the VPS as `/etc/caddy/certs/origin.pem` and `/etc/caddy/certs/origin.key`.
- Optional: `SSH_ALLOW_CIDR` (your IP as a `/32`) and `BACKUP_RSYNC_TARGET` (a host that already accepts this VPS's root SSH key).

`NAKAMA_SERVER_KEY` is the only Nakama value that belongs in a client. Inject it at build time from CI secrets or an uncommitted `.env.production`. Leave `serverUrl` unset. Production pages call `/v2` and `/ws` on the host that served them. `serverUrl` is for dev, mock, and QA only.

`NAKAMA_HTTP_KEY`, the console password, and the console signing key stay on the server. They must not appear in a client bundle. `TICKET_HMAC_KEY`, `RECOVERY_PEPPER`, the session keys, and `POSTGRES_PASSWORD` stay on the server too.

`deploy/scripts/check-dist-secrets.sh` reads the dist before a publish. It fails if any file contains a dev credential literal (`defaultkey`, `localhttpkey`, `localdb`, and the rest of that list), a PEM or OpenSSH private key, the live HTTP key, console password, or console signing key, or the SDK's mock hub (`MOCK_HUB`), which is for tests only. The login field name `password` is not one of those literals. `--defaults-only` is the CI scan, which has no `deploy/.env` and still refuses the credential literals and private keys. A bundle that still has the dev server key does not ship.

H5 readiness for Coop is `docs/two-game-release.md`. That document does not deploy, buy a server, or turn a public flag on. `GAME_COOP_*` in `.env` is the SharedArrayBuffer header for one game, not those flags.

Builds you produce elsewhere and copy to the VPS:

- Hub: the complete Vite `dist` directory (`hub/index.html`, `realm/<id>/index.html`, `realm-pages.txt`, and `assets/`).
- One directory per game, with `index.html` at its root. Asset URLs have to resolve under `/<game-id>/`. A relative base (`./`) does that. An absolute base has to be `/<game-id>/`.

<!-- >>> games (npm run registry) -->
| Public URL | Directory | Nakama game id in this repo |
| --- | --- | --- |
| `https://play.<domain>/hpos10i/` | `/srv/play/hpos10i/current` | `hpos10i` |
| `https://play.<domain>/nobu/` | `/srv/play/nobu/current` | `nobu` |
| `https://play.<domain>/peoples-bitcoin/` | `/srv/play/peoples-bitcoin/current` | `peoples-bitcoin` |
| `https://play.<domain>/sproto-duel/` | `/srv/play/sproto-duel/current` | `sproto` |
| `https://play.<domain>/sproto-fighter/` | `/srv/play/sproto-fighter/current` | `sproto-fighter` |
| `https://play.<domain>/sproto-arcade/` | `/srv/play/sproto-arcade/current` | `sproto-arcade` |
| `https://play.<domain>/sproto-coop-battle/` | `/srv/play/sproto-coop-battle/current` | `sproto-coop-battle` |
| `https://play.<domain>/sproto-open-world/` | `/srv/play/sproto-open-world/current` | `sproto-open-world` |
| `https://play.<domain>/sproto-racer/` | `/srv/play/sproto-racer/current` | `sproto-racer` |
<!-- <<< games -->

Sproto Duel's public path is `sproto-duel`. The game id stored by Nakama in this repo is `sproto`. Portal URLs in `apps/hub/src/config.ts` still point at `/play/<id>/` on the hub origin. Point them at `https://play.<domain>/<path>/` when you build the hub for production. HPOS10I's web build includes a file of about 37.7 MiB. The cache notes below are written for that file.

## Layout

```
deploy/compose.yml                 Nakama + Postgres
deploy/Caddyfile                   host Caddy
deploy/nakama/config.yml           template, secrets substituted at start
deploy/nakama/render-config.sh
deploy/cloud-init.yaml             optional Hetzner user data
deploy/scripts/bootstrap.sh        packages, firewall, docker, caddy, first start
deploy/scripts/install-caddy.sh    Caddyfile, cert paths, reload
deploy/scripts/cloudflare-ufw.sh   80/443 from Cloudflare ranges only
deploy/scripts/deploy-hub.sh
deploy/scripts/deploy-game.sh
deploy/scripts/deploy-server.sh    zero-kill Nakama upgrade (see Upgrades)
deploy/scripts/check-dist-secrets.sh
deploy/scripts/backup-postgres.sh
deploy/scripts/restore-postgres.sh   load a dump into a new database, then swap it in
deploy/scripts/check-env.sh
deploy/scripts/godmode.sh          owner godmode for The People's Bitcoin Tickets
deploy/systemd/metaverse-mail.service  password reset mail; no script installs it (see Password reset mail)
deploy/mail.env.example            its settings
deploy/systemd/metaverse-check.service  checks finished matches; no script installs it (see Checking results)
deploy/check.env.example           its settings
```

On the server:

```
/opt/metaverse                      git checkout
/srv/hub/releases/<stamp>/          hub dist
/srv/hub/current                    symlink to the live release
/srv/play/<id>/releases/<stamp>/
/srv/play/<id>/current
/srv/play/shared-assets/sproto/current  Sproto Duel rigs and stage packs; no script here fills it
/var/backups/metaverse/             local pg_dump files, mode 600
/etc/caddy/Caddyfile
/etc/caddy/cloudflare-proxies.caddy trusted proxy ranges, rewritten weekly
/etc/caddy/metaverse.env            DOMAIN and the COOP toggles, no secrets
/etc/caddy/certs/origin.pem
/etc/caddy/certs/origin.key         mode 600
/etc/metaverse/mail.env             settings of the mail worker, mode 600; only once a provider exists
/etc/metaverse/check.env            settings of the check worker, mode 600; only once the owner starts it
/var/lib/metaverse-check/<slug>/    the check worker's copies of the games' check files
```

`current` is a relative symlink. A deploy writes a new release directory, precompresses it, then `mv -Tf` the symlink into place. Readers see the old tree or the new tree. The previous three releases stay on disk.

## Bring-up

1. In Cloudflare, add the domain. Create the origin certificate before the server is useful, under SSL/TLS → Origin Server → Create Certificate. Hostnames: `<domain>` and `*.<domain>`. The wildcard does not cover the apex, so both lines have to be there. Save the certificate as `origin.pem` and the key as `origin.key`. 15 years is fine. This certificate is trusted by Cloudflare, not by browsers.

2. Create the Hetzner server. Type CCX, Ubuntu 24.04, your SSH key selected. You can paste [`cloud-init.yaml`](cloud-init.yaml) as user data. That only locks the box down (SSH keys, no password login, inbound deny except port 22, unattended security upgrades, UTC). Docker and Caddy come from bootstrap.

3. SSH to the **public IP**, not to the proxied hostname. Cloudflare does not forward port 22.

   ```bash
   git clone https://github.com/crrreatorrr/metaverse-hub.git /opt/metaverse
   cd /opt/metaverse
   umask 077
   cp deploy/.env.example deploy/.env
   chmod 600 deploy/.env
   ```

   Fill `DOMAIN` and the secrets. `openssl rand -hex 32` once per secret. The client build needs `NAKAMA_SERVER_KEY` from CI secrets or an uncommitted `.env.production`, not from this file's other keys. Leave `serverUrl` unset. Leave every `GAME_COOP_*` at `0` unless that game's build needs `SharedArrayBuffer`. HPOS10I ships with threads off, so it stays `0`.

   ```bash
   install -d -m 755 /etc/caddy/certs
   install -m 644 origin.pem /etc/caddy/certs/origin.pem
   install -m 600 origin.key /etc/caddy/certs/origin.key
   deploy/scripts/bootstrap.sh
   ```

   Bootstrap is safe to re-run. It installs Docker and Caddy from their official apt repositories, builds the Nakama image from `server/Dockerfile` unchanged, and starts Compose when `.env` is valid. The VPS needs outbound HTTPS to Docker Hub, `download.docker.com`, Cloudsmith, Ubuntu, and `https://www.cloudflare.com/ips-v4` (and the v6 list).

4. Point DNS, then open the cache rules in the next section. From your laptop:

   ```bash
   curl -fsS -o /dev/null -w '%{http_code}\n' https://<domain>/hub/
   curl -fsS -o /dev/null -w '%{http_code}\n' https://play.<domain>/hpos10i/
   ```

   Both answer `200` once DNS has propagated. Before a real build is deployed, the body is the placeholder. From the VPS, Nakama's own check is:

   ```bash
   docker compose --project-directory /opt/metaverse/deploy \
     --env-file /opt/metaverse/deploy/.env \
     -f /opt/metaverse/deploy/compose.yml exec nakama /nakama/nakama healthcheck
   ```

   `https://<domain>/v2/` should not be a gateway failure. A 401 or 404 from Nakama means the proxy reached the process.

5. Deploy the hub and each game. Build the hub with `VITE_NAKAMA_SERVER_KEY` set to this server's `NAKAMA_SERVER_KEY`; the build refuses an empty key. On the build machine, before the upload:

   ```bash
   deploy/scripts/check-dist-secrets.sh dist/*   # dist/hub and one dist/<slug> per game
   ```

   `rsync` the complete trees to the VPS, including the hub’s `realm-pages.txt` and every listed realm page, then publish only when authorized. `deploy-hub.sh` and `deploy-game.sh` run the same check again and refuse the swap when it fails.

   ```bash
   /opt/metaverse/deploy/scripts/deploy-hub.sh /tmp/hub-dist
   /opt/metaverse/deploy/scripts/deploy-game.sh <slug> /tmp/<slug>   # once per game, slugs as in the table above
   ```

   Precompression uses `gzip -9` and `brotli -q 11`. The HPOS10I wasm can take a few minutes.

### Game build env

Each game is served at `https://play.<domain>/<slug>/` and returns to `https://<domain>/hub/#from=<id>`. The play host redirects any `/hub…` path to the apex (`redir /hub*` in the Caddyfile), so a build left on the default `/hub/` still reaches the plaza, one redirect later. Set the hub page anyway. Leave the Nakama URL unset: the page then calls `/v2` and `/ws` on its own host, which Caddy proxies. The server key is this server's public `NAKAMA_SERVER_KEY`; without it a build plays offline.

| Game | Base path | Hub page | Nakama URL | Server key |
| --- | --- | --- | --- | --- |
| `hpos10i` | `HPOS_BASE_PATH` unset (`./`) | `HPOS_HUB_URL=https://<domain>/hub/` | none; always same origin | `HPOS_NAKAMA_SERVER_KEY` |
| `nobu` | `VITE_BASE` unset (`/nobu/`) | `VITE_HUB_URL=https://<domain>/hub/` | none; always same origin | `VITE_NAKAMA_SERVER_KEY` |
| `peoples-bitcoin` | `VITE_BASE` unset (`/peoples-bitcoin/`) | `VITE_HUB_URL=https://<domain>/hub/` | none; always same origin | `VITE_NAKAMA_SERVER_KEY` |
| `sproto-duel` | `VITE_BASE` unset (`./`) | `VITE_HUB_URL=https://<domain>/hub/` | `VITE_NAKAMA_URL` unset | `VITE_NAKAMA_SERVER_KEY` |
| `sproto-fighter` | fixed `./` | `VITE_HUB_URL=https://<domain>/hub/` | `VITE_NAKAMA_URL` unset | `VITE_NAKAMA_SERVER_KEY`; also `VITE_ICE_SERVERS` with a TURN server |
| `sproto-arcade` | static, relative | derived from the page host; `SPROTO_ARCADE_HUB_URL` overrides | none; always same origin | `NAKAMA_SERVER_KEY` for `tools/build-web.mjs` |
| `sproto-coop-battle` | static, relative | derived from the page host; `window.SPROTO_COOP_HUB.hubUrl` overrides | none; same origin | `NAKAMA_SERVER_KEY` for `scripts/build.mjs`, which refuses to build without it |
| `sproto-open-world` | fixed `./` | `VITE_HUB_URL=https://<domain>/hub/` | `VITE_NAKAMA_URL` unset | `VITE_NAKAMA_SERVER_KEY` |
| `sproto-racer` | `VITE_BASE` unset (`/sproto-racer/`) | `VITE_HUB_URL=https://<domain>/hub/` | `VITE_NAKAMA_URL` unset | `VITE_NAKAMA_SERVER_KEY` |

Duel, Fighter, Open World and Racer use the page's origin for an unset `VITE_NAKAMA_URL` only from their XREPO-003 fix on. An older build of one of them falls back to `http://127.0.0.1:7350`, the player's own machine: build it with `VITE_NAKAMA_URL=https://play.<domain>`. An older Racer build also needs `VITE_BASE=/sproto-racer/`.

Clock is UTC via `systemd-timesyncd`. Daily caps and session expiry use server time.

## Cloudflare

Proxied records (orange cloud), all aimed at this VPS:

| Name | Type | Value |
| --- | --- | --- |
| `<domain>` | A | VPS IPv4 |
| `<domain>` | AAAA | VPS IPv6, if Hetzner assigned one |
| `play` | A | same IPv4 |
| `play` | AAAA | same IPv6, if you published the apex AAAA |
| `www` | CNAME | `<domain>` |

Leave them proxied. A grey-cloud name would present the origin certificate to the browser, which will not trust it, and ufw would drop the connection unless the client address is in Cloudflare's list. SSH uses the raw IP.

SSL/TLS:

- Encryption mode: **Full (strict)**.
- Always Use HTTPS: on.
- Minimum TLS version: 1.2.
- Edge certificate: Cloudflare's universal certificate. Visitors see that, not the origin certificate.
- Origin certificate: the one installed in `/etc/caddy/certs`.

Caching → Configuration → Browser Cache TTL: **Respect Existing Headers**.

Speed: leave Brotli on. Turn **Rocket Loader** and **Email Obfuscation** off so they do not rewrite the game shell. Network → WebSockets: on (the default).

Cache rules, in this order:

1. **Bypass the API.** If hostname equals `<domain>` or `play.<domain>` and URI Path starts with `/v2` or `/ws`: Bypass cache.
2. **Cache game packs.** If hostname equals `play.<domain>` and (file extension is `wasm` or `pck`, or the path matches a fingerprinted `index.<hash>.wasm`, `.pck`, or `.js`): Eligible for cache, Edge TTL respect origin, Browser TTL respect origin.

`index.html` is `Cache-Control: no-cache`. Cloudflare does not store that. Fingerprinted `index.<hash>.wasm`, `.pck`, and `.js` are `public, max-age=31536000, immutable`. Other game files get five minutes, so an unhashed name cannot sit on the edge for a year.

### Large files

HPOS10I's pack is about **37.7 MiB**. That is a download. Publishing it is `rsync` over SSH to the VPS IP, so Cloudflare's upload cap never sees it.

| Limit | Free / Pro | Business | Enterprise |
| --- | --- | --- | --- |
| Max cacheable object | 512 MB | 512 MB | 5 GB default |
| Max upload (request body) | 100 MB | 200 MB | up to 5 GB |

37.7 MiB is under 512 MB, so the edge can store it. A later pack over the plan limit is not stored: the response is `BYPASS` and every player pulls it from the VPS. `.js` is in Cloudflare's default cached extension list. `.wasm`, `.pck`, and HTML are not, which is why the cache rule exists. Without it, the wasm is an origin hit on every request.

Caddy's `precompressed` serves a sibling `.br` or `.gz` and sets `Content-Type: application/wasm` from the original name. Cloudflare may still recompress toward the browser. The siblings are there so an origin hit does not compress 37.7 MiB on the fly. Do not link to the `.br` or `.gz` URL directly. Caddy would otherwise answer those siblings with `206` and `Content-Range: bytes 0-`, and browsers treat a 206 the client did not ask for as a failed fetch. The file server forces `200` for that case. A real `Range` request still gets `206`. A browser that asks whether its copy is still good gets `304`, or the whole file when it is not.

`/v2` and `/ws` on the apex and on `play.<domain>` both proxy to Nakama on `127.0.0.1:7350`. `/ws` is the WebSocket, including the upgrade. Cloudflare closes a socket that goes idle; a custom idle timeout is an Enterprise setting. Nakama's `ping_period_ms` is 15000 so the connection keeps moving.

## COOP / COEP

Off for every game unless `GAME_COOP_<SLUG>=1` in `deploy/.env`. The names are in `.env.example`. `1` sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on that game only. Then re-run `deploy/scripts/install-caddy.sh`. Turn it on only for a build that needs `SharedArrayBuffer`, and only when that build's assets are same-origin. A cross-origin script or font will fail once COEP is on.

## Firewall

ufw denies inbound, then allows:

- SSH. From `SSH_ALLOW_CIDR` when that is set, otherwise from anywhere. The warning from bootstrap is the prompt to set the CIDR or to do it in Hetzner's firewall instead.
- TCP 80 and 443, only from the ranges at `https://www.cloudflare.com/ips-v4` and `ips-v6`.

`metaverse-cloudflare-ufw.timer` refreshes those ranges weekly. The same run rewrites `/etc/caddy/cloudflare-proxies.caddy` and reloads Caddy. Stock Caddy has no built-in Cloudflare IP module, so that file is a `trusted_proxies static` list. It only changes which address shows up in the logs (`CF-Connecting-IP`). ufw is what actually refuses other clients.

Changing `SSH_ALLOW_CIDR` after the first run is a manual `ufw` edit: bootstrap will not delete a CIDR it added earlier. Deleting the SSH rule while you are connected is safe for the current session; add the new rule before you delete the old one.

Hetzner Cloud Firewall is a second door you configure in the console, same shape: 22 from your IP, 80 and 443 from Cloudflare's ranges, deny the rest. This repo does not call the Hetzner API.

Nakama's console is `127.0.0.1:7351` on the VPS. Postgres is not published. gRPC `7349` is not published.

```bash
ssh -L 7351:127.0.0.1:7351 root@<vps-ip>
```

Then open `http://127.0.0.1:7351` and use `NAKAMA_CONSOLE_USERNAME` / `NAKAMA_CONSOLE_PASSWORD`.

## Backups

`metaverse-backup.timer` runs `deploy/scripts/backup-postgres.sh` daily at 03:17 UTC. The dump is `pg_dump --format=custom` at `/var/backups/metaverse/nakama-<stamp>.dump`, kept for `BACKUP_RETAIN_DAYS` (default 14). A local disk is not a backup. Set `BACKUP_RSYNC_TARGET` when you have a second host.

`deploy/.env` is not in the dump. Keep a copy off the server: without the same `RECOVERY_PEPPER`, players' recovery codes stop working.

Restore, with Nakama stopped so it is not writing. The full runbook, including a lost server, is [`docs/operations/live-state-and-restore.md`](../docs/operations/live-state-and-restore.md).

```bash
cd /opt/metaverse/deploy
scripts/restore-postgres.sh --check /var/backups/metaverse/nakama-<stamp>.dump   # optional: tries the dump, changes nothing
docker compose --env-file .env -f compose.yml stop nakama
scripts/restore-postgres.sh /var/backups/metaverse/nakama-<stamp>.dump
```

The script loads the dump into a new database and renames it into place. The old one is kept as `nakama_before_<another stamp>`. Drop it only after the two sections below: both lists come from it. Do not run `pg_restore --clean` on the live database: over a newer schema it stops part way and mixes new accounts with old wallets.

**Leave Nakama stopped** until the list in the next section is made.

### After a restore: repeat the account deletions

The dump brings back every account that was deleted since it was made, with its email and password. `list-deleted-accounts.sh` finds them. The restore prints the whole command when it ends. Run it **before `start nakama`**: from then on, anybody with the old password can use those accounts again. If Nakama has run already, stop it and make the list now.

```bash
sudo scripts/list-deleted-accounts.sh <the name that the restore printed> <number>
```

- `<number>` is how many accounts were deleted since the dump, so usually 0. Count the ones you deleted in the Nakama console, but not those that joined after the dump: they are not in it. The server also accepts a player's own request, but no page of ours sends one. More than 20 needs `--many` before the name.
- The script changes no database and prints only ids and counts. When the number is right, it writes the ids to `/var/backups/metaverse/deleted.txt`. When it is not, when the script cannot tell for an account, or when anything fails, it says `STOP`, why, and leaves no list. **Delete nobody then until you know every account.** This shows who one is, and `WHERE username = '<name>'` finds one by its name:

  ```bash
  docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c \
    "SELECT id, username, create_time FROM users WHERE id = '<id>'"
  ```
- After two or more restores in a row it asks every replaced database. Run it once, with the name from the last restore, and drop none of them before.
- On a new server after a lost one there is nothing to compare. The script says `STOP`. Start Nakama all the same, and repeat the deletions you know of.
- An account that was deleted by mistake, and that you made the restore for, is on the list too. Count it, and do not delete it.

Then start Nakama:

```bash
docker compose --env-file .env -f compose.yml start nakama
```

To go back to an older image at the same time, run the command under "Rollback" in [Upgrading Nakama](#upgrading-nakama-without-killing-live-matches) instead. It works while Nakama is stopped.

For each id in the file, write the note first, then delete the account in the Nakama console (`127.0.0.1:7351`, Accounts) within a day. The console shows the name: compare it with your own notes. It deletes only Nakama's own rows; the note makes the hourly run remove the rest, at the first portal entry after it is due.

```bash
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c \
  "INSERT INTO game.account_erase (user_id) VALUES ('<id>') ON CONFLICT (user_id) DO UPDATE SET asked_at = now(), erased_at = NULL"
```

A dump from before migration 0091 has no table for the note until a newer image has started on it. If you start an older image on such a dump, delete the accounts in the console all the same, and write the notes as below when a newer image runs.

Accounts deleted in the console without a note, or under an image from before migration 0091, leave their rows in `game.*`. This writes the missing notes:

```bash
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c \
  "INSERT INTO game.account_erase (user_id)
   SELECT t.user_id FROM (SELECT user_id FROM game.account_identity UNION SELECT user_id FROM game.progress_import
     UNION SELECT user_id FROM game.recovery_code UNION SELECT user_id FROM game.item_owned
     UNION SELECT user_id FROM game.score_best UNION SELECT user_id FROM game.ranked_score
     UNION SELECT user_id FROM game.fighter_rating UNION SELECT user_id FROM game.loadout
     UNION SELECT user_id FROM game.social_prefs
     UNION SELECT from_user FROM game.friend_ask UNION SELECT to_user FROM game.friend_ask
     UNION SELECT target FROM game.chat_report UNION SELECT reporter FROM game.chat_report
     UNION SELECT user_id FROM game.feedback WHERE username <> 'Deleted player') t
   WHERE t.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = t.user_id)
   ON CONFLICT (user_id) DO NOTHING"
```

### After a restore: password resets

The ones made since the dump are undone as well. The old password works again, and so do logins that the reset had ended. Change both login keys, as under "Rollback" in [Upgrading Nakama](#upgrading-nakama-without-killing-live-matches), restart Nakama, and tell the players it concerns to reset once more. This lists them. After two restores in a row, run it on each `nakama_before_…`:

```bash
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama_before_<stamp> -Atc \
  "SELECT user_id, sessions_valid_after FROM game.account_identity WHERE sessions_valid_after > '<time of the dump>'"
```

### Database password

`POSTGRES_PASSWORD` is applied when the data volume is created. To rotate it, put the new hex in `.env`, then on the server:

```bash
cd /opt/metaverse/deploy
set -a
. ./.env
set +a
docker compose --env-file .env -f compose.yml exec -T postgres \
  psql -U postgres -v ON_ERROR_STOP=1 \
  -c "ALTER USER postgres PASSWORD '${POSTGRES_PASSWORD}'"
docker compose --env-file .env -f compose.yml up -d --force-recreate nakama
```

That `psql` command shows the password in the process list for the length of the command. Rotating `NAKAMA_SESSION_ENCRYPTION_KEY` or `NAKAMA_REFRESH_ENCRYPTION_KEY` logs every player out. Rotating `TICKET_HMAC_KEY` invalidates portal tickets that are still in flight.

## Upgrades

Unattended upgrades install Ubuntu security updates and do not reboot. Reboot for a kernel on purpose.

### Upgrading Nakama without killing live matches

`deploy/scripts/deploy-server.sh` is the runbook for a server change (the Nakama module, `compose.yml` or `nakama/`). It is run by you, by hand, on the VPS. A hub deploy must not end a live duel, arena, coop or Racer match, so the script drains the single Nakama node before it restarts it. Two Nakama nodes at once are not safe on OSS Nakama.

Before the restart, `deploy/scripts/check-nakama-drain.sh` refuses to continue while `maint.live` reports a hard match. Run the check on its own first. `--allow-open` is the explicit override; `--no-drain` does not skip it. A rollback (below) is the one exception: it may go on when the connection to Nakama's port is refused, because a server that is down has no match to protect.

So a match that outlasts the drain stops the deploy. When the deadline passes with a hard match still live, the script waits the notice time, the check refuses, the script exits with an error before anything is restarted, and maintenance ends. The new image is built and the old server keeps running. Run it again later, or run it with `--allow-open` to restart anyway once the drain is over: the matches still live then get the notice wait and the 60 s shutdown grace below, and no more.

Maintenance turns itself off at its deadline. So once the deadline has passed, new hard matches can start again, during the notice wait and until the container stops. The check sees one that started in time to be listed (about a second) and refuses; under `--allow-open` it is cut off with the rest. A drain that empties before the deadline does not have this gap: maintenance stays on through the restart.

**The first deploy of the label fix is not protected by it.** Both the polling and the check ask the server that is running, not the image just built. A server from before `maint.live` read labels answers `hard 0` for every live duel, arena and coop match (it looked for a handler name that Nakama does not give a module), so that deploy restarts without waiting for them. For that one deploy, look for yourself before the restart: the Nakama console (`127.0.0.1:7351`, Matches) lists every match with its handler name, label and size. Any `sproto_duel`, `sproto_arena` or `sproto_coop` match with a size above 0 is a game in progress.

```bash
cd /opt/metaverse
git pull
DRY_RUN=1 deploy/scripts/deploy-server.sh   # optional: prints the plan and the live match count, changes nothing
deploy/scripts/deploy-server.sh             # add --game <id>=<build-dir> (repeatable) to publish game pages last
```

What it does, in order:

1. Backs up Postgres with `backup-postgres.sh` (and rsyncs it off the host when `BACKUP_RSYNC_TARGET` is set).
2. Builds `metaverse-nakama:<git sha>` while the old container keeps serving. It refuses a checkout with uncommitted tracked changes (`ALLOW_DIRTY=1` overrides).
3. Starts maintenance: calls the `maint.begin` RPC with the http key from `deploy/.env`, with a deadline 20 minutes out (`DRAIN_MINUTES`). New hard matches are refused and players get a notice.
4. Every 15 s (`POLL_SEC`) prints the live hard matches from `maint.live`, in total and by kind (duel, arena, coop, Racer), until there are none or the deadline passes.
5. Waits 60 s more (`NOTICE_SEC`) so the notice reaches everyone. Then runs `check-nakama-drain.sh`, which stops the deploy here if a hard match is left (see above).
6. Retags `metaverse-nakama:prod` to the new image and recreates only the `nakama` container (`up -d --no-build --no-deps --force-recreate`). Postgres is not restarted. Matches that are still running (soft ones, and hard ones under `--allow-open`) get the 60 s shutdown grace below.
7. Waits for the container healthcheck and `127.0.0.1:7350/healthcheck`. A migration that changes a table waits at most 10 s for its lock (`0090`), then the boot fails, nothing has changed, and the container starts again. A `pg_dump` holds such locks until it ends, so do not deploy during the daily backup (03:17 UTC, up to 20 minutes later); if the log shows a lock timeout, wait for the dump.
8. Ends maintenance with `maint.end`. An EXIT trap also calls it, so Ctrl-C or a failure ends maintenance too. If that call fails (Nakama down), maintenance turns itself off at its deadline.
9. With `--game <id>=<build-dir>`, publishes those game pages with `deploy-game.sh`, after the server is healthy.

`:prod` always names the live image, so `bootstrap.sh`, the backup timer and plain `docker compose` commands keep working. The sha tags are the rollback history (`docker image ls metaverse-nakama`). Before switching, the script prints the tag of the image it replaces; when that image has no sha tag yet (it was built by `bootstrap.sh`), it tags it `rollback-<stamp>` first.

The `maint.*` RPCs come with the server drain ticket. Until the running server has them, `maint.begin` returns 404: the script prints a warning and waits 60 s (`NO_MAINT_WAIT_SEC`) without a drain or a notice. Then `check-nakama-drain.sh` cannot read `maint.live` either, so it refuses, and **nothing is restarted**. For such a server add `--allow-open`, at a time when nobody plays: nothing counts the matches that this ends. Any other `maint.begin` error stops the script before anything restarts. The contract the script expects, all called with `?http_key=...&unwrap=true`:

| RPC | Body | Answer |
| --- | --- | --- |
| `maint.begin` | `{"reason": "deploy <tag>", "deadline": <unix seconds>}` | 200 when maintenance is on |
| `maint.live` | `{}` | `{"hard": N, "soft": N, "kinds": {"duel": N, "arena": N, "coop": N, "racer": N}}` |
| `maint.end` | `{}` | 200 |

The http key goes to `curl` in a config read from stdin, so it does not show in the process list.

`maint.live` counts only matches with at least one player connected. It tells the kinds apart by each match's label, because the label, the size and the id are all that Nakama 3.41 gives a server module about a listed match (no handler name). A label with `kind` `sproto_arena`, `sproto_coop` or `sproto_racer` is that hard kind, and a duel is a label with `game` `sproto-fighter` and no `kind`. Every other populated match is soft (the plaza, People's Bitcoin worlds, arcade coop): counted, never waited for. A new hard match kind must publish a `kind` in its label and be added to `kindOf` in `server/modules/src/games/maint.ts`, or the drain will not wait for it. The live suite (`npm run test:rt`) checks a duel and a Racer room against a real Nakama.

**What players see** once the server drain and the game-side retries have landed (until then, only the restart and the shutdown grace apply). During the drain, a "Maintenance in N min" notice. Matches that are already running carry on. Starting a new duel, arena, coop or Racer match is refused until the restart, while the plaza, People's Bitcoin worlds and `coop.resume` stay open. At the restart, the plaza and PB reconnect, and a coop team that was still playing resumes from its checkpoint. Expect about a minute without the server.

**Checks after a deploy:**

```bash
cd /opt/metaverse/deploy
docker compose --env-file .env -f compose.yml ps        # nakama "healthy", created a minute ago
docker compose --env-file .env -f compose.yml logs --since 10m nakama | grep -iE 'error|panic' || true
# Held wager escrow: this should fall back to 0 within minutes of the restart.
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c \
  "SELECT count(*) AS held, coalesce(sum(stake), 0) AS stake FROM game.sproto_wager WHERE status = 'held'"
```

**Rollback.** Deploy the previous image again, without a drain and without a rebuild:

```bash
IMAGE_TAG=<previous sha> deploy/scripts/deploy-server.sh --no-drain
```

Leave the checkout on the newer commit. The command does not build, and the newer scripts and this page also work with the older image. An older checkout may lack them: `list-deleted-accounts.sh` came after `4326994`.

**If anyone has reset a password, change both login keys in the same rollback.** Ask first:

```bash
docker compose --project-directory deploy --env-file deploy/.env -f deploy/compose.yml exec -T postgres psql -U postgres -d nakama -Atc \
  "SELECT count(*) FROM game.account_identity WHERE sessions_valid_after IS NOT NULL"
```

`0`, or an error that the table does not exist, means nobody has. Otherwise write new keys into `deploy/.env` before the rollback command above. It reads them from there:

```bash
for key in NAKAMA_SESSION_ENCRYPTION_KEY NAKAMA_REFRESH_ENCRYPTION_KEY; do
  sed -i "s/^${key}=.*/${key}=$(openssl rand -hex 32)/" deploy/.env
done
```

- **Why:** after a reset the server refuses every login from before it, and only this release and later ones do that check. An older image takes an old refresh token again, so whoever the player locked out would be back in.
- **What it costs:** it signs everyone out. Passwords, remembered guest devices and recovery codes still work, so players log in again. New keys delete nothing.
- **Take the plaza page back about two hours after the server.** A plaza page from before 0091 does not ask at once: someone who logged in less than two hours before sees "Offline: playing solo" until that login has run out. The newer page asks straight away, and it works with the older server.
- If Postgres is down and you cannot ask, change the keys.
- Copy the new `deploy/.env` to where you keep it off the server.

This works when Nakama is down: with `IMAGE_TAG` and `--no-drain`, the match check passes when the connection is refused. Any other failure (a timeout, a reset, an empty reply) stops the rollback, because a server that hangs can still have matches on it. Docker can also hold the port open while Nakama crash-loops, which looks the same. Read `docker compose logs nakama`; if no match can be running, add `--allow-open`. A server that does answer is still checked, and a live hard match stops the rollback unless you add `--allow-open`.

A rollback only swaps the image. It does not undo database migrations, which is why migrations must be additive: the previous image has to run on the new schema. At boot the module accepts recorded migrations numbered above its own (they came from the newer release) and leaves them alone. It still refuses to start when:

- a newer migration was registered with `breaksOlder: true`, which says older releases cannot run on it;
- the database holds an unknown migration at or below the code's own numbers (another branch's history), a changed checksum, or a gap.

Two limits:

- An image built before this rule (before migration `0089`) refuses any newer migration. Rolling back to such an image after a deploy that added migrations needs a dump restored too.
- A migration that moves the Coop fingerprint is additive for the database, but the older image still sends the old fingerprint. Until you roll forward, Coop clears are recorded as `bad_version` and pay no Tickets.

To go back further, restore a dump (see Backups).

**Going back past migration 0091** (accounts, items, friends). Rehearsed on a local copy with made-up players on 2026-12-24: from `3ef8171` (0095) to `4326994` (0090) and forward again.

| | On the older image |
| --- | --- |
| The same for everyone | Accounts, guests, passwords, recovery codes, Relics, Tickets, Verse, items, saves and rankings |
| Hidden until you go forward, nothing lost | Friends, parties, the item page, newer pets, worn trails and titles, the Fighter record |
| Does not work | "Forgot password", and reset links that were already mailed (they last 30 minutes) |
| Blocks | Do not count in the plaza. In The People's Bitcoin they stay on the ignore list. A name that a player takes off that list meanwhile is on it again when you are forward, and one that is added becomes a block |
| `game.chat_mute` | Counts in the plaza, not in The People's Bitcoin's worlds |
| Items won | Are stored, also those that only the newer release shows |
| Online Fighter duels won | Give no title and are missing in the Fighter record, also after you go forward |
| Accounts deleted | Leave their rows in `game.*`, also a Fighter rating and its place in the ranked list, and an account deleted before is on the Verse board with a short id for a name |

- The mail worker and the check worker only log a 404. Stop them, or let them run.
- When you are forward again, write the missing notes for accounts that were deleted meanwhile, with the last command under [After a restore](#after-a-restore-repeat-the-account-deletions).

`bootstrap.sh` still rebuilds and recreates Nakama immediately (`up -d --build`), with no drain. Use it for the first boot and for host changes, not for a routine server upgrade.

`HUB_FAULT_INJECT` is not set. The duplication-suite hook stays inert.

### Nakama shutdown grace

A restart (`bootstrap.sh`, `docker compose up -d` after a rebuild, `stop`, `restart`) sends Nakama `SIGTERM`. Nakama then gives every running match `shutdown_grace_sec` (60 s, in `nakama/config.yml`) to run `matchTerminate`, which refunds held wager escrow, writes coop checkpoints and saves People's Bitcoin worlds. `compose.yml` sets `stop_grace_period: 90s` on the `nakama` service, so Docker waits that long before it sends `SIGKILL`. Docker's default is 10 s, which killed Nakama before terminate could finish.

- Keep `stop_grace_period` at least 15 s above `shutdown_grace_sec`, and `shutdown_grace_sec` at 30 s or more. `scripts/deploy-grace.test.mjs` (part of `npm test`) fails if either rule breaks.
- A restart currently takes about 60 s. Every hub match handler's `matchTerminate` still returns its state instead of `null`, so Nakama waits out the whole grace window even when the match work is done. The 60 s is an upper bound only once `matchTerminate` returns `null` when finished (a separate server ticket). That wait is expected. Do not follow it with `docker kill`.
- Passing `-t`/`--timeout` to `docker compose stop|restart|up` overrides `stop_grace_period`. Leave it off, or give at least 90.
- The local stack (`server/docker-compose.yml`) keeps Nakama's default grace of 0 so the duplication suite's kill and restart cases stay fast. Graceful terminate is a production setting.

## Checks

```bash
deploy/scripts/check-env.sh
systemctl status caddy --no-pager
ufw status
docker compose --project-directory /opt/metaverse/deploy --env-file /opt/metaverse/deploy/.env -f /opt/metaverse/deploy/compose.yml ps
curl -fsSI https://play.<domain>/hpos10i/index.html | grep -i cache-control
curl -fsSI -H 'Accept-Encoding: br' https://play.<domain>/hpos10i/index.<hash>.wasm | grep -iE 'content-type|content-encoding|cache-control'
```

`index.html` is `no-cache`. The fingerprinted wasm is `application/wasm`, `immutable`, and `content-encoding: br` when the `.br` sibling exists and the client asks for brotli.


## People's Bitcoin godmode (owner)

`deploy/scripts/godmode.sh` keeps one account's `peoples-bitcoin` Ticket wallet at a fixed amount,
333,333,333 by default. Run it as root on the VPS after a deploy that includes migration
`0044_pb_godmode`:

```bash
sudo /opt/metaverse/deploy/scripts/godmode.sh on <username>
sudo /opt/metaverse/deploy/scripts/godmode.sh list
sudo /opt/metaverse/deploy/scripts/godmode.sh off <username>
```

`on` takes a username or a user id, and an optional amount as a third argument. It raises the
wallet right away. After that the server raises it again whenever People's Bitcoin reads the
balance (`tickets.balance` in a hub session, `HubEconomy.balance` in an online world), so spending
never runs it down for long. Each raise is one `tickets_ledger` row with reason `godmode` and no
session ref, so it bypasses the 200-per-session and 1000-per-day earn caps and the ledger still
sums to the balance. Exchanging Tickets for Verse keeps its own cap. `off` stops the top-ups and
leaves the Tickets in the wallet. Only this script writes `game.godmode_user`; no RPC can, so
turning it on needs root on the server.

## Password reset mail

Off until you have chosen an email provider. Until then "Forgot password?" says that reset by email is not available yet, no script installs or starts the worker, and there is nothing to do here.

`scripts/mail-worker.mjs` runs on the VPS, outside Docker. Every 10 s it asks Nakama for one mail, sends it and reports back; after a mail that went out it asks again a second later. A request that waits longer than 15 minutes is dropped. It talks only to `http://127.0.0.1:7350`. Caddy answers 404 for its RPCs (`/v2/rpc/account.mail_*`) on both hosts, because with the HTTP key they hand out reset links.

### Settings

`/etc/metaverse/mail.env`, owner root, mode `600`, copied from [`mail.env.example`](mail.env.example). It is not part of `deploy/.env`, so the provider's key never reaches Nakama's container.

| Setting | Value |
| --- | --- |
| `NAKAMA_HTTP_KEY` | The same as in `deploy/.env`. When you change it there, change it here |
| `PUBLIC_HUB_URL` | `https://<domain>/hub`. The link in the mail is `<PUBLIC_HUB_URL>/#reset=<token>`. The bare domain works too: Caddy redirects `/` to `/hub/`, and browsers keep the `#` part |
| `MAIL_PROVIDER` | The provider's name in `scripts/mail/providers.mjs` |
| `MAIL_PROVIDER_KEY` | The provider's own key |

The worker refuses to start (exit code 2, and systemd does not retry) with another Nakama address, with a `PUBLIC_HUB_URL` that is not `https://`, and with the providers `log` and `memory`, which send nothing. Its log never has an address, a link or a key.

### Adding the provider

One new file in `scripts/mail/`, written to the interface in `provider.ts`, and one line in `PROVIDERS` in `providers.mjs`. At the provider:

- **Turn click tracking off, and open tracking too.** Click tracking rewrites the link to go through the provider's server, and the provider then sees the token.
- Add the DNS records it asks for (SPF, DKIM, DMARC) in Cloudflare, not proxied.
- If it takes an idempotency key, do not use the mail's `id` alone. Every new try of a mail has a new link, and the older link stops working. With the same key the provider would drop the second mail, and the player would be left with the dead link. Use the `id` with a hash of the text.

### Starting it

The server has no Node, and Ubuntu 24.04's own package is too old. As root:

```bash
cd /opt/metaverse
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/nodesource.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
apt-get update && apt-get install -y nodejs
/usr/bin/node --version                       # v22 or newer

deploy/scripts/install-caddy.sh               # the 404 below comes with the Caddyfile
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<domain>/v2/rpc/account.mail_claim        # 404. A 401 is Nakama: stop here
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://play.<domain>/v2/rpc/account.mail_claim   # 404

install -d -m 755 /etc/metaverse
install -m 600 deploy/mail.env.example /etc/metaverse/mail.env   # then fill it in
chmod -R o+rX scripts                         # the unit runs under an account of its own
sed "s|@DEPLOY_ROOT@|/opt/metaverse/deploy|g" deploy/systemd/metaverse-mail.service > /etc/systemd/system/metaverse-mail.service
systemctl daemon-reload
systemctl enable --now metaverse-mail
journalctl -u metaverse-mail -n 20 --no-pager   # "started, provider <name>", and no line after it
```

`deploy-server.sh` does not touch the worker. After a `git pull` that changes `scripts/mail*`, run `systemctl restart metaverse-mail`.

### Turning reset on and off

Players can ask for a reset when the flag is on **and** the worker has asked for mail in the last 5 minutes.

```bash
cd /opt/metaverse/deploy
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c \
  "UPDATE game.server_flags SET state = 'on', updated_at = now() WHERE key = 'password_reset_email'"
```

It works within seconds. Reset the password of an account of your own right away, and check that the link in the mail starts with your own domain. If it does not, click tracking is still on: turn the flag off.

To turn it off, run the same command with `'off'`. Links already mailed work until they run out, 30 minutes at most, and mails already asked for still go out. To stop those too: `systemctl disable --now metaverse-mail`.

Use only `on` and `off`. The flag is looked up for the browser's guest login, not for the account that is being reset, so `allowlist` and `percent` do not pick the players you mean.

### Trying it on your own computer

With the local Nakama and `npm run dev` running, the `log` provider prints the mail in place of sending it:

```bash
NAKAMA_HTTP_KEY="$(sed -n 's/^NAKAMA_HTTP_KEY=//p' server/.env)" PUBLIC_HUB_URL=http://127.0.0.1:5173/hub MAIL_PROVIDER=log node scripts/mail-worker.mjs
```

## Checking results

`scripts/check-worker.mjs` plays finished online matches again from the records the hub keeps, and tells the hub what came out. **It does not run by itself: no script here installs or starts it, and starting it is the owner's decision.** It also needs **Node 22 (22.13 or newer) on the server, which bootstrap does not install.** Without it every game works as before. The hub keeps records only while its flags for that are on, and they start off.

It runs on the VPS, outside Docker, and talks only to `http://127.0.0.1:7350`. Every 3 s it asks for up to 5 records (`check.claim`), checks each and reports the result (`check.done`). Caddy answers 404 for both calls (`/v2/rpc/check.*`) on both hosts, as it does for the mail worker's.

Each game brings its own check file, `check/<sim version>.js` in its web build. `deploy-game.sh` publishes it with the rest of the game. The worker looks once a minute, and at once when a record names a version it does not have, so a new version needs no restart. It keeps a copy in `/var/lib/metaverse-check` until 60 days after the last release with that version is gone. It copies only files that lie in the release themselves, no links. A record whose version has no file waits in the hub, up to 14 days.

The check files run in a second process, without the key. Node lets it read no file but the check files and start no program, and it cannot send the worker a signal. A check that runs longer than 20 s is stopped, one that needs too much memory ends, and the worker reads no more of an answer than one short line; the hub offers that record 3 times at most.

### Settings

`/etc/metaverse/check.env`, owner root, mode `600`, copied from [`check.env.example`](check.env.example). `NAKAMA_HTTP_KEY` is the only one, the same value as in `deploy/.env`. When you change it there, change it here and restart the worker.

The worker refuses to start (exit code 2, and systemd does not retry) without the key, with another Nakama address, without a folder for its copies, and with an older Node. Its log never has the key or a record.

### Starting it

Only after the owner has said yes, and with a hub release that has `check.claim`. If `/usr/bin/node --version` says less than v22.13 or nothing, install Node first, with the commands under [Password reset mail, "Starting it"](#starting-it). Then, as root:

```bash
cd /opt/metaverse
/usr/bin/node --version                       # v22.13 or newer

deploy/scripts/install-caddy.sh               # the 404 below comes with the Caddyfile
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<domain>/v2/rpc/check.claim        # 404. A 401 is Nakama: stop here
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://play.<domain>/v2/rpc/check.claim   # 404

install -d -m 755 /etc/metaverse
install -m 600 deploy/check.env.example /etc/metaverse/check.env   # then fill it in
chmod -R o+rX scripts registry                # the unit runs under an account of its own
sed "s|@DEPLOY_ROOT@|/opt/metaverse/deploy|g" deploy/systemd/metaverse-check.service > /etc/systemd/system/metaverse-check.service
systemctl daemon-reload
systemctl enable --now metaverse-check
journalctl -u metaverse-check -n 20 --no-pager   # "started as check-…", and no line after it
```

`no rows from Nakama: HTTP 404` in the log means that the running hub does not have `check.claim` yet.

`deploy-server.sh` does not touch the worker. After a `git pull` that changes `scripts/check-worker*`, `scripts/registry.mjs` or `registry/`, run `systemctl restart metaverse-check`. A restart first finishes the records in hand, which takes a second or two as a rule and two minutes at most.

### Stopping it

`systemctl disable --now metaverse-check`. No game notices. Records wait in the hub, up to 14 days.

### What it may use

The unit gives it one core at most, behind everything else on the server, and 768 MB of memory. `systemctl status metaverse-check` shows both, and each line in its log has the time that check took.

## Realm pages (prepared; deploy only when the owner asks)

The hub build includes `/realm/sandbox/` as a separate HTML input. Its plaza gate is disabled
in production and requires `VITE_REALM_GATE_SANDBOX=1` in development. This preparation does not
launch the second world or authorize a deployment.

Caddy redirects bare `/realm/<id>` paths to their trailing-slash pages and preserves query
parameters. Realm pages, `/hub/`, and `.html` responses use `Cache-Control: no-cache`; hashed
assets keep their existing immutable caching. Do not add a production gate flag or change
Cloudflare rules until the owner approves launch.

Vite emits `realm-pages.txt` from its configured HTML inputs. Include that file when transferring
the complete dist. `deploy-hub.sh` checks `hub/index.html`, the manifest, and every listed realm
`index.html` before creating a release. Missing pages, a missing manifest, or paths outside
`realm/<id>/index.html` fail. The existing dist-secrets check still runs before release staging.
No Node runtime is required on the server for this check. A pre-realm build must be rebuilt to
produce the manifest before using the updated deploy script.

Validation for this change is local only: page-guard fixtures and Caddy validation use a
disposable container, test certificates and a dummy domain. No production config is reloaded.

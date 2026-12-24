# Live state and restore

Written 2026-12-23 from the repo at `f7994bf` and a local rehearsal with synthetic data. Nothing here
was read from the production server.

- **Does restore work?** Yes, in the rehearsal: a dump from the real backup script, restored onto an
  empty rebuilt stack, matched in all 94 tables, and every synthetic player could log in again.
- **Would the accounts survive losing the server today?** Unknown. It depends on
  `BACKUP_RSYNC_TARGET` in the server's `deploy/.env`. If it is empty, every dump is on the disk that
  was lost, and nothing survives.
- **A dump alone is not enough.** `deploy/.env` is not in it. Without the old `RECOVERY_PEPPER`,
  every recovery code players wrote down stops working.

## Owner's to-do

1. Run the [read-only commands](#read-only-commands-for-the-owner) and fill in the table below them.
2. Copy the server's `deploy/.env` into a password manager, and again whenever it changes.
   `RECOVERY_PEPPER` is the value that cannot be regenerated. Keep the Cloudflare origin certificate
   and key there too, or plan to issue new ones.
3. Set up an off-host copy: a second machine or storage box at a different provider, an SSH key for
   root on the VPS that can reach it, its host key accepted once by hand, then
   `BACKUP_RSYNC_TARGET=user@host:/path/` in `deploy/.env`. Run
   `sudo /opt/metaverse/deploy/scripts/backup-postgres.sh` and look for the new file on the other
   machine.
4. After this change is on the server, run `restore-postgres.sh --check` on the newest dump, and
   repeat monthly.
5. Decide how you will hear about a failed backup. Today nothing tells you.

## How it works today

| Part | What happens | Where |
| --- | --- | --- |
| Daily backup | systemd timer at 03:17 UTC plus up to 20 minutes, `pg_dump --format=custom` of the whole `nakama` database | `deploy/systemd/metaverse-backup.timer:5-7`, `deploy/scripts/backup-postgres.sh:34` |
| Before a deploy | `deploy-server.sh` takes the same dump first and stops if it fails | `deploy/scripts/deploy-server.sh:269` |
| Kept locally | `/var/backups/metaverse/nakama-<stamp>.dump`, 14 days | `deploy/scripts/backup-postgres.sh:43` |
| Off-host copy | `rsync`, only when `BACKUP_RSYNC_TARGET` is set | `deploy/scripts/backup-postgres.sh:46-49` |
| Restore | `restore-postgres.sh`, by hand, then `list-deleted-accounts.sh` before Nakama starts | `deploy/scripts/` |
| Server rollback | `IMAGE_TAG=<previous sha> deploy-server.sh --no-drain`: swaps the image, never the database | `deploy/README.md`, Rollback |
| Hub and game rollback | point `current` at an older release directory; three are kept, there is no script | `deploy/scripts/lib.sh:99-121` |

At most about 24 hours of play is lost with a daily dump.

## Weaknesses

| # | Weakness | Where |
| --- | --- | --- |
| 1 | The off-host copy is optional and empty by default. The script does not warn when it is unset | `deploy/.env.example:54`, `deploy/scripts/backup-postgres.sh:46` |
| 2 | `deploy/.env`, with `RECOVERY_PEPPER`, is in no backup | `deploy/.env.example:31`, `deploy/scripts/backup-postgres.sh:34` |
| 3 | **Fixed here.** The documented restore used `pg_restore --clean` on the live database. Over a newer schema it left a mix of new accounts and old wallets (see the rehearsal) | `deploy/README.md`, Backups |
| 4 | A failed dump or copy only shows in the journal. The unit has no `OnFailure=` | `deploy/systemd/metaverse-backup.service:6-8` |
| 5 | Any path passes as an "off-host" target, including a local directory | `deploy/scripts/check-env.sh`, `BACKUP_RSYNC_TARGET` |
| 6 | Dumps are not encrypted. They hold emails and password hashes, on both machines | `deploy/scripts/backup-postgres.sh:34`, `:47` |
| 7 | Nothing prunes the off-host copies, and root on the VPS can overwrite or delete them if its key allows it | `deploy/scripts/backup-postgres.sh:47` |
| 8 | On a new server `bootstrap.sh` starts Nakama on an empty database and enables the backup timer before any restore, so the newest dump can be an empty one | `deploy/scripts/bootstrap.sh:173-179` |
| 9 | A rollback also takes a backup first, so it stops when Postgres is down or the off-host machine is unreachable | `deploy/scripts/deploy-server.sh:269` |
| 10 | No script fills or backs up `/srv/play/shared-assets/sproto`. It has to be uploaded again | `deploy/README.md`, Layout |

## Restore runbook

### The server is fine, the data is wrong

Try the dump first. This does not touch the live database, and Nakama can keep running:

```bash
sudo /opt/metaverse/deploy/scripts/restore-postgres.sh --check /var/backups/metaverse/nakama-<stamp>.dump
```

It prints accounts, Relics, Tickets and Verse in the dump. If those are what you expect:

```bash
cd /opt/metaverse/deploy
docker compose --env-file .env -f compose.yml stop nakama
sudo scripts/restore-postgres.sh /var/backups/metaverse/nakama-<stamp>.dump
```

**Leave Nakama stopped.** The dump brings back every account deleted since it was made, and only now can
they be found. The restore has printed the command for it. The `0` is how many you know of:

```bash
sudo scripts/list-deleted-accounts.sh <the name that the restore printed> 0
```

When it says `STOP`, do what it says first. The details, and what to do with the list, are in
`deploy/README.md`, [After a restore](../../deploy/README.md#after-a-restore-repeat-the-account-deletions).
The section after it is about password resets made since the dump, which have to be repeated too.

Then start Nakama:

```bash
docker compose --env-file .env -f compose.yml start nakama
```

Everything since that dump is undone for every player. The script reads the whole dump, loads it into
a new database, and only then renames it to `nakama`. The old one stays as `nakama_before_<stamp>`,
so there must be disk space for both. Check the game and repeat the deletions and resets. Only then
drop the old database, with the command the script prints: both lists come from it.

To undo the restore, stop Nakama and swap the names back:

```bash
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -c \
  "BEGIN; ALTER DATABASE nakama RENAME TO nakama_undone; ALTER DATABASE nakama_before_<stamp> RENAME TO nakama; COMMIT"
```

That brings back the accounts that were deleted after the restore. No script lists them: repeat the
deletions you know of.

An older dump restored under a newer image is migrated forward when Nakama starts. An older image
under a newer database has the limits in `deploy/README.md`, Rollback. What players miss there is
under "Going back past migration 0091" on the same page.

Leave the checkout on the newer commit when you go back to an older image. `4326994` and older do not
have `list-deleted-accounts.sh`, and their README lacks the steps after a restore.

### The server is gone

You need a dump from the other machine, the saved `deploy/.env`, and the origin certificate.

1. Create a server and clone the repo as in `deploy/README.md`, Bring-up. Put the **saved**
   `deploy/.env` in place. Do not generate new secrets.
2. Leave the origin certificate out and DNS unchanged for now, so no player can reach the empty
   server.
3. Run `deploy/scripts/bootstrap.sh`. Nakama starts on an empty database.
4. Copy the dump to `/var/backups/metaverse/`. Choose it by its date: a dump made by the new server is
   empty.
5. Restore it with the commands above, starting from `stop nakama`. Check the printed counts. Here
   `list-deleted-accounts.sh` ends with `STOP`, because the new server has nothing to compare. Start
   Nakama all the same, and repeat the deletions you know of.
6. Install the certificate, run `bootstrap.sh` again, publish the hub and games, then move DNS.
7. Log in with an account you know, and check its Relics and Tickets.

If the saved `.env` is lost, new secrets still give a working server. Passwords and remembered guest
devices keep working and everyone logs in again, but every recovery code issued before is void. The
hub and games must also be rebuilt with the new `NAKAMA_SERVER_KEY`.

## Rehearsal, 2026-12-23

Local Docker on the owner's Mac, project `p0ops-rehearsal`, from the repo's `deploy/compose.yml` and
`server/Dockerfile` with random keys. Only the published ports were changed. Data was made through
the real RPCs: 24 players, some with passwords and some guests with recovery codes, with Relics,
Tickets and Verse exchanges. Nakama adds one system user of its own.

The scripts ran unmodified in a small Linux container. `BACKUP_RSYNC_TARGET` was a second local
directory, so rsync's copy was tested but **SSH to another machine was not**.

| | Before | After losing the volume and restoring |
| --- | --- | --- |
| Accounts | 25 (8 with a password, 16 device links) | same |
| Relics | 60 claims, 60 ledger grants | same |
| Tickets | 1,100 in wallets, 1,100 in 97 ledger rows | same |
| Verse | 60 in wallets, 60 in the ledger | same |
| Recovery codes | 16 | same |
| All 94 tables, row count and content hash | | identical |
| `server/test/dup/audit.sql` | passes | passes |

After the restore Nakama started healthy. All 8 passwords and all 16 guest devices opened the right
account with the right number of Relics, and the 4 recovery codes tried all worked. The dump was
535 KB and loaded in under 2 seconds; production will take longer.

| Harder case | Result |
| --- | --- |
| Old README restore over a newer schema (one added table, one new player, changed wallets) | **Failed.** Exit 1 with 7 errors ignored: `users` kept the newer rows, wallets went back to the old ones, and the newer table stayed while its migration record was gone |
| `restore-postgres.sh` over a newer schema | Identical to the dump in all 94 tables. All logins and 4 recovery codes work |
| `restore-postgres.sh --check` with Nakama running | Works. Live database untouched |
| Full restore with Nakama running | Refused |
| Dump cut short | Refused, nothing changed |
| New `RECOVERY_PEPPER`, same data | Passwords and devices work. 4 of 4 recovery codes fail with `recovery_invalid` |

Not rehearsed: `bootstrap.sh` on a fresh Ubuntu server, the systemd timer, rsync over SSH,
Caddy and Cloudflare, and a database of production size.

## Rehearsal, 2026-12-24: back to an older release

Local Docker again, with `deploy/compose.yml` and made-up players. The scripts ran unmodified in a small
Linux container that passed `docker` and `curl` on to the host; `rsync` was a stand-in that only fails.
One database went from `4326994` (last migration 0090) to `3ef8171` (0095), back, and forward again.

| Step | Result |
| --- | --- |
| Going back while two players are in a Coop Battle match | Refused. With `--allow-open` the match is cut off, and both went on with that run on the older image |
| Going back when the off-host machine cannot be reached | Stops after the local dump. Nothing is restarted |
| The older image on the newer database | Starts. The 18 tables of 0091 to 0095 were the same row by row 50 minutes later, its hourly clean-up included |
| New login keys | Every login from before is refused. All passwords, guest devices and the recovery code tried work |
| Old login keys | A login that a password reset had ended works again |
| Forward again | Same Relics, Tickets, Verse, items, saves and rankings for all 11 players, and `server/test/dup/audit.sql` passes |
| A dump from before 0091, restored and started with the older image | Same accounts and wallets as at the time of the dump. The account deleted since then was back, and `list-deleted-accounts.sh` had listed it |
| Undoing that restore | Everything as before it |

What players miss on the older image is in `deploy/README.md`, "Going back past migration 0091".

Not rehearsed: a database of production size, a cut-off duel or Racer match, rsync over SSH, and Caddy.

## Live facts

| Fact | State | How to check |
| --- | --- | --- |
| Public hostname | Unknown. The repos use `example.com` placeholders and GitHub has no homepage set | Command 1, or the owner |
| Hub and game pages answering | Unknown, needs the hostname | `curl -fsSI https://<domain>/hub/` and `https://play.<domain>/<game>/` |
| Deploys through GitHub | Known: none. The hub's workflows are tests and pin checks only, and it has no deployment environments. Deploys are by hand | `gh workflow list` |
| Latest `main` | Known: `f7994bf`, 2026-12-22, last migration `0089_coop_same_day_best_time` | `git log origin/main` |
| Version running on the server | Unknown | Commands 2 and 3 |
| Off-host backup set | Unknown | Command 4 |
| Last good backup | Unknown | Commands 5 and 6 |
| Server flags | Unknown | Command 7 |
| Disk space | Unknown | Command 8 |
| HPOS10I on GitHub Pages | Known: not live (404 on 2026-12-23) | `https://crrreatorrr.github.io/HPOS10I/` |

### Read-only commands for the owner

Run on the VPS as root. None of them changes anything or prints a secret.

```bash
cd /opt/metaverse/deploy
# 1. Hostname
grep '^DOMAIN=' .env
# 2. Checked-out code, and the image that is running
git log -1 --format='%h %ad %s'
docker image ls metaverse-nakama
docker compose --env-file .env -f compose.yml ps
# 3. Published hub and game releases, and the last migration
ls -ld /srv/hub/current /srv/play/*/current
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -Atc 'SELECT max(id) FROM game.schema_migrations'
# 4. Is an off-host target set? Prints yes or no, not the target
grep -q '^BACKUP_RSYNC_TARGET=.' .env && echo yes || echo no
# 5. Newest dumps
ls -lt /var/backups/metaverse | head -5
# 6. Timer, and the last results. With a target set, look for "rsynced dump"
systemctl list-timers metaverse-backup.timer --no-pager
journalctl -u metaverse-backup.service -n 20 --no-pager
# 7. Server flags
docker compose --env-file .env -f compose.yml exec -T postgres psql -U postgres -d nakama -c 'SELECT key, state, percent FROM game.server_flags ORDER BY 1'
# 8. Disk
df -h / /var/lib/docker /var/backups
```

Then look at the other machine itself: the off-host copy is confirmed only when the newest dump is
there with the same size.

# Coop release readiness (H5)

This is a readiness record for Sproto Coop Battle. It does not deploy, buy a server, or turn a public flag on. Public launch stays closed until Ken says otherwise.

Parent hub `main` when this record merged: `8753d1c` (plaza controller, hub #123). H4-S `d7065e1` is an ancestor. The squash is `dcc8e6b` (hub #122).

## Decision

**Ready for an owner decision to keep the game dark.** Not public live.

Named blockers before any public flag, purchase, or production deploy:

1. **No staging host.** This repo has no configured staging environment. The drills below ran on local Docker Nakama (`server/docker-compose.yml`, image `heroiclabs/nakama:3.41.0`, Postgres `16.8`). They are not a measurement of a public edge.
2. **No live HTTPS hostname.** `deploy/Caddyfile` terminates TLS and proxies `/ws`. This run proved the file's header rules and a local HTTP Caddy on `127.0.0.1:8080` (CORS preflight `204`, WebSocket connect). It did not fetch `https://` or `wss://` from a real name.
3. **Owner gates still open.** Operational, legal, and economy approval for entries, authoritative play and boss rewards. Do not quote a CCU number from this VM.

## Coop gate

C5 is merged: `crrreatorrr/Sproto-Coop-Battle.` pull request **#7**, merge `2026-11-08T15:34:38Z`, "C5: Coop acceptance evidence and release pins". Later game commits through `ae9dd750878c4046d43825fff1724c129c4c1fdb` (Marina Anchor, #17) did not change the vendored bundle. `node scripts/check-coop-sim-version.mjs` passes: Coop `main`'s bundle still matches hub pin commit `9a0b5d9f97460617b4b2bb8445dae6849f163d51`. This phase does not rewrite the Coop pin.

C5 could not run its own Nakama restart step or the wallet-fault half, and its ten-match p95 missed 25 ms while a browser soak was on a core. Both are re-run below with the soak off.

## Pin matrix

| Piece | Value |
|---|---|
| Hub parent | `8753d1c` (hub #123). Squash `dcc8e6b` (hub #122) |
| Coop game `main` | `ae9dd750878c4046d43825fff1724c129c4c1fdb` |
| Coop hub pin | commit `9a0b5d9f97460617b4b2bb8445dae6849f163d51`, protocol 1, state 1, fingerprint `f8705ec4b68e5643e7ce7e3f0014308e9546ddf43d55a506f4805e4091b07f1e`, bundle `28f9236d0df78c62cf600ad08c9924f8dd260b6948d7a73baf60230936934fac` |
| Coop loop | 20 Hz, 3 substeps, 60 Hz sim, snapshot 10 Hz, reconnect 15 s, match `sproto_coop` |
| SDK | `@metaverse/hub-sdk` 0.6.4, IIFE `e7626595184dc132e72ffd707c87149b266c7b3933d40670e55eb2fb0a64eda6` |
| Nakama / Postgres | `heroiclabs/nakama:3.41.0`, `postgres:16.8-alpine` |
| Goja | `github.com/dop251/goja v0.0.0-20261107161106-d6eaa50db8bc` |
| Node | `>=22` (`v22.23.4` on the evidence VM) |

A client whose protocol, sim, or fingerprint does not match gets `version_mismatch` and is not seated. The acceptance script saw that refusal (`coop.room_join` with `v: 0`). The game client is responsible for the refresh line. This hub does not serve a stale match as if it were current.

Pages (`github.io`) is static practice hosting only. `scripts/fetch-game-web.mjs` has no Pages URL for Coop. Online play needs this hub's Nakama.

## Flags

Separate switches. None of them is turned on by this change.

| Switch | Committed state | What it gates |
|---|---|---|
| Coop `ENABLED` | already true in the match module from H3-C | Authoritative `sproto_coop`. This phase does not edit that. |
| Boss rewards | server settlement, not a new public flag | Coop `srv_coop_boss_clear` stays server-authored. |
| `GAME_COOP_*` in `deploy/.env` | `0` | SharedArrayBuffer headers for one static tree. Not a launch flag. |

`deploy/scripts/check-env.sh` rejects `PUBLIC_LAUNCH` and `HUB_PUBLIC` in `deploy/.env`. Flags are rows in `game.server_flags`.

## What ran

Evidence VM: Linux, Intel Xeon, 4 cores, 16,780,623,872 bytes reported by the OS, Node `v22.23.4`. No discrete GPU. No staging hostname.

| Drill | Result |
|---|---|
| `npx tsx scripts/load/coop-acceptance.ts` | passed |
| `server/test/dup/audit.sql` | passed |
| `node scripts/check-coop-sim-version.mjs` | passed, main bundle matches the pin |

CI also runs the existing duplication suite, realtime suite and `coop-bots.ts`. Those gates are not loosened. The acceptance script is additional.

### Coop, soak off

Six accounts, one seat each, one private room.

| Measurement | Value |
|---|---|
| Hello round trip | 30, 31, 60, 61, 61, 61 ms. p95 61 ms |
| All six ready to start | 61 ms |
| Ping round trip | 31–62 ms. p95 62 ms |
| Snapshots in the next second | 13 on each socket |
| Handler sample on that match | n 28, p50 1 ms, p95 2 ms, max 5 ms, rewards 0 |
| Reconnect | new socket got a resume inside 15 s, `rewards` 0, `hostTakeover` 0, `acceptClientState` 0 |
| Ten one-seat matches, 8 s, no browser soak | worst p95 **2 ms** (gate stays under 25 ms). Every match p95 2 ms, max 5–7 ms, `over25` 0, rewards 0 |
| Ten six-seat matches, 8 s, after a Nakama restart, soak off | all 10 started. worst handler p95 **1 ms**. Every match p95 1 ms, max 3–8 ms, `over25` 0, rewards 0, `hostTakeover` 0. The 25 ms gate held. This is one 4-core VM, not a capacity promise |
| Process restart | 8.5 s until sessions worked. `coop.resume` with client `hp` / `lives` returned `rejected`. The six-seat and bench balances stayed put |

Wallet fault, the case C5 did not run:

- A clear paid 20 once (`07-moonkeep-bigswole`).
- Restarting Nakama left the receipt at 20 Tickets. The same clear did not pay again.
- Arming `earn.after_wallet` aborted settlement (`fault_injected`). Credits, receipts, eligibility, and the balance stayed 0.
- Clearing the fault paid once. A repeat did not pay again. Balance 20.

## Escrow audit

`server/test/dup/audit.sql` now also fails when:

- Coop receipt count or ticket sum disagrees with `srv_coop_boss_clear` ledger rows of delta 20

Fighter escrow is not part of the new check.

## Cache, transport, secrets

`deploy/Caddyfile`:

- HTML (`index.html` and other `.html`) is `Cache-Control: no-cache`, including `/sproto-coop-battle/`.
- Fingerprinted `index.<hash>.wasm`, `.pck`, and `.js` are `public, max-age=31536000, immutable`.
- `.wasm` is `Content-Type: application/wasm`.
- `/v2` and `/ws` are `Cache-Control: no-store` and reverse-proxy Nakama on `127.0.0.1:7350`. `/ws` is the WebSocket.
- TLS uses the Cloudflare origin certificate. HSTS and `X-Content-Type-Options: nosniff` are set.

Local Caddy (`server/Caddyfile`, port 8080) answered `OPTIONS /v2/healthcheck` with `204` and `Access-Control-Allow-Origin: *`, and a hub realtime socket connected through it. That is HTTP on localhost, not the production certificate.

`deploy/scripts/check-dist-secrets.sh` refuses the dev credential literals (`defaultkey`, `localhttpkey`, `localdb`, and the rest of that list), a PEM or OpenSSH private key, the SDK's mock hub, and, when `deploy/.env` is present, the live HTTP key, console password, and console signing key. It does not treat the English words `password` and `changeme` as dist secrets: the login UI contains the field name `password`. `check-env.sh` still rejects a secret whose value is one of those words. `deploy-game.sh` does not write `game.server_flags`.

## Rollback operators

Do this in order. Do not drop tables.

1. Leave login, the cabinet, and practice up. Matches that already started keep running until they end.
2. Keep `game.tickets_ledger`, `game.coop_receipt`, and `game.coop_eligibility`. A Coop receipt survives a process restart. A wallet fault during the credit leaves no partial row; the clear can pay once after the fault is gone.
3. Ship a build whose protocol, sim, fingerprint, and bundle sha match this matrix, or clients get `version_mismatch`.
4. Do not announce a public lobby.

## Client build env

Duel needs `VITE_NAKAMA_URL` at build time. If it is unset, that client opens `127.0.0.1:7350`. Coop's deployed page is the tree `deploy-game.sh` publishes; that script does not write a key into the page. The Coop build inlines the Nakama server key before the upload, the same way the hub build inlines `VITE_NAKAMA_SERVER_KEY` as `__NAKAMA_SERVER_KEY__`.

## Cost and alerts

Not measured on a staging host, so this does not state a CCU, a bill, or an alert that was not configured. Local observations only:

- One six-seat Coop match moved snapshots (about 22 KB across 14 snapshots in a short sample). The ten one-seat matches moved about 160–199 KB of snapshot payload each over 8 seconds. That is localhost JSON before WebSocket framing, not an egress invoice.
- CI cost of this phase is the existing duplication job plus the acceptance script (capped at 20 minutes). No new paid service was added.

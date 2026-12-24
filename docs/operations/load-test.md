# Load test

`npm run load:mixed` puts bots in the plaza, in The People's Bitcoin worlds, in Coop Battle matches and
in solo games at the same time. It measures how fast requests and running matches answer and whether
everybody gets in, and at the end it compares what each bot earned with its wallet.

**Never the live server.** Bots leave accounts behind, and nothing removes them. Use a temporary test
server of the same size, with its own address, new keys and its own builds, and delete it afterwards.
The scripts stop before the first request when the address is not this computer, unless
`--test-server` names exactly the same host. They cannot tell a test server from the live one: check the
name yourself. A tunnel from `127.0.0.1` to another server counts as this computer, so do not use one.

## Run it

On another computer than the server, in this repo after `npm ci`, with Node 22 or newer. First the test
server's key: run this line alone, paste the key and press Enter. The key does not show.

```bash
read -rs NAKAMA_SERVER_KEY && export NAKAMA_SERVER_KEY
```

Then, in the same terminal:

```bash
npm run load:mixed -- --url https://<test host> --test-server <test host> \
  --plaza 5 --pb 5 --coop 5 --solo 5 --ramp 10s --hold 60s --steps 0
```

This is a first try of about a minute. If it says `passed`, run it again with only `--url` and
`--test-server`: the defaults are the launch checklist's numbers.

| Option | Default | Meaning |
| --- | --- | --- |
| `--plaza`, `--pb`, `--coop`, `--solo` | 150, 100, 24, 26 | players in each part; 0 leaves it out |
| `--ramp` | `5m` | time in which they join |
| `--hold` | `2h` | time at that number |
| `--step`, `--steps`, `--step-hold` | 100, 7, `15m` | then this many more players, this many times, for this long each |

With the defaults it takes about 4 hours and ends at 1,000 players. The checklist gives the 300 players,
the 2 hours and the steps of 100. The ramp, the time per step and the last step are choices of this script.

What the bots do:

- **Plaza:** 3 of 10 walk, the others stand still. They stay the whole time. Every 5 seconds each one turns a
  little and times how long the plaza takes to show it.
- **The People's Bitcoin:** walk and chat, and fill one world before the next. They earn nothing.
- **Coop Battle:** play in rooms of four, match after match. The server pays them for each boss. The first
  boss takes a team about 7 minutes, so a shorter run says nothing about coop rewards.
- **Solo games:** sign in, plaza, portal, load, three saves, one win that pays, back, wallet. About once a
  minute. One win in four is sent twice, as a game does after a lost answer; it must pay once.

## While it runs

Every 30 seconds it prints the players in place, answer times, errors, lost connections and how often a
running match was silent. It stops by itself when more than 1% of the last minute's requests failed (and
at least 5), or when running matches stop answering, by the same rule. These count as errors too:

- a lost connection
- a player who is still turned away after a minute, for example because every world is full; before that it
  is only listed under `Not errors`
- a match that does not answer within 5 seconds, or that sends no picture for 5 seconds

The server's own numbers can only be read on the server. Keep this running there, as root in
`/opt/metaverse`, from the start. Add the containers up. `docker stats` counts one core as 100%, so divide
the processor by the number `nproc` prints:

```bash
nproc
while sleep 30; do date -u +%T; docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemPerc}}'
docker compose --env-file deploy/.env -f deploy/compose.yml exec -T postgres psql -U postgres -d nakama -Atc "SELECT count(*) FROM pg_stat_activity"
docker compose --env-file deploy/.env -f deploy/compose.yml logs --since 40s nakama | grep -iE 'loop avg|too slow|error|panic'
done | tee /root/load-test.log
```

End the test yourself when one of these is true:

- processor over 85% for 2 minutes, or memory over 75%
- any `too slow` line, or a People's Bitcoin `loop avg` over 180 ms
- more than 80 database connections

## End it early

Press Ctrl+C **once**. The tables with times and errors come at once, also when the test stops by itself. Then
the bots finish what they are doing and every wallet is read. That is quick on a healthy server and takes
at most four minutes: two for the bots and two for the wallets. When none of the first ten wallets can be
read, the rest are not tried. Pressing Ctrl+C a second time ends at once, with the result but without the
reward comparison, so the target number does not pass.

## Read the result

The report ends with `passed` or `NOT PASSED` for the target number, and for each step after it. The time in
which the players join counts too. A wrong reward counts against the target, whenever it happened.

| Passes when | Where |
| --- | --- |
| 95% of answers under 250 ms | `p95 ms` per part of the test |
| errors and lost connections under 0.1% | `errors %` per part of the test |
| all players in place | `in place` per part of the test |
| running matches fail to answer less than 0.1% of the time | `silent` under `Inside running matches` |
| no missing or double rewards | `Rewards` |
| processor under 70%, and none of the three stop rules above | only on the server; the report repeats the commands |

- The first table shows each kind of request. Use it to find what is slow; the limits apply to all
  requests together.
- `in place` counts the players who were in the plaza, a world, a match or a solo game. Short breaks between
  two games are fine. Whoever is away for more than a minute at a time does not count; in a short hold it is
  half of the hold, but at least 15 seconds. While players join, it counts who got in.
- `Inside running matches` waits for the match's next turn (50 ms in Coop Battle, 100 ms in the plaza, 200 ms
  in The People's Bitcoin), so its times have no limit. Compare the parts of the test: if a time climbs with
  more players, the matches are falling behind.
- `MISSING`, `DOUBLE` and `UNEXPECTED` name the bot, its account, the game and the reward's key. Several
  keys mean that it was one or more of these.
- `UNCLEAR` means it could not be decided, for example because the server never answered, or because a coop
  boss fell and no receipt came. It does not pass either. For Coop Battle, compare with what the server paid:
  `SELECT canonical_boss, tickets, created_at FROM game.coop_receipt WHERE user_id = '<account>'`.
- `WARNING: this computer was too busy` means the times are not the server's. Use a faster computer, or run
  the script on two with half the players each.
- Many errors with `HTTP 403` or `HTTP 429` at once can come from Cloudflare, if the test server sits
  behind it: all bots share one address. The hub's own limits are per player, and the bots stay under them.
- The last line, `MIXED_REPORT`, holds the same numbers for a script. The exit code is 0 only when passed.

## What it does not test

- Rewards in The People's Bitcoin, which come from its own server.
- Racer, Fighter, Duel, the arcade's coop rooms, chat rooms, friends and parties.
- Loading pages and game files, and real phones.

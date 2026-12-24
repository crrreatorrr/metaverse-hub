# Contract: items, inventory and rewards

Agreed 2026-12-23. Built by `hub-inventory` in Phase 2, with migration `0092_hub_inventory`.

What was there before 0092:

| Thing | Before |
|---|---|
| Relics | `game.relic_claim`, one row per account and Relic, 8 known ids |
| Other items | `game.item_owned`, one row per account and item, no quantity. Pets are rows here too: there is no pet table |
| History | `game.item_ledger`, append-only: a trigger refuses UPDATE and DELETE |
| Item rules | `game.item_rule`, 9 rows. `game.apply_event` reads them for five (game, event) pairs written into its body, so a new row for any other event does nothing |
| Held grants | A rule with `grant_hold` sends the item to `game.item_owned_pending`, by the trigger `item_owned_hold_pending`. Only `hub_life_medal` is held |
| What an account owns | `game.owned_item_ids()`: the starter staff, 22 written-out (item, Relic) pairs and `item_owned`, without the pending ones |
| Catalog | none. Names are in the plaza's code and in `server/data/follower-pets.json` |
| Worn items | only the plaza pet, in Nakama storage `loadout/hub` |

One bug is fixed on the way: when a Ticket cap refuses an event, `apply_event` returns before its item step. The player keeps the Relic and loses the item for good, because that answer is stored under the key.

The SQL blocks below ran in a review on Postgres 16.8, on top of 0090. The functions that are only described in words are in `server/modules/src/inventory.ts`, `sync_items` and `equip_item` among them.

The other contracts are [registry-sdk-touch.md](registry-sdk-touch.md), [sign-in-import.md](sign-in-import.md) and [social-travel.md](social-travel.md).

## 1. In brief

1. One catalog, `server/data/items.json`. Names, art and uses come from the server, so a rename needs no game release.
2. The four stores stay. They get columns. No row moves.
3. A browser can only trigger `reported` rules, and those can only give account-bound looks, pets and trophies. Server code can trigger both kinds.
4. A new reward is a row in the file, with no change to `apply_event`.
5. An account wears things per target: the plaza (`hub`) or one game. Something worn in the plaza also shows in each game that has a use for it.
6. A player who finished a goal long ago gets the item on the next visit.
7. The Hatchery door stays shut in this release.

## 2. Catalog

### 2.1 Rules for a row

| Field | Rule |
|---|---|
| id | `^[a-z][a-z0-9_]{1,47}$`. Never renamed, never used again. New ids start with a short game name; pets start with `pet_` |
| name | 1 to 40 characters, neutral. No real people, no characters owned by others. Clients show this name and never build one from the id |
| type | `relic`, `pet`, `wearable`, `trophy`, `title` or `effect` |
| source game | The game where it is earned, or null for the hub. For an item that comes with a Relic: the Relic's game |
| uses | Target → `{slot, kind, text}`. A target with no entry shows the item in the inventory and does nothing with it |
| max_qty | 1 for every row in this release |
| account_bound | true for every row in this release. There is no trading |
| mature | §2.5 |
| signedInOnly | Not in the file: the generator sets it when every rule for the item has an `srv.` event, which only a match on the hub's server sends. Guests cannot win those (§5.4), so the panel does not offer them to a guest. The Gavel is `verified` too, but a guest can finish its quest |
| status | `live`; `unreleased` (nobody is told how to get it); `retired` (rules no longer grant it; owners keep it). The panel lists only `live` items under "Still to earn" |
| art | `{icon?, model?}`, paths that start with `/` and are served by the plaza. A missing icon means the panel draws one for the type. A missing model means each game draws its own version |

The catalog has 68 rows: the nine in §5, and the rest in [Appendix A](#appendix-a-the-rest-of-the-catalog).

### 2.2 One source file

`server/data/items.json` holds `items`, `fromRelic` (item and Relic pairs) and `rules`.

| Command | Does |
|---|---|
| `npm run items` | `scripts/build-items.mjs` writes `server/modules/src/item_catalog.gen.ts` (namespace `ItemCatalog`) and `packages/hub-sdk/src/mock/items.gen.ts`. Both are committed |
| `npm run items:check` | Fails when a generated file is out of date. Part of `npm test` |

The generator also refuses:

- an id twice, or a row that breaks §2.1;
- a use for a target that is neither `hub` nor a registry game, or for a slot that is not in the table of §6.2. The one exception is `hub` → `pet`, for items of type `pet`;
- a mature flag that differs from §2.5;
- an item that comes only with retired Relics and is not `retired` itself;
- an art path with no file under `apps/hub/public`;
- a rule more trusted than the game's `trust` in the registry;
- a `reported` rule for an item that is not account-bound, or not a pet, wearable, trophy or effect;
- a rule for a Relic, a starter, an item in `fromRelic`, or an item that is sold;
- a rule with an empty `match`, or a stackable item without `day_limit`;
- a `live` item that nothing gives: no Relic, no starter, not on sale for a price, not in `fromRelic`, and no rule except a held one or one that `requires` an item that is not live itself. "Still to earn" would promise it to everyone.

New art or a corrected name is an edit to this file, `npm run items`, and a hub release. It needs no migration, and no list of files has to be kept by hand.

**The list in the mock is SDK source.** So after `npm run items` run `npm run registry`, and correct the counts in `packages/hub-sdk/test/inventory.test.ts`. The first change after an SDK release also sets the next version, with `-dev` ([registry-sdk-touch.md §7.1](registry-sdk-touch.md#71-the-command)). No game needs a new copy of the SDK for it: games get the list from the hub, and only the mock hub has one of its own.

### 2.3 Tables

Migration `0092_hub_inventory`, registered in `server/modules/src/inventory.ts`. First statement `SET LOCAL lock_timeout = '10s'`, last statement `SET LOCAL lock_timeout = DEFAULT`, as in 0090. Statements are plain template strings and can run twice, because the migration tests need both.

```sql
CREATE TABLE IF NOT EXISTS game.item_def (
  item_id       text PRIMARY KEY CHECK (item_id ~ '^[a-z][a-z0-9_]{1,47}$'),
  display_name  text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  item_type     text NOT NULL CHECK (item_type IN ('relic','pet','wearable','trophy','title','effect')),
  source_game   text REFERENCES game.game_ref (id),
  how_to        text NOT NULL DEFAULT '',
  art           jsonb NOT NULL DEFAULT '{}'::jsonb,
  uses          jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_qty       integer NOT NULL DEFAULT 1 CHECK (max_qty BETWEEN 1 AND 9999),
  account_bound boolean NOT NULL DEFAULT true,
  starter       boolean NOT NULL DEFAULT false,
  mature        boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'live' CHECK (status IN ('live','unreleased','retired')),
  sort          integer NOT NULL DEFAULT 1000
);

CREATE TABLE IF NOT EXISTS game.item_from_relic (
  item_id  text NOT NULL REFERENCES game.item_def (item_id),
  relic_id text NOT NULL,
  PRIMARY KEY (item_id, relic_id)
);
```

`item_owned` gets **no** foreign key to `item_def`. An unexpected id in production would fail the migration. An owned id without a catalog row stays owned, is logged once per boot, and is left out of the panel.

**The migration seeds 42 catalog rows**, `ON CONFLICT DO NOTHING`:

| Rows | Why they cannot wait for the boot step |
|---|---|
| 4 starters and the 29 items that come with a Relic, with their 30 pairs | `owned_item_ids()` reads them |
| the 9 items of today's 9 rules | `grant_rule_items` reads them. If the boot step fails and the operator goes back to the old server, a missing row would mean a finished level gives no pet, and that empty answer would be stored |

They are marked **S** in Appendix A. This copy is frozen; the boot step corrects names and texts later.

### 2.4 Boot step

`HubInventory.sync(nk, logger)` runs in `InitModule` right after `SprotoDuel.expireAllHeldAtBoot`. By then `game_ref` is filled, and held wagers are refunded even if this step fails. It sends the bundle's data to one SQL function, `game.sync_items(p_items jsonb, p_pairs jsonb, p_rules jsonb)`, so everything is written or nothing is.

- It takes an advisory lock and writes in id order, so two servers can start at once.
- Items and rules are inserted or updated, and only rows that differ are written. Pairs are inserted.
- It never deletes a row.
- It never writes `item_rule.enabled` or `item_rule.grant_hold` on a row that exists. A rule an operator switched off stays off after a restart.
- On failure it logs and throws, and the server does not start. Without the catalog, grants would silently give nothing.

### 2.5 Mature items

`mature` is true for exactly these six:

`genesis_shard`, `pet_moon_sproto`, `pet_sproto_pup`, `pb_gavel`, `pb_space_goggles`, `hub_v_coin`.

They are the items earned in The People's Bitcoin, the only game the registry marks mature. Looks and pets that merely come with the Genesis Block Shard (`hpos_skin_golden_sproto`, `nobu_golden_collar`, `duel_staff_moonward`, `pet_president`) are not mature.

| Place | When the account has not said yes to 18+ |
|---|---|
| `inventory.get`: `items`, `worn`, `shown` | Mature items are left out. In a session of a mature game nothing is left out |
| `profile.get`: `worn` | the same |
| `loadout.equip`: `slots` | Mature items are left out, as in `inventory.get`. The stored row keeps them |
| `inventory.get`: `catalog` | Not filtered, because it is the same for every account. The panel never draws a mature row when `matureOk` of the same answer is false. The item page of The People's Bitcoin shows every item that the hub lists as owned, because the game itself is 18+. There only rows of items that are not owned stay hidden without `matureOk` |
| Ownership, `init().items`, and the Relic and pet fields of `profile.get` | **Never filtered.** Players own and see these today. They must not vanish because a new question was not answered yet |
| What others see: `lookOf`, and with it `lk` in the plaza roster | Mature items are left out for every target except `peoples-bitcoin`, whoever is looking: it is the wearer's answer that counts |
| What others see: `pt` (pet) and `r` (Relics) in the plaza roster | **Not filtered**, as today. Everyone in the plaza, guests included, sees a Moon Sproto, a Sproto Pup and the Genesis Block Shard on the players who have them. Whether that stays is a question for the owner, §16 |

The account's answer is `account.matureOk` from [sign-in-import.md](sign-in-import.md). If it cannot be read, it counts as no.

## 3. Ownership and history

### 3.1 New columns

```sql
ALTER TABLE game.item_owned  ADD COLUMN IF NOT EXISTS qty integer NOT NULL DEFAULT 1 CHECK (qty >= 1);

ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS delta integer NOT NULL DEFAULT 1;
ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS event_type text;
ALTER TABLE game.item_ledger ADD COLUMN IF NOT EXISTS trust text CHECK (trust IN ('reported','verified'));
ALTER TABLE game.item_ledger ALTER COLUMN trust
  SET DEFAULT NULLIF(current_setting('hub.event_trust', true), '');
CREATE INDEX IF NOT EXISTS item_ledger_user ON game.item_ledger (user_id, seq DESC);
```

- The default is set in its own statement so that old rows stay NULL. NULL means an older row, a purchase or an operator.
- The default also labels Relic rows, without a change to `claim_event_relic`.
- Before the deploy, count `admin_revoke` rows in production. No code writes them, but one made by hand would now read as +1. If there is any, stop and ask the owner.

**No row moves.** Relics stay only in `relic_claim`. Pending rows stay pending. `pets.buy` and `loadout.set_hub` work as before.

### 3.2 `owned_item_ids`

Same name, arguments and return type.

```sql
CREATE OR REPLACE FUNCTION game.owned_item_ids(p_user_id uuid) RETURNS text[]
LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(array_agg(item_id ORDER BY item_id), ARRAY[]::text[])
  FROM (
    SELECT d.item_id FROM game.item_def d WHERE d.starter
    UNION
    SELECT f.item_id FROM game.item_from_relic f
      JOIN game.relic_claim c ON c.relic_id = f.relic_id AND c.user_id = p_user_id
    UNION
    SELECT o.item_id FROM game.item_owned o WHERE o.user_id = p_user_id
  ) u
  WHERE item_id <> '' AND NOT EXISTS (
    SELECT 1 FROM game.item_owned_pending p WHERE p.user_id = p_user_id AND p.item_id = u.item_id)
$fn$
```

The 30 pairs:

| Relic | Items that come with it |
|---|---|
| `hpos10i_core` | `nobu_clown_collar`, `pb_summon_speed_sproto`, `duel_staff_momentum`, `pet_speed_sproto`, **`pet_runner`** |
| `genesis_shard` | `hpos_skin_golden_sproto`, `nobu_golden_collar`, `duel_staff_moonward`, **`pet_president`** |
| `cones_tip` | `hpos_skin_nobu`, `pb_summon_nobu`, `duel_staff_nobu`, `pet_nobu` |
| `tinubu_crown` | `pb_summon_duelist_sproto`, `nobu_wizard_hat`, `hpos_cape_duelist`, `pet_duelist_sproto`, `duel_staff_fighter`, **`pet_wizard`** |
| `tidebreaker_belt` | `duel_staff_fighters_might`, `nobu_champions_crown`, `pb_summon_champion_sproto`, `hpos_skin_tidebreaker`, **`pet_fighter`** |
| `breakwater_coin` | `duel_staff_alien_ray`, **`pet_mecha`**, **`nobu_wizard_hat_2`**, **`hpos_skin_nobu`** |
| `dragon_scale` | `duel_staff_shooter`, **`pet_soldier`** |

The eight in bold are new here. The games and the pet list already give them, but this function did not know it.

**The new answer contains the old one.** Only these 11 ids may be new for an account:

- `pet_starter`, `pet_gorilla`, `pet_condor`, for everyone;
- `pet_fighter`, `pet_mecha`, `pet_president`, `pet_wizard`, `pet_runner`, `pet_soldier`, for the Relic's owner;
- `nobu_wizard_hat_2`, and `hpos_skin_nobu` without Cone's Tip, for a Breakwater Coin owner.

None of the 11 is a key of any hub gate.

### 3.3 Taking an item back

`game.revoke_item(p_user_id uuid, p_item_id text, p_note text) RETURNS jsonb`. For operators, in SQL. It is not an RPC.

1. Take the advisory lock `event:<user>`, the one every grant takes.
2. If the item is a Relic, a starter or comes with a Relic: `{"error":"not_revocable"}`. If the id is in no table: `{"error":"unknown_item"}`, because a note for a typing mistake would block nothing.
3. Delete the `item_owned` row **and** the `item_owned_pending` row.
4. Then **always** write one ledger row: `op = 'admin_revoke'`, `delta` = minus the owned quantity (0 when the account owned nothing), `source = 'admin: ' || p_note`. This row is what blocks later grants, so it is written also when the account has nothing yet.
5. Answer `{"revoked": <quantity>, "pending": <true or false>}`.

After that no rule grants the item to that account again, whether the revoke came before or after the goal. The player can still buy it, if it is sold. To undo a revoke, an operator inserts the `item_owned` row (source `meta`) and a `grant_item` ledger row with the same `ref_id`.

## 4. Reward rules

### 4.1 Trust

| | Verified | Reported |
|---|---|---|
| Who says it happened | Server code that ran or replayed it | The player's browser |
| May grant | Any item | An account-bound pet, wearable, trophy or effect |
| May never grant | – | Titles, Relics or Tickets through a new rule, anything that can be traded |

- Anyone with a browser console can forge a reported goal. No check here prevents that. The protection is that it only wins a look for the forger's own account.
- Relics and Tickets that browsers claim today keep their rules and caps.
- `trust` on a rule is the least trust it needs. Server code matches both kinds.
- The registry's `trust` is the ceiling: `verified` for The People's Bitcoin, Fighter, Racer, Arcade, Coop Battle and Duel; `reported` for HPOS10I, NOBU and Open World.
- **The three existing People's Bitcoin rules stay `reported` in this release.** Its browser events are refused anyway (`server_reason`), and its server matches both kinds. If they were `verified`, a hub rolled back to the old code would grant nothing for a finished quest, and the game would never report that quest again. Only the new Gavel rule is `verified`.

### 4.2 Rule columns

```sql
ALTER TABLE game.item_rule
  ADD COLUMN IF NOT EXISTS trust     text    NOT NULL DEFAULT 'reported' CHECK (trust IN ('reported','verified')),
  ADD COLUMN IF NOT EXISTS enabled   boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS qty       integer NOT NULL DEFAULT 1 CHECK (qty >= 1),
  ADD COLUMN IF NOT EXISTS day_limit integer CHECK (day_limit >= 1),
  ADD COLUMN IF NOT EXISTS requires  text[]  NOT NULL DEFAULT '{}';

UPDATE game.item_rule SET requires = ARRAY['pb_space_goggles'] WHERE item_id = 'hub_v_coin';
```

`requires` lists items the account must already own. It replaces the V Coin condition written into `apply_event`.

**There is no minimum session time.** A game sends a finished goal seconds after it opens. A time limit would refuse exactly the players who finished before this release, on every visit. The existing `too_soon` answer for Duel's bosses (`SprotoBossClaim`) stays as it is.

### 4.3 The grant function

Every item grant by rule goes through this function. The caller holds the `event:<user>` lock.

```sql
CREATE OR REPLACE FUNCTION game.grant_rule_items(
  p_user_id uuid, p_game_id text, p_event_id text, p_data jsonb
) RETURNS json LANGUAGE plpgsql AS $fn$
DECLARE
  v_verified boolean := COALESCE(current_setting('hub.event_trust', true), '') = 'verified';
  v_session  text := NULLIF(current_setting('hub.grant_session', true), '');
  v_day      date := (now() AT TIME ZONE 'utc')::date;
  v_out      text[] := ARRAY[]::text[];
  v_have integer; v_add integer; v_rows integer; v_used bigint; v_ref uuid; r record;
BEGIN
  FOR r IN
    SELECT i.item_id, i.qty, i.day_limit, d.max_qty
    FROM game.item_rule i
    JOIN game.item_def d ON d.item_id = i.item_id
    WHERE i.game_id = p_game_id AND i.event_type = p_event_id AND i.enabled
      AND i.match <> '{}'::jsonb AND i.match <@ COALESCE(p_data, '{}'::jsonb)
      AND d.status <> 'retired' AND NOT d.starter AND d.item_type <> 'relic'
      AND NOT EXISTS (SELECT 1 FROM game.item_from_relic f WHERE f.item_id = i.item_id)
      AND (v_verified OR (i.trust = 'reported' AND d.account_bound
                          AND d.item_type IN ('pet','wearable','trophy','effect')))
      AND i.requires <@ game.owned_item_ids(p_user_id)
      -- The hold trigger raises when there is no game session to note.
      AND (v_session IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM game.item_rule h WHERE h.item_id = i.item_id AND h.grant_hold))
      AND NOT EXISTS (SELECT 1 FROM game.item_ledger l
                      WHERE l.user_id = p_user_id AND l.item_id = i.item_id AND l.op = 'admin_revoke')
    ORDER BY i.item_id
  LOOP
    SELECT o.qty INTO v_have FROM game.item_owned o WHERE o.user_id = p_user_id AND o.item_id = r.item_id;
    v_add := LEAST(r.qty, r.max_qty - COALESCE(v_have, 0));
    CONTINUE WHEN v_add <= 0;
    IF r.day_limit IS NOT NULL THEN
      SELECT w.amount INTO v_used FROM game.earn_window w
        WHERE w.user_id = p_user_id AND w.bucket = 'item:' || r.item_id AND w.day = v_day;
      CONTINUE WHEN COALESCE(v_used, 0) >= r.day_limit;
    END IF;
    IF NOT v_verified THEN
      SELECT w.amount INTO v_used FROM game.earn_window w
        WHERE w.user_id = p_user_id AND w.bucket = 'items:reported' AND w.day = v_day;
      CONTINUE WHEN COALESCE(v_used, 0) >= 12;
    END IF;
    v_ref := gen_random_uuid();
    INSERT INTO game.item_owned (user_id, item_id, source, ref_id, qty)
      VALUES (p_user_id, r.item_id, 'event', v_ref, v_add)
      ON CONFLICT (user_id, item_id) DO UPDATE SET qty = game.item_owned.qty + EXCLUDED.qty
        WHERE game.item_owned.qty + EXCLUDED.qty <= r.max_qty;
    GET DIAGNOSTICS v_rows = ROW_COUNT;   -- 0 when the hold trigger moved it to pending
    CONTINUE WHEN v_rows = 0;
    INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id, delta, event_type, trust)
      VALUES (v_ref, p_user_id, 'grant_item', r.item_id, 'event', v_ref, v_add, p_event_id,
              CASE WHEN v_verified THEN 'verified' ELSE 'reported' END);
    INSERT INTO game.earn_window (user_id, bucket, day, amount)
      SELECT p_user_id, b.bucket, v_day, 1
      FROM unnest(ARRAY[CASE WHEN r.day_limit IS NOT NULL THEN 'item:' || r.item_id END,
                        CASE WHEN NOT v_verified THEN 'items:reported' END]) AS b(bucket)
      WHERE b.bucket IS NOT NULL
      ON CONFLICT (user_id, bucket, day) DO UPDATE SET amount = game.earn_window.amount + 1;
    v_out := v_out || r.item_id;
  END LOOP;
  RETURN to_json(v_out);
END
$fn$
```

It answers a sorted JSON list, `[]` when nothing was granted, as today. An `unreleased` item can be granted. Only `retired` blocks.

What today's 9 rules do does not change: each has a non-empty `match`, an account-bound pet or trophy, and no Relic. `hub_life_medal` still goes to pending. `hub_v_coin` still needs the goggles. Both are type `trophy`: any type outside the reported list would block them.

An item is either sold or granted by a rule, never both. A purchase holds the `economy:` lock and not `event:`, so the two could otherwise race.

### 4.4 `apply_event`

Same nine arguments and defaults, with `CREATE OR REPLACE` and no `DROP`, so the previous server still runs on the new database. Start from the body in `0083_ticket_wager_fixes`, or from the newest one if another migration has replaced it, and make three edits:

1. First statement of the body:

   ```sql
   PERFORM set_config('hub.event_trust',
     CASE WHEN current_setting('hub.event_trust', true) = 'verified' THEN 'verified' ELSE 'reported' END, true);
   ```

2. In the Ticket-cap branch, after `claim_event_relic`:

   ```sql
   v_items := game.grant_rule_items(p_user_id, p_game_id, p_event_id, p_data);
   v_response := v_credit || jsonb_build_object('relic_granted', v_relic IS NOT NULL, 'tickets', 0, 'granted_items', v_items);
   ```

3. Replace the whole item statement (`WITH sess AS … INTO v_items FROM led`) with:

   ```sql
   v_items := game.grant_rule_items(p_user_id, p_game_id, p_event_id, p_data);
   ```

Everything else stays: the lock, the stored answer that is returned before the session check, `session_closed`, the Ticket step, the insert into `game.idempotency`, and the `unique_violation` handler. In both branches the item list is in the stored answer, so the same key gives the same `granted_items` again.

### 4.5 Server entry points

```sql
-- apply_event, marked verified for this transaction only.
game.apply_server_event(p_user_id uuid, p_session_id uuid, p_game_id text, p_event_id text,
                        p_data jsonb, p_idem_key text, p_req_hash text) RETURNS jsonb

-- For a match result, where the player may have no open game session. Items only: no Relic, no Tickets.
game.award_event(p_user_id uuid, p_game_id text, p_event_id text, p_data jsonb,
                 p_idem_key text, p_req_hash text) RETURNS jsonb

-- claim_event_relic, marked verified. Coop Battle's Marina Anchor.
game.claim_server_relic(p_user_id uuid, p_session_id uuid, p_game_id text, p_event_id text, p_data jsonb) RETURNS text
```

All three are plpgsql and start with `PERFORM set_config('hub.event_trust','verified',true)`. The setting ends with the transaction. Do not set it from a CTE in the calling query: Postgres skips a CTE that nothing reads.

`award_event`, step by step:

1. Set the trust. Take the `event:<user>` lock.
2. Look up `(p_user_id, p_idem_key)` in `game.idempotency`. Found with another hash: `{"error":"idempotency_mismatch"}`. Found with the same hash: the stored answer.
3. No row in `users`: the account was deleted while the match ran. Return `{"granted_items":[]}` and store nothing. The ledger keeps a deleted account's first grant, so a second one would show as `item_over_max` for good.
4. Build `{"granted_items": grant_rule_items(…)}`, store it with rpc `inventory.award`, and return it.

A held item cannot be granted this way. It is skipped, because holding needs a game session.

```ts
namespace HubInventory {
  export interface AwardWho { userId: string; game: string }
  /** Server code only. Never throws: an error is logged and returned. */
  export function award(nk: nkruntime.Nakama, logger: nkruntime.Logger, who: AwardWho,
    eventId: string, data: { [k: string]: unknown }, key: string): { granted_items?: string[]; error?: string };
  /** May this account win an item? Guests may not. Throws when the account cannot be read. */
  export function mayWin(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean;
  /** What each account shows at one target, for rosters and lobbies. At most 100 accounts a call. */
  export function lookOf(nk: nkruntime.Nakama, userIds: string[], target: string): { [userId: string]: { [slot: string]: string } };
}
```

`award` refuses a game that is not `GameRegistry.isLive`, and event ids or keys over 80 characters. Its request hash is `sha256("inventory.award\n" + stable({eventId, data}))`. The callers go on when it fails, so the log line names the player: `item award <error> user <id> event <event> …`.

### 4.6 Who calls what

| Call | Trust | Change |
|---|---|---|
| `session.event` (browser) | reported | An event id that starts with `srv.` answers `server_reason`, next to the `CoopRewards.clientBlocked` check |
| `HubRpc.grantEvent` | verified | Calls `apply_server_event`. New last argument `trust?: "verified" \| "reported"`; `"reported"` calls `apply_event` as today. **The request hash must not change**: The People's Bitcoin reuses fixed keys |
| ↳ The People's Bitcoin world | verified | none |
| ↳ Arcade co-op, `paySeat` | **reported** | Passes `"reported"`. That match relays inputs and does not run the game |
| `StageRelics.grantCoopClear` | verified | Calls `claim_server_relic` |
| `HubInventory.award` | verified | New: Fighter, Racer, the Gavel catch-up |
| `HubEconomy.*` | – | none. A result that pays Tickets and an item makes two calls with two keys |

Events only the server may send start with `srv.`.

`failBody` in `rpcs.ts` copies a fixed set of fields. It must also pass `granted_items` when it is an array of strings. Then a cap refusal reads:

```json
{ "error": "daily_ticket_cap", "message": "daily_ticket_cap", "capLeft": 0, "dailyCapLeft": 0,
  "relic_granted": false, "tickets": 0, "granted_items": ["pet_presidential_sproto"] }
```

The SDK call still rejects. The ids are in `error.details.granted_items`, and the item is in `init().items` on the next visit. A real case: Duel's second boss pays 20 Tickets and gives Presidential Sproto.

### 4.7 Keys, caps, off switches

| Topic | Rule |
|---|---|
| Browser goal key | `goal:<event id>:<uuid>`. A new one per page load, and only while `init().items` lacks the item. A fixed key would be wrong: an answer stored before the rule existed would say "nothing" for ever |
| Server key | `srv:<item id>:<first 16 hex digits of sha256(match id)>`. The Gavel catch-up has no match and uses `srv:pb_gavel:<session id>`. At most 80 characters |
| What stops duplicates | The primary key (account, item). The idempotency key only makes a retry give the same answer |
| Reported cap | 12 items per account per UTC day. Exactly 12 items can be earned through reported rules today: five new ones and seven pets. So the cap never refuses a real player. The V Coin and the Life Medal are not among them, because nobody can get them yet. A test fails when a 13th is added without raising the cap. Items that are held or already owned do not use up the cap |
| God Mode | It blocks Tickets where it does today. For items see §5.2 |
| Switch one reward off | `UPDATE game.item_rule SET enabled = false …`. It survives restarts and releases |
| End a reward | Set the item to `retired` in the file |

## 5. The nine first items

### 5.1 Data

This is the content of `server/data/items.json` for these rows. The mock copies it. All have `maxQty` 1, `accountBound` true, `status` `live`, `starter` false. `art` is `{}` until a file exists.

| Id | Name | Type | Source | Mature | Sort | How to | Rule: game, event | Match | Trust |
|---|---|---|---|---|---|---|---|---|---|
| `hpos_speed_trail` | Speed Trail | effect | `hpos10i` | no | 200 | Collect all 8 emeralds in HPOS10I. | `hpos10i`, `hpos10i.emeralds_complete` | `{"count":8,"godMode":false}` | reported |
| `pet_kennel_pup` | Kennel Pup | pet | `nobu` | no | 210 | Free every dog in NOBU: Saviour Dog. | `nobu`, `nobu.kennel_complete` | `{"all":true}` | reported |
| `pb_gavel` | The Gavel | wearable | `peoples-bitcoin` | **yes** | 220 | Finish the quest The Way Out in The People's Bitcoin. | `peoples-bitcoin`, `pb.quest_complete` | `{"questId":"quest_way_out"}` | verified |
| `duel_warlock_robe` | Warlock Robe | wearable | `sproto` | no | 230 | Clear the Boss Gauntlet in Sproto Duel. | `sproto`, `sproto.gauntlet_complete` | `{"complete":true,"godMode":false}` | reported |
| `pet_scrapjaw` | Scrapjaw | pet | `sproto-open-world` | no | 240 | Beat Scrapjaw in Sproto Open World. | `sproto-open-world`, `openworld.boss_defeated` | `{"boss":"scrapjaw","godMode":false}` | reported |
| `racer_racing_stripes` | Racing Stripes | wearable | `sproto-racer` | no | 250 | Win an online race in Sproto Racer. | `sproto-racer`, `srv.racer.race_won` | `{"online":true}` | verified |
| `fighter_duelist_title` | Duelist | title | `sproto-fighter` | no | 260 | Win an online duel in Sproto Fighter. | `sproto-fighter`, `srv.fighter.duel_won` | `{"online":true}` | verified |
| `arc_the_remote` | The Remote | trophy | `sproto-arcade` | no | 270 | Finish the campaign in Sproto Arcade. | `sproto-arcade`, `arcade.campaign_complete` | `{"complete":true}` | reported |
| `marina_anchor` | Marina Anchor | relic | `sproto-coop-battle` | no | 160 | Clear stage 1, Tidebreak Marina, alone or online. | no item rule: today's Relic rule in `event_rule`, `sproto-coop-battle`, `coop.stage_clear` | `{"stage":1}` | both, see below |

**Marina Anchor counts as reported.** A browser can claim it from solo play, and that route stays. The Coop server grants it too. The history says which one it was.

Uses. `kind` is `look` except in the last row:

| Item | Target | Slot | Text |
|---|---|---|---|
| `hpos_speed_trail` | `hub` | `trail` | A speed trail behind you in the plaza. |
| | `sproto-racer` | `trail` | A speed trail behind your kart. |
| | `sproto-open-world` | `trail` | A speed trail when you run. |
| | `nobu` | `trail` | A speed trail behind Nobu. |
| | `sproto-fighter` | `nameplate` | A speed trail on your nameplate. |
| `pet_kennel_pup` | `hub`, `sproto-open-world`, `hpos10i` | `pet` | Follows you. |
| | `sproto-coop-battle` | `pet` | Follows you. It does not fight. |
| | `sproto-racer` | `passenger` | Rides in your kart. |
| `pb_gavel` | `sproto` | `staff_look` | Your staff looks like the Gavel. |
| | `sproto-coop-battle` | `weapon` | Your weapon looks like the Gavel. |
| | `sproto-fighter` | `nameplate` | A gavel on your nameplate. |
| `duel_warlock_robe` | `hub`, `sproto-open-world`, `sproto-coop-battle` | `outfit` | Wear the robe. |
| | `sproto-fighter` | `nameplate` | A robe pattern on your nameplate. |
| `pet_scrapjaw` | `hub`, `hpos10i`, `sproto-arcade` | `pet` | Follows you. |
| | `sproto-racer` | `passenger` | Rides in your kart. |
| `racer_racing_stripes` | `hpos10i` | `feet` | Striped shoes. |
| | `nobu` | `raft` | A striped raft. |
| | `sproto-arcade` | `vehicle` | Stripes on your vehicle. |
| `fighter_duelist_title` | `hub` | `title` | Shown with your name in the plaza, and in games that draw titles. |
| `arc_the_remote` | `hub` | `held` | Hold it in the plaza. |
| | `sproto` | `bolt` | Your bolts look like TV static. |
| `marina_anchor` | `sproto` | `staff_look` | Your staff looks like the Anchor. |
| | `sproto-racer` | `decal` | An anchor on your kart. |
| | `nobu` | `raft` | **`kind: "perk"`.** Saves you from one raft fall. Solo only. |

The Gavel does nothing inside The People's Bitcoin.

The two new pets also go into `PETS` in `pets.ts` (`live: true`; the counts in `assertCatalog` become 25 pets and 9 live) and into `follower-pets.json`. Every pet in that file needs a model, so until their own art lands they name `pet_nobu_base.glb` and `pet_sproto_base.glb`, which exist.

### 5.2 When a game sends a reported goal

`reportGoal` holds the event data, so a game cannot get it wrong. A game calls it at two moments: when the goal is reached, and after `init()` when its save shows the goal is done.

| Game | Goal is reached | The save shows it | God Mode |
|---|---|---|---|
| HPOS10I | `emeraldCount()` becomes 8 | 8 emeralds saved | does not count |
| NOBU | the "all dogs" milestone in `clearSettlement.js` | the same milestone in the save | **counts** |
| Duel | `recordWin()` returns `'complete'`. Not when `gauntletOutcome` becomes `'complete'`: that is set before God Mode and skipped bosses are checked | saved clears > 0 | does not count |
| Open World | `boss.scrapjaw.dead` is set | the same flag. A God Mode session saves nothing | does not count |
| Arcade | the story sets `got_remote` | the same flag | **counts** |

**Arcade can start at the last level,** so `got_remote` does not prove that the whole campaign was played. The rule stays as it is until the owner decides (§16). A stricter rule needs no new event: a rule matches when its own fields fit, and ignores the others. So Arcade sends what its save knows about the parts as `facts`, for example `reportGoal(sdk, init, 'arcade.campaign_complete', { parts: 3 })`, and the stricter rule is a change of `match` in `items.json`.

NOBU and Arcade save progress made in God Mode without marking it, so saved progress cannot be told apart and counts. This fits the hub's rule: God Mode blocks Tickets, not items. These two games do not pass `godMode` in `facts`: `reportGoal` would then send nothing (§10), and the item would come only on the next visit, from the save.

A goal may also be sent after a save was imported. It can only give an account-bound look or pet, and the import itself never grants anything.

### 5.3 A player who finished long ago

| Step | What happens |
|---|---|
| 1 | `init()` answers. `init().items` does not have the item, and the save shows the goal done |
| 2 | `reportGoal` sends the event with a new `goal:` key, seconds after the session opened |
| 3 | `apply_event` has no age check. The rule matches, and the item is granted with `granted_items: ["…"]` |
| 4 | The next `init().items` has the item, so nothing is sent again |

When the hub is older than this migration, step 3 answers with an empty list. The next visit uses a new key and gets the item.

**An event that waited on the device** goes out inside `init()`. When it gave something, the SDK reads the profile once more, so `init().items`, `relics` and `gates` have it, also when a cap refused its Tickets. The game does not send the goal again. If that second look fails, `init()` has the items that the answer to the event named. The next `init()` has the rest, such as the items that come with a Relic.

**`init().newItems`** says which of the ids in `init().items` that event has just brought, because in `items` they look like old ones. The game shows them right after `init`: `announceEarned(sdk, init, show, init.newItems ?? [])`.

- In it are the ids that the answer to a waiting event names, and those that the first look at the profile did not have. When the first try had reached the hub and only its answer got lost, the first look has the item already.
- An item that an answer names is in it also when a look failed or had no items, and when the hub did not answer a later row in time. An item that no answer names is found only by comparing the two looks. When the first look failed or had no items, such an item is in `items` without a line. When the second look failed or had no items, or a row got no answer in time, only the next `init()` has it.
- It is left out when nothing came. When no look had a list of items, `newItems` is there and `items` is missing or empty. The call above works then too.
- **A Relic is not in it.** It is in `init().relics`, and `announceEarned` does not show it. The items that come with the Relic are in `newItems`, but they never get a line of their own (§10.1).
- **It can name an item that the page before has shown already.** That happens when the answer to a goal got lost and the game then showed the item by its own id, or after a match: the event still waits on the device, and the next `init()` sends it. The line then comes a second time on the next visit. So a game calls `reportGoal` again before it calls `announceEarned`. That delivers the event, and the line comes once.
- It is there for one page load. The next `init()` has these ids in `items` only. When two `init()` calls run at the same time, the newer one has it, and each item once. When the newer one is refused or brings another player, the next `init()` of the same player on this page has it. In 0.17.0 it could be in both or in neither ([sign-in-import.md §15.1](sign-in-import.md#151-known-in-sdk-0170-repaired-in-0171)).

**An empty answer of `reportGoal` proves nothing.** It is also `[]` without a session, when the connection drops, on an older hub, and for an item that is already owned. To find out whether the goal has just given the item, call `reportGoal` again, which keeps its key, and then `announceEarned` with the item's own id, `announceEarned(sdk, init, show, ['pet_scrapjaw'])`: it asks the inventory, and shows the item when it is there and is new. An id in `init().newItems` is new too. For any other item from before this page it shows nothing: that one is in `init().items`. Call it only when `init().items` is not empty. Every account has the starters, so an empty list means that the hub could not read what is owned, and an old item would look new.

**Without a reload,** a goal that got no answer goes out again when the game calls `reportGoal` again: at the next save, and at the browser's `online` event ([sign-in-import.md §3.4](sign-in-import.md)).

### 5.4 Server hooks for the verified items

**Duelist**, `sproto_duel.ts`, in `close()` after the wager is settled. Award the winner when all of this is true:

- `winnerSeat` is set, and both players are signed in (`HubChat.isGuest` is false for each);
- the reason is `verified` or `time_up`; or it is `forfeit`, `state.simFrame` is at least 1,800 (30 s), and the winner has more `hp` than the loser in `state.game`.

`cancel()` awards nothing, so a match stopped for a desync gives no title. The forfeit rule means a loser cannot take the win away by leaving, and two accounts cannot trade instant forfeits.

**Racing Stripes**, `games/racer_match.ts`:

The rule is one function, `RacerMatch.stripesOf(rows, seats)`. It reads the result rows of the race host. Each row says how many ticks the kart raced (`raceTicks`, from GO to its finish or to the end of the race) and how many of those its player drove (`drivenTicks`). Both must be true:

- **The winner drove.** The row with place 1 is `human` and has a `finishUs`, and its player drove at least half of its ticks.
- **Somebody else raced.** At least one other row belongs to another account, and that player drove at least half of its ticks. This player may be too slow to finish, or leave near the end.

A row without the two numbers, from an older race version, does not count. A second seat of the winner's own account does not count either, and computer drivers never do.

In `clocks()`, in the block that runs once when the race has finished (it needs `nk` as a new argument), the match asks this rule and awards the winner. The winner and at least one of the others must be signed in. The `RESULT` message is held until this has run, in the same loop, so a game that reads the inventory on `RESULT` finds the item.

| Case | Stripes |
|---|---|
| The computer drove the race, and the player came back for the last stretch | no |
| A phone locked for a few seconds | yes |
| The other player joined and never drove | no |
| Two seats of the same account | no |

**Known limit:** a page that is open with hands off counts as driving, while its kart stands still. So a second account that only sits there counts. That is the same as two people who agree who loses, which §12 accepts: the prize is a look. `racer_online` is off, so nobody can earn the Stripes until the owner turns it on. The panel already lists them under "Still to earn": the catalog does not know the flag, and leaving them out would need a new release on the day it goes on.

**When an account cannot be read** at the end of a race or duel, `HubChat.isGuest` says "guest". `HubInventory.mayWin` asks again and throws, so the log names the player and the item that was not given.

**The Gavel**, live: the existing quest report from the People's Bitcoin world matches the new rule. No change.

**The Gavel**, catch-up: the world reports a quest once and never again, so players who already finished need this. In `games/pb_world.ts`, in `loadProfile(w)`, which runs once per join and has both the account and the session:

1. If the account has `pb_gavel` in `item_owned`, stop.
2. Read the stored character (`pb_character/main`, value `{save}`).
3. If `save.player.quests.quest_way_out.complete` is true, call

   ```ts
   HubInventory.award(nk(), state.env.logger, { userId: w.userId, game: "peoples-bitcoin" },
     "pb.quest_complete", { questId: "quest_way_out" }, "srv:pb_gavel:" + w.sid);
   ```

The whole step is inside `try/catch` and never changes what `loadProfile` returns.

That game imports no browser save today. If it ever does, `reportQuests` must skip the quests that came with the save. The world reports every complete quest it has not reported before, on each join, and that report is verified.

All award calls sit in `try/catch`. A failed award must not stop a match from ending.

## 6. What is worn

### 6.1 Storage

| Where | Holds | Written by |
|---|---|---|
| `game.loadout`, target `hub` | `title`, `trail`, `outfit`, `held` | a plaza session |
| `game.loadout`, one row per game | that game's slots | a plaza session, or that game's own session |
| Nakama storage `loadout/hub` | the plaza pet. No row means `pet_starter`, as today | `loadout.set_hub`, unchanged |

```sql
CREATE TABLE IF NOT EXISTS game.loadout (
  user_id    uuid NOT NULL,
  target     text NOT NULL,               -- 'hub' or a game id
  slots      jsonb NOT NULL DEFAULT '{}'::jsonb,
  seq        bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target)
);
```

### 6.2 Slots

| Target | Slots |
|---|---|
| `hub` | `title`, `trail`, `outfit`, `held` |
| `hpos10i` | `feet`, `pet` |
| `nobu` | `raft`, `trail` |
| `sproto` | `staff_look`, `bolt` |
| `sproto-fighter` | `nameplate` |
| `sproto-arcade` | `vehicle`, `pet` |
| `sproto-coop-battle` | `weapon`, `outfit`, `pet` |
| `sproto-open-world` | `trail`, `outfit`, `pet` |
| `sproto-racer` | `trail`, `passenger`, `decal` |
| `peoples-bitcoin` | none. It keeps its own bag |

- An item fits a slot only when its `uses[target].slot` is that slot.
- **Existing Relic looks, staves and summons ship with `uses: {}`.** Each game keeps its own choice for them, as today. If the hub accepted them, it would say "worn" and the game would show something else. So there is no slot for a body, back, head, neck or staff until a game reads it from here.
- The 24 existing pets have one use: `hub` → `pet`. That slot is not in the table above, because the plaza pet is chosen with `loadout.set_hub`.
- `staff_look` is drawn over the equipped staff. It never replaces it, and it is never sent to the duel simulation or to its staff check in `sproto_arena.ts`.
- `loadout` does not feed the Relic effects in `effects.ts`.

### 6.3 What a target shows

For each slot of the target:

1. The target's own row, if it names the slot. `null` means "nothing, on purpose".
2. Otherwise a thing worn in the plaza that has a use for this target and this slot. In order: trail, outfit, held, pet. The first one wins.
3. Otherwise nothing.

Then:

- **`title` always comes from the `hub` row and is added for every target.** It needs no use in the game.
- For the target `hub`, the plaza pet is added as `pet`. An account that never chose one has `pet_starter`, as today.
- Items the account no longer owns are dropped when read. "Owned" here is `owned_item_ids()` plus `relic_claim`, because Relics are not in that function.
- Mature items follow §2.5.

Example: Speed Trail and Scrapjaw are worn in the plaza, and the title is Duelist. In Racer the account shows `{"trail":"hpos_speed_trail","passenger":"pet_scrapjaw","title":"fighter_duelist_title"}`, and in Fighter `{"nameplate":"hpos_speed_trail","title":"fighter_duelist_title"}`.

### 6.4 What other players see

`HubInventory.lookOf` uses the rules of §6.3. A roster, lobby or party screen that shows someone else's look reads it there, and never believes a look sent by a client. In this release the plaza roster is the only one that does.

| Step | In `hub_match.ts` |
|---|---|
| A player joins | One call `lookOf(ids, "hub")` for all who join together, next to the read of their pets. The roster entry gets the answer as `lk`, slot → item id, **without `pet`**: the pet stays in `pt`. `lk` is left out when nothing is worn |
| The call fails | It is logged, and the player still joins, without a look |
| The look changes | After a write to the target `hub`, `loadout.equip` signals every plaza shard with `{"op":"look","u":userId}`, as `loadout.set_hub` does for the pet. The signal carries no look. The shard that has this player reads `lookOf([userId], "hub")` and sends the entry as a roster `upd` on its next loop. If that read fails, the old look stays |
| A player comes back within the rejoin grace | The slot keeps its look. A change in between has already reached it through the signal |

- The signal is best effort: a shard that misses it shows the new look on the player's next join.
- An entry replaces the older one as a whole. The plaza client reads a missing `lk` as nothing worn, so an older server works too, and it drops every value that is not a string.
- **Drawing:** the title is text, under the player's name. The robe, the trail and The Remote in the hand wait for their art. Their ids are in `lk` from the start, so adding the art needs no change on the server.

## 7. The Hatchery

**This release does not open the door, and must not.** The owner has not said what is behind it, and there is no room there.

- The migration does not touch `game.hub_gate`. `HATCHERY_KEYS` in `apps/hub/src/v2/sprotel-lines.ts` does not change.
- The door still needs all six: `arc_the_remote`, `duel_time_spirit_potion`, `pb_space_goggles`, `hub_v_coin`, `hub_life_medal`, `quantum_cell`. After this release only The Remote can be earned. The potion, the goggles and the cell have no source, the V Coin needs the goggles, and the Life Medal is held, so it never counts as owned.
- Do not set the gate to `enabled = false`. The server then leaves it out, and the plaza decides from its own list.
- A player with The Remote will notice something: the door answers with its "closer" hints, and Sprotel has lines about it. The door stays shut.

**The later release that ships the room** does all of this at once:

1. Changes the gate to `arc_the_remote`, `hpos_speed_trail`, `pet_kennel_pup`, `duel_warlock_robe`, `pet_scrapjaw`. Five solo goals: none is in the 18+ game, and none needs an opponent to be online.
2. Changes `HATCHERY_KEYS`, and in `sprotel-lines.ts` the three uses in `doorAsideLines` and the line test (`:494`, `:496`, `:589` on `main` today).
3. Removes the `locallyOpen` fallback for the Hatchery in `saga-doors.ts`, so only the server decides.

`HubGate.checkGate` is live code. `portal.enter` calls it for session gates and it keeps the V Coin game locked. The Hatchery is a portal gate and has no caller on the server.

## 8. Rules for every game

1. A shared item never changes ranked play, PvP, time trials, or any run that posts a score. Looks stay on; perks turn off.
2. A `perk` applies only in solo or private co-op play that posts no score.
3. A look never changes a hitbox, attack timing, how visible an attack is, the camera, or loading order.
4. A game never writes a shared item into its own save as owned. It asks the hub on each visit.
5. If the inventory is missing or slow, the game starts without it.
6. The hub does not know which modes are competitive. The game passes `competitive` to `usableHere`.
7. A game may read at any time, also while the player changes something, and draw what it gets. `getInventory()` waits for the changes under way, asks the hub, waits for the changes that began meanwhile, and puts the rows from their answers into its own.
   - `worn` and `shown` are never older than the last `equipItem` that the hub has confirmed. A change whose answer got lost may be missing until the next read. So may two rare ones: an 18+ item put on without the 18+ yes, over a plaza item that the slot shows (`shown` keeps the plaza item), and a change of the last player while `init` signs in the next one.
   - `items` and `matureOk` are from the moment the hub was asked. An item won and put on after that is in `worn` and `shown`, and in `items` from the next read on.
   - It waits at most five seconds for all changes together. With a hub that does not answer, a read takes that much longer than its request.
   - It rejects with `no_session` when the player changes meanwhile, or when `init` is called again. That includes a next player who comes through `redeemTicket` alone and leaves again without a call of their own.
8. Looks and pets are drawn behind the player, enemies, shots and dangers.
9. A game's Items page lists the items that this game gives, also those without a use there. A title is shown as text.

The People's Bitcoin keeps its own bag, bank and gear. Nothing in them enters the shared inventory. Its ranked sessions keep Relic effects on, as today (`effects.ts`); a new shared item must not use that exception.

## 9. RPCs

Errors are `{ "error": code, "message": text }`. Both new RPCs work for guests.

### 9.1 `inventory.get`

Any signed-in session. 30 calls a minute per account.

```ts
interface InventoryGetRequest { v: 1; catalogVersion?: string }   // the version the client already has
interface InventoryGetResponse {
  ok: true; v: 1;
  catalogVersion: string;
  catalog?: ItemDef[];                            // left out when the client has this version
  targetNames?: Record<string, string>;           // comes with the catalog: target → its name for players
  matureOk: boolean;                              // the account's answer, §2.5
  items: OwnedItem[];                             // each id once
  worn: {
    hub: WornRow;
    game: WornRow | null;                         // this session's game, null in the plaza
    games?: WornRow[];                            // plaza sessions only: each live game with a row, by id
  };
  shown: Record<string, string>;                  // slot → item id, §6.3, for this session's target
  serverTime: number;                             // ms
}
```

Types: `packages/hub-sdk/src/inventory.ts`.

- `catalogVersion` is the first 16 hex digits of the sha256 of `catalog` and `targetNames` in the bundle. Both are served from the bundle too.
- `targetNames` has "the plaza" for `hub`, and every live game that an item can be used in. The SDK holds no game's name, because HPOS10I scans it, so the hub sends them. The 18+ game is left out: every account gets this.
- A target that was never changed is `{ target, slots: {}, seq: 0, updatedAt: 0 }`. In `games` it has no row.
- `games` is for the items panel, which dresses the account for every game from the plaza. Without it, the panel could not tell after a reload whether a slot of a game was chosen, emptied on purpose, or never touched. The rules of §2.5 apply to its rows too.
- When an account has an item in two ways, it is listed once, with the first match of this table:

| `from` | Item | `qty` | `acquiredAt` |
|---|---|---|---|
| `relic` | in `relic_claim` | 1 | `claimed_at` |
| `event`, `store`, `migration`, `meta` | in `item_owned`: its `source` | `qty` | `acquired_at` |
| `derived` | comes with an owned Relic | 1 | the earliest `claimed_at` of those Relics |
| `starter` | everyone has it | 1 | null |

Pending items are not listed.

| Error | When |
|---|---|
| `unauthorized` | no account |
| `bad_json` | the body is wrong, or `v` is not 1 |
| `rate_limited` | over the limit |
| `inventory_unavailable` | a read failed. **Never answer an empty inventory instead**: the player would think the items are gone |

### 9.2 `loadout.equip`

60 calls a minute per account.

```ts
interface EquipRequest { v: 1; target: ItemTarget; slot: string; itemId: string | null; seq: number }
interface EquipResponse {
  ok: boolean; v: 1; target: ItemTarget;
  slots: Record<string, string | null>; seq: number; updatedAt: number;   // the stored row, without mature items when §2.5 hides them
  reason?: 'not_owned' | 'bad_slot' | 'stale_seq';                        // when ok is false
}
```

Checks, in this order:

| Check | Answer |
|---|---|
| Body, `v`, `seq` is a whole number > 0 | `bad_json` |
| `seq` is more than one day (86,400,000) ahead of the server's ms clock | `bad_json`. Without this, one huge `seq` would lock the row for good |
| `target` is `hub` or a live game | `bad_target` |
| A game session writes `hub` | `not_hub_session` |
| A game session writes another game | `wrong_game` |
| The slot is not in §6.2 for the target, or the item does not fit it. `hub` with `pet` is always this | `ok: false`, `bad_slot` |
| The game session is no longer open | `session_closed` |
| `seq` is lower than the stored one, or equal with other content | `ok: false`, `stale_seq` |
| `seq` is equal, and the slot already holds this | `ok: true`, nothing written |
| The item is not owned (§6.3) | `ok: false`, `not_owned` |
| Otherwise | written, `ok: true` |

- `null` empties the slot on purpose, so nothing from the plaza shows there.
- From `session_closed` on, the checks and the write are one plpgsql function, `game.equip_item(p_user_id, p_session_id, p_target, p_slot, p_item_id, p_seq)`, under the advisory lock `loadout:<user>`. `p_session_id` is null for a plaza session. It also locks the account's row in `users`, so a deletion waits for it, and answers `session_closed` when the account is gone.
- The player's 18+ answer is read after the write. So a "no" that was stored before the change leaves 18+ items out of `slots`, and a read cannot bring one back.
- Clients send the larger of the stored `seq` + 1 and the server's time, taken from `serverTime`. They do not use the device clock: one that runs a day ahead would be refused.
- `loadout.set_hub` keeps its own `seq` rule.
- After a write to the target `hub`, the plaza shards are told (§6.4). A refused or repeated call sends no signal. A signal that fails does not change the answer.

### 9.3 Changed RPCs

| RPC | Change |
|---|---|
| `profile.get` | Adds `worn`: the same as `shown` above, for this session's target. Left out when the read fails |
| `session.event` | `granted_items` can hold more than pets. `srv.*` answers `server_reason`. A cap refusal also carries `granted_items` |

`mapError` in `rpcs.ts` gets `bad_target`, `wrong_game` and `inventory_unavailable`.

There is no RPC for the history. It is for support and audits.

## 10. SDK and mock

Types: `packages/hub-sdk/src/inventory.ts` (sub-path `./inventory`) and `src/types.ts`. SDK 0.17.0.

| Name | Behaviour |
|---|---|
| `supports('items.v1')` | the inventory and equipping. Check it before showing a panel |
| `supports('rewards.v1')` | the new goals grant something. `reportGoal` does not need it |
| `getInventory()` | Keeps the catalog between calls, so it is downloaded once per version. Rejects with `inventory_unavailable` or a network error; the panel then keeps its last copy. Without a session: an empty inventory. Once the login of this visit has ended: `session_closed`, on every call, as for a save. An empty answer would read as "you own nothing". A new `init` is a new visit, like a reload: empty until it has a session |
| `equipItem({target, slot, itemId})` | Picks `seq` itself, from the hub's clock: the first change of a page reads the inventory when nothing has read it yet. Resolves with `ok: false` and a `reason` for a refusal the player can meet. Without a session: `ok: false`, `no_session`. Once the login has ended it rejects with `session_closed`. When a new session starts on the page, another player may have signed in: a change that still waits is not sent, and it and an open read reject with `no_session` |
| `init().worn` | What to draw at the start, with no extra call. It has ids only: their catalog rows come with `getInventory()`, and until then `usableHere` cannot tell a look from a perk. So draw the looks at once, and leave a perk off in competitive play until the inventory has loaded. NOBU does this for the Marina Anchor |
| `init().newItems` | the ids in `items` that a waiting reward has just brought (§5.3) |
| `reportGoal(sdk, init, goal, facts?)` | Does nothing when `init.items` already has the item. Does nothing with `godMode: true` in `facts`: that run does not count. Otherwise sends the event once per page load and resolves with the ids granted. **Never throws.** Without a session: `[]`. `facts` is what else the game knows, and goes out with the event data (§5.2) |
| `announceEarned(sdk, init, show, granted?)` | "You earned X", once per item (§10.1) |
| `earnedText(def, targetNames)` | the line on its own: "You earned Racing Stripes. Use it in HPOS10I, NOBU: Saviour Dog and Sproto Arcade." |
| `equipText(result)` | The line for what `equipItem` answered or rejected with, and `''` when the change is saved. The same words as in the plaza, except for the end of the session. The table is below |
| `ITEM_TEXT` | The words for a game's own menu: `worn`, `owned`, `locked`, `loading`, `failed`. `failed` is for a list that never loaded: a panel that has a last copy keeps it |
| `readLook(value)` | A look that came from another player, slot to item id, with everything else dropped. It is what the player says, so it is for drawing only |
| `usableHere(def, target, competitive)` | the use to apply, or null. A perk is null when `competitive` is true. A title is null in every game, because its only use is in the plaza: a game that draws name tags reads `init().worn.title` and takes the name from `defs` |

**Every way `equipItem` says no.** A `reason` comes with `ok: false`; a code comes with a rejection. `equipText` knows all of them:

| `reason` or code | Comes as | Text |
|---|---|---|
| `not_owned` | `reason` | "That item is not on this account, so nothing changed." |
| `bad_slot` | `reason` | "That item cannot be worn there, so nothing changed." |
| `stale_seq` | `reason` | "This was changed on another screen. Here is what is saved now." |
| `no_session` | `reason`; a code when another player signed in on this page meanwhile | "You are not connected to the hub, so nothing changed." |
| `session_closed` | code | "Your hub session has ended, so nothing changed. Sign in again." |
| `unsupported` | code | "The hub does not have items yet, so nothing changed." |
| `rate_limited` | code | "That was too many changes at once, so this one was not saved. Wait a minute." |
| `bad_json`, `bad_target`, `wrong_game`, `not_hub_session` | code | A mistake in the game's call. Reads as the next row |
| anything else, a lost connection above all | code or `TypeError` | "The hub did not answer, so this change may not be saved." |

Every ending during the visit arrives as `session_closed`; `sessionState()` has the reason. A page that loaded after a sign-out has no session, so it gets `no_session`.

| Goal | Event data | Item |
|---|---|---|
| `hpos10i.emeralds_complete` | `{"count":8,"godMode":false}` | `hpos_speed_trail` |
| `nobu.kennel_complete` | `{"all":true}` | `pet_kennel_pup` |
| `sproto.gauntlet_complete` | `{"complete":true,"godMode":false}` | `duel_warlock_robe` |
| `openworld.boss_defeated` | `{"boss":"scrapjaw","godMode":false}` | `pet_scrapjaw` |
| `arcade.campaign_complete` | `{"complete":true}` | `arc_the_remote` |

### 10.1 "You earned X"

`announceEarned` calls `show({ def, text })` once for each item the player has just earned in this game. The game draws the message.

| When the game calls it | What it does |
|---|---|
| A match or a stage is over: `announceEarned(sdk, init, show)` | Asks for the inventory 2 and 6 seconds later, because the hub's server may grant the item after the page has the result. Shows the items of this game that are new. Nothing for a guest: a guest wins nothing in a match. The Gavel, which a guest can get, then shows up in the plaza without a line |
| After a goal: `announceEarned(sdk, init, show, await reportGoal(…))` | Asks at once, and once more 4 seconds later if one of these items is still missing. For these items only, and for guests too, because a guest does get them |
| Right after `init`: `announceEarned(sdk, init, show, init.newItems ?? [])` | The same, for what a waiting reward has just brought (§5.3). Without `?? []` it would be the call after a match. That call never shows an id from `newItems`: the match did not bring it |

**The line can be missing. The item never is:** it is in the plaza's Items page.

| When | What to know |
|---|---|
| The connection drops while a goal is sent | `reportGoal` resolves with `[]`, and the SDK keeps the event. A game that calls both again on the same page, for example at the next menu, gets the item and the line. Otherwise the next visit delivers the event before `init` resolves, and the item is in `init.newItems`: the call right after `init` shows the line |
| The hub gives the item after the page was closed, for example when its server judges a match late | The next visit has it in `init.items`, and nothing tells it from an old one. A game that expects a certain item remembers on the device that it waits for it, and leaves that id out: `announceEarned(sdk, { ...init, items: init.items.filter((id) => id !== waiting) }, show, [waiting])`, only when `init.items` is not empty. When `show` was called it forgets the mark. The People's Bitcoin does this |
| `init` sent a waiting goal too early (`too_soon`), and the SDK sends it again later in the visit | `init` has answered by then, so nothing names the item as new. The next visit has it in `init.items`, as an old one. A game that expects a certain item calls `reportGoal` again and then `announceEarned` with the item's own id (§5.3) |
| `init` could not read the profile | After a goal the line still comes. After a match it does not, because nobody can tell a new item from an old one |
| The player leaves within the 6 seconds after a match | No line |

- **A test that nothing is announced waits for the second look,** 4 seconds after the call for a goal and 6 seconds after the one for a match. Fake timers do. A test that looks earlier passes wrongly.
- **Once:** what `init` listed (items and Relics, without `newItems`), or what was shown before in this page, is not shown again. So it is once per account, with nothing stored on the device. It comes twice only on two pages that are open at the same time, and after a lost answer: on the next visit, when the game did not call `reportGoal` again (§5.3).
- It does nothing offline, without a session, on a hub without `items.v1`, and when the session ends or another player comes while it waits. It compares the player with `init.playerId` before and after each read, because `redeemTicket` changes the player without an end of the session. So after `redeemTicket` a game calls `init` again, and passes that result: with the one from before, another player gets no line. An error of the hub never reaches the game.
- A Relic is an item too. A game with its own Relic message skips `def.type === 'relic'`. The items that come with a Relic are never announced on their own.
- The pets from before this release are items too: Honk and Spiral Sproto in HPOS10I, Mecha and Conehead Sproto in NOBU, Presidential Sproto in Duel. A game that already has a message for one of them skips it by `def.id`, or drops its own message. Else the player reads it twice.
- It is in `@metaverse/hub-sdk/inventory`, in the root import, and on `HubSDK` for the games that load the classic script.
- After a match it needs `init.account`, to know that this is no guest. That field comes with `hub-identity`; until then nothing is shown.

The server names the features with `HubFeatures.add("items.v1")` and `HubFeatures.add("rewards.v1")` in `inventory.ts`. Neither has a flag; a single reward is switched off on its rule.

**Mock:** `src/mock/items.ts`, one area of `createMockHub()`.

| Call | Mock server |
|---|---|
| Catalog and rules | `items.gen.ts`, from the same file as the server. Until the generator exists, a copy of §5.1 |
| `session.event` | Applies the reported rules. Same key: the same answer, the granted items included |
| `srv.*`, and any event from `peoples-bitcoin` | `server_reason` |
| Ticket cap on an event with an item | The refusal carries `granted_items`, and the item is owned |
| `loadout.equip` | The checks of §9.2 |
| Verified items | Only a test can hand them over: `hub.player().give(id)` |
| A test's own rows | `createMockHub({ items: [{ id, uses, … }] })` ([registry-sdk-touch.md §5.2](registry-sdk-touch.md)) |

Samples: `packages/hub-sdk/contract/items.json`. The standalone mode of `createHubSdk()` has no items: `supports('items.v1')` is false.

## 11. Older games, older hub

| Case | Result |
|---|---|
| Game on SDK 0.12.0 to 0.16.1 sends a new goal with `reportEvent` | Works. The game writes the `goal:` key and the event data itself |
| It reads `granted_items` or `init().items` | Works. New ids are plain strings |
| It gets `worn` | Ignored |
| The game has no panel yet | The player can equip for that game in the plaza |
| The game ships before the hub | The event succeeds and grants nothing. The next visit grants it |
| **Hub rolled back after the migration** | Safe. `apply_event` keeps its arguments, and the old code runs. All reported rules still grant, the People's Bitcoin pets included. The one gap: The Way Out finished during the rollback gives no Gavel until the hub is forward again and the player joins |

The migration is additive: do not register it with `breaksOlder`.

`trust_event_seq` must stay off. No SDK sends `seq` with an event, so the flag would refuse every goal.

## 12. Abuse cases

| Attempt | What happens |
|---|---|
| Forge a reported goal in the console | Accepted, once. An account-bound look for that account, no Tickets, no Relic, no title |
| Send `srv.fighter.duel_won` from a browser | `server_reason`, nothing stored |
| Send `pb.quest_complete` from a browser | `server_reason` |
| Same key again | The stored answer, `granted_items` included. No second ledger row |
| Same key, other data | `idempotency_mismatch` |
| New key, item already owned | `granted_items: []` |
| Another game's event | No rule matches: `granted_items: []` |
| An item id or amount in the event data | Ignored. Both come from the rule |
| A reported event that matches a verified rule | Nothing granted |
| `"godMode": true` for HPOS10I, Duel or Open World | `granted_items: []`. NOBU and Arcade: granted, §5.2 |
| Many goals from a script | 12 reported items a day per account. Gates stay locked for guests |
| Two accounts trade instant forfeits for Duelist | No award before 30 s of play |
| A loser quits to deny the title | The winner still gets it after 30 s, if ahead on hp |
| A loser quits to deny the Stripes | The winner still gets them when the loser drove half of the race. In a race with others, any one of them is enough |
| A race against computers, or against one's own second seat | No award |
| Two real accounts agree who loses | Possible, and accepted: the prize is a look |
| Equip something not owned, or in a wrong slot | `not_owned` or `bad_slot`. The stored row does not change |
| Two tabs equip at once | The call with the higher `seq` always counts. The other succeeds if it arrives first. If it arrives second, it gets `stale_seq` with the stored row, also when it was for another slot |
| Store a huge `seq` | `bad_json` |
| A game page changes the plaza look, or another game's | `not_hub_session` or `wrong_game` |
| Claim a look in a roster or lobby | Ignored. Others see only what the server's `lookOf` says |
| Put items in a cloud or imported save | Ignored. Saves never grant items |
| Reach a Ticket cap on an event with an item | Tickets refused, item granted |
| Earn an item after a revoke, for the first time or again, or wait for its pending row | No grant. The pending row is gone too |

## 13. Tests

**`server/test/pg/inventory.test.ts`**, on real Postgres:

| Test | Proves |
|---|---|
| `owned_item_ids()` before and after 0092, for a new account, **one account per single Relic**, one with all Relics, one with every pet | The new answer contains the old one, and only the 11 ids of §3.2 are new. An account with every Relic would hide a wrong pair |
| Rows of `relic_claim`, `item_owned`, `item_owned_pending` and `item_ledger` | The migration changes none. Running it twice changes nothing |
| The 9 old rules, before and after 0092 | The same items, the same answer, the same rows |
| Every rule of §5.1 | One grant, one ledger row with the right `trust`, nothing on a second key |
| The same key after a grant, and after a Ticket-cap refusal | The same answer, `granted_items` included, also when the session has closed since |
| A Ticket cap on Duel's second boss | The pet is owned, and the RPC answer has `granted_items` |
| A goal sent in the first second of a session | Granted |
| A verified rule through `apply_event` | Nothing |
| A reported rule for a title, or for an item that is not account-bound | Nothing |
| `hub_v_coin` without the goggles; `hub_life_medal` | Nothing; pending |
| `award_event` with an event that has a held rule | Skipped, no error |
| `award_event` after the account was deleted | Nothing granted, no ledger row |
| An account deleted while the server is rolled back to 0091 | Its `loadout` rows go too |
| The Hatchery for an account with `arc_the_remote`, `hpos_speed_trail`, `pet_kennel_pup`, `duel_warlock_robe` and `pet_scrapjaw` | **Locked.** Also for a guest |
| Items that a reported rule can grant, without held ones and those whose `requires` nobody can meet | At most 12 |
| The old module (`reload` with a transform) on the new database | Moon Sproto and Sproto Pup are still granted |
| Boot step: twice; with a switched-off rule; with a broken row | Nothing written the second time; still off; the server does not start |
| Revoke an owned and a pending item, then earn it | Gone, one ledger row, no new grant |
| Revoke an item the account does not have, then earn it | One ledger row with `delta` 0, no grant |
| `loadout.equip` | Every row of the table in §9.2. Two calls at once with `seq` n and n + 1: the row ends with n + 1 |

**`server/test/dup/inventory.ts`**: 20 parallel calls with one key, and 20 with different keys, leave one item and one ledger row. A revoke in parallel with a goal leaves no item.

**`audit.sql`**:

- `derived_item_owned` reads `item_from_relic` and the Relic rows of `item_def`, not a list.
- `duplicate_item_grant` becomes: the sum of `delta` over `grant_item`, `purchase` and `admin_revoke` equals `qty` for each owned item. Counting `grant_item` rows would report a revoke that was undone.
- `item_lost` is new: an item whose ledger rows add up to 1 or more, and that the account does not own. Accounts that are no longer in `users` are left out. An `admin_revoke` row written by hand before 0092 counts as +1, so look for those first (§3.1).
- `item_over_max` is new: the ledger gave an account more of an item than its `max_qty`, or more than 1 of an id that is not in the catalog. It also looks at accounts that are deleted. An `admin_revoke` row from before 0092 counts as +1 here too.
- `item_regranted` is new: a `grant_item` row with an `event_type` that came after an `admin_revoke` row of the same account and item. The operator who returns an item writes no `event_type`.
- On a database from before 0092 the audit does the old checks, and says which new ones it leaves out.
- `pg/item_audit.test.ts` breaks each of them once and expects the audit to fail.

**Unit and game tests**

| File | Cases |
|---|---|
| `unit/inventory.test.ts` | request checks, both kinds of session, the order in §6.3, the title in every target, mature items hidden and shown, a failed read is `inventory_unavailable` |
| `unit/hub_match.test.ts`, `apps/hub/test/net.test.ts` | `lk` at join, without the pet and without mature items; the `look` signal changes it for everyone in the shard; `lookOf` fails: the player joins without a look; an entry with no `lk` |
| `unit/item_catalog.test.ts` | the rules of §2.2; no name or how-to text contains a word from a list of real people |
| `unit/sproto_duel_*.test.ts` | awards for `verified`, `time_up`, and `forfeit` after 30 s with more hp; none for an early forfeit, one with less hp, a draw, a cancel, a guest |
| `games/racer_match.test.ts` | the rule of §5.4 on its own, case by case; one award per race, before the `RESULT`; an account that cannot be read |
| `games/pb_world.test.ts` | the catch-up grants once, and changes nothing in the profile when it fails |
| SDK | every case of `contract/items.json` on the mock; `reportGoal` never throws; `usableHere` drops perks |
| Each game | with every shared item equipped, a ranked, PvP or time-trial run gives the same result as with none |

**Existing tests that change:** `unit/item_grant.test.ts` is removed. `unit/follower-pets.test.ts`, `unit/rpc_errors.test.ts`, `dup/pets.ts`, `dup/hub_gate.ts`, `dup/hold.ts` and `dup/migrations.ts` are updated.

## 14. Files and order

[phase-2-files.md](phase-2-files.md) names the one owner of every shared file. This session is `hub-inventory`, with migration 0092.

| File | Change |
|---|---|
| `server/modules/src/inventory.ts` | **New**, `HubInventory`: both RPCs, `award`, `lookOf`, `sync`, the features, migration 0092. In `tsconfig.json` after `pets.ts`, `features.ts` and `item_catalog.gen.ts` |
| `server/data/items.json`, `scripts/build-items.mjs`, `item_catalog.gen.ts`, `packages/hub-sdk/src/mock/items.gen.ts` | **New** |
| `packages/hub-sdk/src/mock/items.ts`, `contract/items.json` | The items area of the mock, and its samples |
| `server/modules/src/item_grant.ts`, `loadout.ts` | Removed. The first checks for exactly 7 rules; the second was never compiled and has wrong ids |
| `server/modules/src/store.ts` | Left alone and uncompiled |
| `pets.ts`, `server/data/follower-pets.json`, the generated `pet_catalog.ts` | Two pets |
| `rpcs.ts` | `sessionEvent`, `grantEvent`, `failBody`, `profile`, `mapError` |
| `sproto_duel.ts`, `games/racer_match.ts`, `games/pb_world.ts`, `games/arcade_coop.ts`, `games/stage_relics.ts` | One hook or argument each |
| `server/modules/src/hub_match.ts` | `lk` in the roster entry, and the `look` signal, §6.4 |
| `apps/hub/src/net/{plaza,protocol,remoteWorld}.ts` | Read `lk` and keep it with the remote player |
| `apps/hub/src/remotes.ts` | The title under the name. `hub-touch` owns this file and merges first |
| `main.ts`, `tsconfig.json` | Two RPCs, the boot step, the file list |
| `apps/hub/src/menu.ts` | The panel in the `items` tab, and two pets. It works by tap alone and at phone width |
| `apps/hub/src/core/relics.ts`, `menu.ts`, `config.ts`, `apps/hub/play/sproto/`, `README.md`, and Sproto Duel's `goal` in `registry/games.json` | The neutral names of §16 |
| `docs/CONTRACTS.md`, `docs/migration-allocations.md` | 0092, the new RPCs |

**Order:** the registry (0090), `hub-identity` (0091), then this migration and server, then the SDK release, then the games one by one. HPOS10I and Coop Battle go first. The migration runner refuses an id below the highest one already applied; if this area is ready before 0091, the two numbers are swapped before merging.

**Art still needed:** Kennel Pup, a small Scrapjaw (the boss model has about 19,000 triangles), the robe, the trail, The Remote in the hand, the stripes and the icons. None of it blocks the server.

Kennel Pup and Scrapjaw stand on shared bodies until then and have no box in `apps/hub/src/v2/pet-clearance.json`, so an arm can pass through a wall. Whoever adds the final models measures them. `pet_duelist_sproto` and `pet_sproto_pup` have no box either.

## 15. What the other areas rely on

| Area | Agreement |
|---|---|
| Sign-in and import | A guest who signs up keeps the same account id, so no item moves. Import never grants an item; the game may send its goal afterwards (§5.2) |
| | Deleting an account: `hub-identity` does it, and [sign-in-import.md §4.10](sign-in-import.md#410-deleting-an-account) lists every table. Its function deletes `item_owned` and `item_owned_pending`. This area adds `HubInventory.erase(nk, userId)`, which deletes the `loadout` rows, and its one call there. A server that is rolled back to 0091 has no such call, so 0092 also replaces `game.account_erase_run` with the same body and one line more: `DELETE FROM game.loadout WHERE user_id = p_user;`. `inventory_migration.test.ts` compares the two bodies, so a change in 0091 has to come into 0092 too. `item_ledger` and `relic_claim` stay |
| Friends, parties, travel | They show no worn items in this release. A screen that does so later reads `HubInventory.lookOf`. Travel carries no items: the next game reads them at `init()` |
| | Party rooms count for Duelist and Racing Stripes like any other room |
| Registry | `game.game_ref` exists before 0092. Its `trust` is a ceiling, §4.1 |

## 16. For the owner to confirm

The release ships with these values. Each can change later in `items.json`, without a migration.

**Mature:** the six ids in §2.5.

**A question: 18+ pets and Relics in the plaza.** Today every player in the plaza, guests included, sees the pets Moon Sproto and Sproto Pup and the Genesis Block Shard on the players who have them. This release keeps that. The other choice is to leave them out of the roster for everyone who looks: then players who show them today look bare to others. That would be a small change in `pets.ts` and `hub_match.ts`, not in `items.json`.

**Names that change.** The id stays the same.

| Id | Shown today | From this release |
|---|---|---|
| `tinubu_crown` | Tinubu's Crown, "Defeat Tinubu." | **Archmage's Crown**, "Beat the last boss of the Boss Gauntlet." |
| `pet_presidential_sproto` | "Sproto Duel: defeat Obama" | "Win the second fight of the Boss Gauntlet." |
| `breakwater_coin` | "Beat Fat Head Dave at Tidebreak Marina, the first story boss." | "Beat the first story boss at Tidebreak Marina." |

**Where the hub shows the old Crown name today**, all changed by this session:

| File | Text |
|---|---|
| `apps/hub/src/core/relics.ts` | the Relic's name, "Defeat Tinubu.", "Tinubu's Crown aura" |
| `apps/hub/src/menu.ts` | "Relic: Tinubu's Crown", on two pets |
| `apps/hub/src/config.ts` | "Requires Tinubu's Crown.", under the Fighter Staff in the menu |
| `registry/games.json` (`goal`; before the registry merges, `apps/hub/src/game-list.ts`) | "Defeat Tinubu for Tinubu's Crown" |
| `apps/hub/play/sproto/index.html`, `main.ts` | the practice page: four texts |
| `README.md` | the list of Relics |

A test in `apps/hub/test` searches `apps/hub/src`, `apps/hub/play` and `registry` for "Tinubu's Crown" and finds nothing. The playable characters called Tinubu in `config.ts` keep their names.

The old Crown name is also written in the games (NOBU's wardrobe, Racer, Arcade, Duel). They change with their own SDK update. Boss names inside Duel are not part of this contract.

**Names to judge:** every name in §5.1 and Appendix A. "Pepe Bull", "Coom Sproto" and "Hopium Sproto" are shown to everyone today.

**Later, and only the owner decides:** what is behind the Hatchery, and when `racer_online` turns on.

## Appendix A: the rest of the catalog

All rows: `max_qty` 1, account-bound. **S** = seeded by the migration (§2.3). With §5.1 this makes 68 rows.

**Relics.** `uses` is `{}`. `marina_anchor` is in §5.1.

| Id | Name | Source | How to | Status | Sort |
|---|---|---|---|---|---|
| `hpos10i_core` | HPOS10I Core | `hpos10i` | Clear Retro Rush Hills, act 1. | live | 100 |
| `genesis_shard` (mature) | Genesis Block Shard | `peoples-bitcoin` | Finish the tutorial quest. | live | 110 |
| `cones_tip` | Cone's Tip | `nobu` | Defeat Cone. | live | 120 |
| `tinubu_crown` | Archmage's Crown | `sproto` | Beat the last boss of the Boss Gauntlet. | live | 130 |
| `tidebreaker_belt` | Tidebreaker Belt | `sproto-fighter` | Win the first Story fight. | live | 140 |
| `breakwater_coin` | Breakwater Coin | `sproto-arcade` | Beat the first story boss at Tidebreak Marina. | live | 150 |
| `dragon_scale` | Dragon Scale | `sproto-shooter` | No longer earned. | retired | 170 |

**Pets.** Type `pet`, one use: `hub` → `pet`, look, "Follows you." `art.model` is `/world/v2/pets/<id>.glb`; all 24 files exist. Sort goes from 300 in steps of 10, in this order.

| Id | Name | Source | How to | |
|---|---|---|---|---|
| `pet_starter` (starter) | Spark | hub | Everyone has it. | S |
| `pet_gorilla` (starter) | Gorilla | hub | Everyone has it. | S |
| `pet_condor` (starter) | Condor | hub | Everyone has it. | S |
| `pet_pepe_bull` | Pepe Bull | hub | Sold in the plaza for Tickets. | |
| `pet_honk_sproto` | Honk Sproto | `hpos10i` | Clear Retro Rush Hills, act 2. | S |
| `pet_spiral_sproto` | Spiral Sproto | `hpos10i` | Clear Wizard Academy, act 2. | S |
| `pet_mecha_sproto` | Mecha Sproto | `nobu` | Defeat the Bird. | S |
| `pet_conehead_sproto` | Conehead Sproto | `nobu` | Defeat the Cat. | S |
| `pet_presidential_sproto` | Presidential Sproto | `sproto` | Win the second fight of the Boss Gauntlet. | S |
| `pet_moon_sproto` (mature) | Moon Sproto | `peoples-bitcoin` | Finish the Moonward quest. | S |
| `pet_sproto_pup` (mature) | Sproto Pup | `peoples-bitcoin` | Finish the Hatchery quest. | S |
| `pet_four_lights_sproto` (unreleased) | Four Lights Sproto | hub | Empty: nothing gives it yet. Planned for all four Relics of the Four Lights | |
| `pet_baby_sproto` (unreleased) | Baby Sproto | hub | Empty: nothing gives it yet. Planned for the first Ticket exchange | |
| `pet_hopium_sproto` (unreleased) | Hopium Sproto | hub | Empty: not on sale yet | |
| `pet_coom_sproto` (unreleased) | Coom Sproto | hub | Empty: not on sale yet | |
| `pet_speed_sproto` | Speed Sproto | `hpos10i` | Comes with the HPOS10I Core. | S |
| `pet_runner` | Runner Pet | `hpos10i` | Comes with the HPOS10I Core. | S |
| `pet_president` | President Pet | `peoples-bitcoin` | Comes with the Genesis Block Shard. | S |
| `pet_nobu` | Nobu | `nobu` | Comes with Cone's Tip. | S |
| `pet_duelist_sproto` | Duelist Sproto | `sproto` | Comes with the Archmage's Crown. | S |
| `pet_wizard` | Wizard Pet | `sproto` | Comes with the Archmage's Crown. | S |
| `pet_fighter` | Fighter Pet | `sproto-fighter` | Comes with the Tidebreaker Belt. | S |
| `pet_mecha` | Mecha Pet | `sproto-arcade` | Comes with the Breakwater Coin. | S |
| `pet_soldier` (retired) | Soldier Pet | `sproto-shooter` | Comes with the Dragon Scale. | S |

**Relic looks, staves and summons.** Type `wearable`, `uses: {}`, status `live`, all **S**. How to: "Comes with …" and the Relic of §3.2. Source: that Relic's game. Sort goes from 600 in steps of 10, in this order.

| Id | Name |
|---|---|
| `duel_staff_sproto` (starter, source hub) | Sproto Staff |
| `duel_staff_momentum` | Momentum Staff |
| `duel_staff_moonward` | Moonward Staff |
| `duel_staff_nobu` | Nobu Staff |
| `duel_staff_fighter` | Fighter Staff |
| `duel_staff_fighters_might` | Fighter's Might |
| `duel_staff_alien_ray` | Alien Ray Staff |
| `duel_staff_shooter` (retired) | Shooter Staff |
| `hpos_skin_golden_sproto` | Golden Sproto |
| `hpos_skin_nobu` (source `nobu`) | Nobu Suit |
| `hpos_skin_tidebreaker` | Tidebreaker Suit |
| `hpos_cape_duelist` | Duelist Cape |
| `nobu_clown_collar` | Clown-Nose Collar |
| `nobu_golden_collar` | Golden Collar |
| `nobu_wizard_hat` | Wizard Hat |
| `nobu_wizard_hat_2` | Wizard Hat II |
| `nobu_champions_crown` | Champion's Crown |
| `pb_summon_speed_sproto` | Speed Sproto Summon |
| `pb_summon_nobu` | Nobu Summon |
| `pb_summon_duelist_sproto` | Duelist Sproto Summon |
| `pb_summon_champion_sproto` | Champion Sproto Summon |

In The People's Bitcoin only the Champion summon is built. The other three are owned already and do nothing there yet.

**Titles for a match that the hub played again** ([result-checks.md §4](result-checks.md#4-what-a-confirmed-match-gives)). Type `title`, for `hub` in the slot `title`, status `unreleased` and an empty how-to until the owner decides.

| Id | Name | Source | Sort | Rule: event | Match | Trust | For |
|---|---|---|---|---|---|---|---|
| `duel_spellbreaker_title` | Spellbreaker | `sproto` | 265 | `srv.sproto.duel_won` | `{"checked":true}` | verified | Winning an online duel |
| `arcade_player_two_title` | Player Two | `sproto-arcade` | 275 | `srv.arcade.coop_cleared` | `{"checked":true}` | verified | Clearing a co-op level online |

**Keys that cannot be earned yet.** Type `trophy`, `uses: {}`, status `unreleased`, empty how-to.

| Id | Name | Source | Sort | |
|---|---|---|---|---|
| `duel_time_spirit_potion` | Time Spirit Potion | `sproto` | 900 | |
| `pb_space_goggles` (mature) | Space Goggles | `peoples-bitcoin` | 910 | |
| `hub_v_coin` (mature) | V Coin | `peoples-bitcoin` | 920 | S |
| `hub_life_medal` | Life Medal | `hpos10i` | 930 | S |
| `quantum_cell` | Quantum Cell | hub | 940 | |

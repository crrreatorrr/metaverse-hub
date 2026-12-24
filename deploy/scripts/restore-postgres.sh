#!/usr/bin/env bash
# Restore a backup-postgres.sh dump. docs/operations/live-state-and-restore.md is the runbook.
#
#   restore-postgres.sh --check <dump>   load it into a scratch database, print counts, drop it.
#                                        The live database is not touched and Nakama may run.
#   restore-postgres.sh <dump>           load it into a new database, then swap it in. Nakama
#                                        must be stopped. The old database is renamed, not dropped.
#
# It never restores over the live database. `pg_restore --clean` only drops what is in the dump, so
# over a newer schema it fails part way and leaves new accounts beside old wallets.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

usage() {
  echo "usage: restore-postgres.sh [--check] <dump>" >&2
  exit 2
}

check=0
if [ "${1:-}" = "--check" ]; then
  check=1
  shift
fi
[ "$#" -eq 1 ] || usage
dump="$1"
case "$dump" in
  -*) usage ;;
esac
if [ ! -s "$dump" ]; then
  echo "no such dump, or it is empty: ${dump}" >&2
  exit 1
fi

require_root
"$(dirname "$(readlink -f "$0")")/check-env.sh" >/dev/null
file="$(deploy_dir)/.env"

compose() {
  docker compose --project-directory "$(deploy_dir)" --env-file "$file" -f "$(deploy_dir)/compose.yml" "$@"
}
psql_db() {
  local db="$1"
  shift
  compose exec -T postgres psql -U postgres -d "$db" -v ON_ERROR_STOP=1 -qAt "$@" </dev/null
}

# Nakama writes to the database until it stops, and a rename needs every connection closed.
refuse_running_nakama() {
  local running
  running="$(compose ps --status running -q nakama)"
  if [ -n "$running" ]; then
    echo "Nakama is running. Stop it first: docker compose --env-file .env -f compose.yml stop nakama" >&2
    exit 1
  fi
}

if ! compose exec -T postgres pg_isready -U postgres -d postgres >/dev/null </dev/null; then
  echo "postgres is not ready" >&2
  exit 1
fi
if [ "$check" = 0 ]; then
  refuse_running_nakama
fi

echo "reading the whole dump"
if ! compose exec -T postgres pg_restore -f /dev/null < "$dump"; then
  echo "the dump is damaged or cut short; nothing was changed" >&2
  exit 1
fi

stamp="$(date -u +%Y%m%dt%H%M%Sz)"
fresh="nakama_restore_${stamp}"
old="nakama_before_${stamp}"
trap 'psql_db postgres -c "DROP DATABASE IF EXISTS ${fresh}" >/dev/null || true' EXIT
psql_db postgres -c "CREATE DATABASE ${fresh}"
echo "loading it into ${fresh}"
compose exec -T postgres pg_restore -U postgres -d "$fresh" --no-owner --exit-on-error --single-transaction < "$dump"

# Fails when a table is missing, so a dump of something else is never swapped in.
psql_db "$fresh" -c "SELECT 'accounts ' || (SELECT count(*) FROM users)
  || ', Relics ' || (SELECT count(*) FROM game.relic_claim)
  || ', Tickets ' || (SELECT coalesce(sum(balance), 0) FROM game.tickets_balance)
  || ' (ledger ' || (SELECT coalesce(sum(delta), 0) FROM game.tickets_ledger)
  || '), Verse ' || (SELECT coalesce(sum(balance), 0) FROM game.verse_wallet)
  || ' (ledger ' || (SELECT coalesce(sum(delta), 0) FROM game.verse_ledger)
  || '), last migration ' || (SELECT max(id) FROM game.schema_migrations)"

if [ "$check" = 1 ]; then
  echo "check ok: the dump restores. The live database was not touched"
  exit 0
fi

refuse_running_nakama
# One transaction: both renames happen or neither does.
psql_db postgres -c "BEGIN; ALTER DATABASE nakama RENAME TO ${old}; ALTER DATABASE ${fresh} RENAME TO nakama; COMMIT"
trap - EXIT
cat <<EOF
restored ${dump}
The previous database is kept as ${old}. Next, from $(deploy_dir), in this order:
1. Leave Nakama stopped. The dump brought back every account that was deleted since it was made. This lists them.
   Put their number in place of the 0 if you know of any. After a STOP, do not go on to step 2:
  sudo scripts/list-deleted-accounts.sh ${old} 0
2. Start Nakama and check the game:
  docker compose --env-file .env -f compose.yml start nakama
3. Repeat those deletions, and the password resets made since the dump: deploy/README.md, "After a restore".
4. Only then free the space. Both lists come from this database:
  docker compose --env-file .env -f compose.yml exec postgres dropdb -U postgres ${old}
EOF

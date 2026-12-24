#!/usr/bin/env bash
# After a restore: which accounts were deleted since the dump? The dump brings them back, so they have to be
# deleted once more. deploy/README.md, Backups, has the steps.
#
#   list-deleted-accounts.sh [--many] <nakama_before_...> <number>
#
# restore-postgres.sh prints this command when it ends. <number> is how many accounts of the dump were deleted
# after it, usually 0. More than 20 needs --many.
#
# Run it before Nakama starts again. It only reads the databases, and prints ids and counts, no names. It writes
# a list only when the number is right: a wrong list has players who never left.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

file="$(deploy_dir)/.env"
folder="${BACKUP_FOLDER:-/var/backups/metaverse}"
list="${folder}/deleted.txt"
limit=20
tmp=""
listed=0
finish() {
  local status=$?
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  if [ "$listed" = 0 ]; then echo "STOP. This run made no list: delete nobody." >&2; fi
  exit "$status"
}
trap finish EXIT

require_root
# First of all: a list from an earlier restore must not be taken for this one.
rm -f "$list"

many=0
if [ "${1:-}" = "--many" ]; then
  many=1
  shift
fi
old="${1:-}"
expected="${2:-}"
if [ "$#" -ne 2 ] || ! [[ "$old" =~ ^nakama_before_[a-z0-9]+$ && "$expected" =~ ^[0-9]{1,6}$ ]]; then
  echo "usage: list-deleted-accounts.sh [--many] <nakama_before_...> <how many accounts of the dump were deleted after it>" >&2
  exit 2
fi
expected=$((10#$expected))
if [ "$expected" -gt "$limit" ] && [ "$many" = 0 ]; then
  echo "More than ${limit} deleted accounts is unusual. If you are sure of ${expected}, put --many first" >&2
  exit 2
fi

compose() {
  docker compose --project-directory "$(deploy_dir)" --env-file "$file" -f "$(deploy_dir)/compose.yml" "$@"
}
rows() {
  compose exec -T postgres psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -qAt -c "$2" </dev/null
}

running="$(compose ps --status running -q nakama)"
if [ -n "$running" ]; then
  echo "Nakama is running, so new players would be listed as deleted. Stop it first:" >&2
  echo "  docker compose --env-file .env -f compose.yml stop nakama" >&2
  exit 1
fi

replaced="$(rows postgres "SELECT datname FROM pg_database WHERE datname LIKE 'nakama\_before\_%' ORDER BY datname")"
last="$(tail -n 1 <<< "$replaced")"
if [ "$old" != "$last" ]; then
  echo "The last restore replaced ${last:-no database}, not ${old}. Use the command that it printed" >&2
  exit 1
fi

umask 077
# Beside the list, so that the last step is a rename: the whole list, or none.
tmp="$(mktemp -d "${folder}/.deleted.XXXXXX")"
# Where the dump ends: the last time somebody joined or entered a game, and that game session. Session rows are
# never deleted, so a database without this one was not live after the dump. It misses players who never left.
used="greatest((SELECT max(create_time) FROM users), (SELECT max(opened_at) FROM game.game_session))"
end="$(rows nakama "SELECT ${used}, (SELECT session_id FROM game.game_session ORDER BY opened_at DESC LIMIT 1)")"
later="SELECT coalesce(${used} >= '${end%%|*}'::timestamptz, false)
  AND EXISTS (SELECT 1 FROM game.game_session WHERE session_id::text = '${end#*|}')"

# After two restores in a row the last one replaced only the first dump, and the database that was live is an
# older one. So all of them are asked.
rows nakama "SELECT id FROM users" | LC_ALL=C sort > "$tmp/dump"
: > "$tmp/missing"
compared=0
for name in $replaced; do
  live="$(rows "$name" "$later")"
  if [ "$live" != t ]; then
    echo "${name}: left out, it was not live after the dump"
    continue
  fi
  compared=1
  rows "$name" "SELECT id FROM users" | LC_ALL=C sort > "$tmp/live"
  LC_ALL=C comm -13 "$tmp/live" "$tmp/dump" > "$tmp/gone"
  echo "${name}: $(grep -c . "$tmp/gone" || true) accounts of the dump are missing"
  cat "$tmp/gone" >> "$tmp/missing"
done
if [ "$compared" = 0 ]; then
  cat >&2 <<END
No replaced database was live after the dump. Either Nakama has run since the restore, or this is a new server.
Repeat only the deletions that you know of.
END
  exit 1
fi

LC_ALL=C sort -u "$tmp/missing" > "$tmp/deleted"
found="$(grep -c . "$tmp/deleted" || true)"
echo "deleted since the dump: ${found} of $(grep -c . "$tmp/dump" || true)"
head -n 50 "$tmp/deleted"
if [ "$found" -gt 50 ]; then echo "... and $((found - 50)) more"; fi

if [ "$found" -ne "$expected" ]; then
  cat >&2 <<END
You expected ${expected}. Look up every id. If one was never deleted, do not go on. If all of them were, run this
again with $([ "$found" -le "$limit" ] || echo "--many and ")${found}. Do not count an account that joined after the dump: it is not in it.
END
  exit 1
fi
mv "$tmp/deleted" "$list"
listed=1
if [ "$found" = 0 ]; then
  echo "Nobody has to be deleted again."
else
  echo "The list is ${list}. Compare each name with your own notes before you delete an account again."
fi

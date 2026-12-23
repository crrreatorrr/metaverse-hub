#!/usr/bin/env bash
# After a restore: which accounts were deleted since the dump? The dump brings them back, so they have to be
# deleted once more. deploy/README.md, Backups, has the steps.
#
#   list-deleted-accounts.sh <nakama_before_...> <number>
#
# <nakama_before_...>  the database that the restore replaced. restore-postgres.sh prints its name.
# <number>             how many accounts that the dump has were deleted after it. Usually 0.
#
# Run it before Nakama starts again. It compares the two databases and changes neither. It writes a list only
# when the number is right and the replaced database is newer than the dump: a wrong one names players who
# never left.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

file="$(deploy_dir)/.env"
folder="${BACKUP_FOLDER:-/var/backups/metaverse}"
list="${folder}/deleted.txt"
tmp=""
listed=0
finish() {
  local status=$?
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  if [ "$listed" = 0 ]; then echo "STOP. There is no list: delete nobody." >&2; fi
  exit "$status"
}
trap finish EXIT

require_root
# First of all: a list from an earlier restore must not be taken for this one.
rm -f "$list"

old="${1:-}"
expected="${2:-}"
if [ "$#" -ne 2 ] || ! [[ "$old" =~ ^nakama_before_[a-z0-9]+$ && "$expected" =~ ^[0-9]{1,6}$ ]]; then
  echo "usage: list-deleted-accounts.sh <nakama_before_...> <how many accounts of the dump were deleted after it>" >&2
  exit 2
fi
expected=$((10#$expected))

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

umask 077
tmp="$(mktemp -d)"
accounts="SELECT id, username, create_time::date FROM users"
last_used="SELECT to_char(greatest((SELECT max(create_time) FROM users), (SELECT max(opened_at) FROM game.game_session)) AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS.US')"
rows "$old" "$accounts" > "$tmp/before"
rows nakama "$accounts" > "$tmp/now"
used_before="$(rows "$old" "$last_used")"
used_now="$(rows nakama "$last_used")"
replaced="$(rows postgres "SELECT datname FROM pg_database WHERE datname LIKE 'nakama\_before\_%' ORDER BY datname")"
for side in before now; do cut -d '|' -f 1 "$tmp/$side" | LC_ALL=C sort > "$tmp/$side.ids"; done
LC_ALL=C comm -13 "$tmp/before.ids" "$tmp/now.ids" > "$tmp/deleted"
found="$(grep -c . "$tmp/deleted" || true)"

echo "${found} of $(grep -c . "$tmp/now" || true) accounts are not in ${old}"
if [ "$found" -gt 0 ]; then
  echo "id | name | joined"
  awk -F '|' 'NR == FNR { gone[$1]; next } $1 in gone && ++n <= 50' "$tmp/deleted" "$tmp/now"
  if [ "$found" -gt 50 ]; then echo "... and $((found - 50)) more"; fi
fi
if [ "$(wc -l <<< "$replaced")" -gt 1 ]; then
  echo "There is more than one replaced database. After two restores in a row, the right one is from the first of them:"
  echo "$replaced"
fi

if [[ "$used_before" < "$used_now" ]]; then
  cat >&2 <<END
${old} was last used on ${used_before:-(never)}, before the end of the dump (${used_now}).
So it is not the database that was live after the dump: use another name. Only if nobody has played since the
dump can it be the right one. Then delete by hand the accounts that you know were deleted.
END
  exit 1
fi
if [ "$found" -ne "$expected" ]; then
  cat >&2 <<END
You expected ${expected}. Check every name. If one was never deleted, this is the wrong database. If all are
right, run this again with ${found}: an account that joined after the dump is not in it, so do not count it.
END
  exit 1
fi
mv "$tmp/deleted" "$list"
listed=1
echo "The list is ${list}. Check every name before you delete it again."

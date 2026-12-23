#!/usr/bin/env bash
# After a restore: which accounts were deleted since the dump? The dump brings them back, so they have to be
# deleted once more. deploy/README.md, Backups, has the steps.
#
#   list-deleted-accounts.sh <nakama_before_...> <number>
#
# <nakama_before_...>  the database that the restore replaced. restore-postgres.sh prints its name.
# <number>             how many accounts you deleted since the dump. Usually 0.
#
# Run it before Nakama starts again. It compares the two databases and changes neither. It writes a list only
# when the number is right: a wrong database names players who never left.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

old="${1:-}"
expected="${2:-}"
if [ "$#" -ne 2 ] || ! [[ "$old" =~ ^nakama_before_[a-z0-9]+$ && "$expected" =~ ^[0-9]{1,6}$ ]]; then
  echo "usage: list-deleted-accounts.sh <nakama_before_...> <how many accounts you deleted since the dump>" >&2
  exit 2
fi
expected=$((10#$expected))

require_root
file="$(deploy_dir)/.env"
folder="${BACKUP_FOLDER:-/var/backups/metaverse}"
list="${folder}/deleted.txt"

compose() {
  docker compose --project-directory "$(deploy_dir)" --env-file "$file" -f "$(deploy_dir)/compose.yml" "$@"
}
rows() {
  compose exec -T postgres psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -qAt -c "$2" </dev/null
}

umask 077
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# A list from an earlier restore must not be taken for this one.
rm -f "$list"

running="$(compose ps --status running -q nakama)"
if [ -n "$running" ]; then
  echo "Nakama is running, so new players would be listed as deleted. There is no list. Stop it first:" >&2
  echo "  docker compose --env-file .env -f compose.yml stop nakama" >&2
  exit 1
fi

accounts="SELECT id, username, create_time::date FROM users"
rows "$old" "$accounts" > "$tmp/before"
rows nakama "$accounts" > "$tmp/now"
rows postgres "SELECT datname FROM pg_database WHERE datname LIKE 'nakama\_before\_%' ORDER BY datname" > "$tmp/replaced"
for side in before now; do cut -d '|' -f 1 "$tmp/$side" | LC_ALL=C sort > "$tmp/$side.ids"; done
LC_ALL=C comm -13 "$tmp/before.ids" "$tmp/now.ids" > "$tmp/deleted"
found="$(grep -c . "$tmp/deleted" || true)"

echo "${found} of $(grep -c . "$tmp/now" || true) accounts are not in ${old}"
if [ "$found" -gt 0 ]; then
  echo "id | name | joined"
  awk -F '|' 'NR == FNR { gone[$1]; next } $1 in gone && ++n <= 50' "$tmp/deleted" "$tmp/now"
  if [ "$found" -gt 50 ]; then echo "... and $((found - 50)) more"; fi
fi
if [ "$(grep -c . "$tmp/replaced" || true)" -gt 1 ]; then
  echo "There is more than one replaced database. After two restores in a row, the right one is from the first of them:"
  cat "$tmp/replaced"
fi

if [ "$found" -ne "$expected" ]; then
  cat >&2 <<END
STOP. You expected ${expected}. There is no list: delete nobody.
Every name must be an account that was deleted after the dump. If one is not, or one is missing, this is the
wrong database. If all are right, run this again with ${found}.
END
  exit 1
fi
mv "$tmp/deleted" "$list"
echo "The list is ${list}. Check every name before you delete it again."

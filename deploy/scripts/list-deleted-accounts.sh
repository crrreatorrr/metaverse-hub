#!/usr/bin/env bash
# After a restore: which accounts were deleted since the dump? The dump brings them back, so they have to be
# deleted once more. deploy/README.md, "After a restore", has the steps.
#
#   list-deleted-accounts.sh [--many] <nakama_before_...> <number>
#
# restore-postgres.sh prints this command when it ends. <number> is how many accounts of the dump were deleted
# after it, usually 0. More than 20 needs --many.
#
# Run it before Nakama starts again. It only reads the databases, and prints ids and counts, no names. It writes
# a list only when it is sure of every account and the number is right: a wrong list has players who never left.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

file="$(deploy_dir)/.env"
folder="${BACKUP_FOLDER:-/var/backups/metaverse}"
list="${folder}/deleted.txt"
limit=20
shown=50
tmp=""
listed=0
finish() {
  local status=$?
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  if [ "$listed" = 0 ]; then
    echo "STOP. No list was made. Do not delete anybody, and do not start Nakama before this is solved." >&2
  fi
  exit "$status"
}
trap finish EXIT

require_root
# First of all: a list from an earlier run must not be taken for this one.
if [ -s "$list" ]; then
  echo "An earlier list is removed. It had these ids:"
  cat "$list"
fi
rm -f "$list"

many=0
if [ "${1:-}" = "--many" ]; then
  many=1
  shown=1000000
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
show() {
  head -n "$shown" "$1"
  local count
  count="$(wc -l < "$1")"
  if [ "$count" -gt "$shown" ]; then echo "... and $((count - shown)) more"; fi
}

running="$(compose ps --status running -q nakama)"
if [ -n "$running" ]; then
  echo "Nakama is running. Stop it first:" >&2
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

# The dump and a replaced database have the same history up to some moment.
# - An account that joined before the newest row they share was in both. Where it is missing, it was deleted.
# - One that joined after a game session that only the replaced database has was never there: the two had already
#   parted. Game sessions are never deleted. This happens after two restores in a row, and to new guests.
# - In between it is not clear. It is all right when another database still has it and was played in on its own.
when="AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS.US'"
history="SELECT id, to_char(create_time ${when}), 'account' FROM users
  UNION ALL SELECT session_id, to_char(opened_at ${when}), 'game' FROM game.game_session"
rows nakama "$history" > "$tmp/dump"
: > "$tmp/found"
for name in $replaced; do
  rows "$name" "$history" > "$tmp/other"
  awk -F '|' '
    FILENAME == ARGV[1] { other[$1]; if ($3 == "game") own[$1] = $2; next }
    $1 in other { if ($2 > newest) newest = $2; if ($3 == "account") here[$1]; delete own[$1]; next }
    $3 == "account" { missing[$1] = $2 }
    END {
      for (id in own) if (parted == "" || own[id] < parted) parted = own[id]
      for (id in missing) {
        if (missing[id] < newest) print "deleted|" id
        else if (parted == "" || missing[id] < parted) print "unclear|" id
      }
      if (parted != "") for (id in here) print "lives|" id
    }' "$tmp/other" "$tmp/dump" > "$tmp/one"
  echo "${name}: $(grep -c '^deleted' "$tmp/one" || true) deleted there"
  cat "$tmp/one" >> "$tmp/found"
done
awk -F '|' -v folder="$tmp" '
  $1 == "deleted" { deleted[$2] }
  $1 == "lives" { lives[$2] }
  $1 == "unclear" { unclear[$2] }
  END {
    for (id in deleted) print id > (folder "/deleted.unsorted")
    for (id in unclear) if (!(id in deleted)) print id > (folder ((id in lives) ? "/kept" : "/unclear") ".unsorted")
  }' "$tmp/found"
for kind in deleted kept unclear; do
  touch "$tmp/$kind.unsorted"
  LC_ALL=C sort "$tmp/$kind.unsorted" > "$tmp/$kind"
done
found="$(grep -c . "$tmp/deleted" || true)"
unclear="$(grep -c . "$tmp/unclear" || true)"

echo "deleted since the dump: ${found} of $(grep -c 'account$' "$tmp/dump" || true)"
show "$tmp/deleted"
if [ -s "$tmp/kept" ]; then
  echo "not deleted, they joined between two dumps: $(grep -c . "$tmp/kept")"
  show "$tmp/kept"
fi
if [ "$unclear" -gt 0 ]; then
  echo "not clear: ${unclear}"
  show "$tmp/unclear"
  cat >&2 <<END
No replaced database can say whether the ${unclear} accounts under "not clear" were deleted. There are three reasons:
- Nakama has run since the restore, and they are new players. Restore the same dump again, then run this first.
- This is a new server, and what it replaced was empty. Start Nakama, and repeat the deletions you know of.
- They were the last to join before the dump. Look them up, and delete again only those you know were deleted.
END
  exit 1
fi
if [ "$found" -gt "$expected" ]; then
  cat >&2 <<END
You expected ${expected}. Look up every id. Only if you know that all of them were deleted, run this again with
$([ "$found" -le "$limit" ] || echo "--many and ")${found}.
END
  exit 1
fi
if [ "$found" -lt "$expected" ]; then
  cat >&2 <<END
You expected ${expected}, so at least one account that you know of is not here. Look for its name in the restored
database. If it is there, delete it again by hand. If it is not, it joined after the dump: do not count it.
END
  exit 1
fi
mv "$tmp/deleted" "$list"
listed=1
if [ "$found" = 0 ]; then
  echo "No account of the dump was deleted after it. You can start Nakama."
else
  echo "The list is ${list}. Start Nakama, then delete these accounts again: deploy/README.md, \"After a restore\"."
fi

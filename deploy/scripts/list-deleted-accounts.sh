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
ending="Do not delete anybody, and do not start Nakama before this is solved."
finish() {
  local status=$?
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  if [ "$listed" = 0 ]; then
    echo "STOP. No list was made. ${ending}" >&2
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
made_by_restore='^nakama_before_[0-9]{8}t[0-9]{6}z$'
if [ "$#" -ne 2 ] || ! [[ "$old" =~ $made_by_restore && "$expected" =~ ^[0-9]{1,6}$ ]]; then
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

for name in $replaced; do
  if ! [[ "$name" =~ $made_by_restore ]]; then
    echo "${name} was renamed by hand, so its name does not say when it was replaced. Give it back the old name" >&2
    exit 1
  fi
done

umask 077
# Beside the list, so that the last step is a rename: the whole list, or none.
tmp="$(mktemp -d "${folder}/.deleted.XXXXXX")"

# The dump and a replaced database have the same history up to some moment. An account of the dump that a replaced
# database lacks
# - was deleted there, when it joined before the newest row that both have: then both had it once. Game sessions
#   count as rows too, because none is ever deleted.
# - was never there, when it joined after that database was replaced. The name says when that was.
# - may be either in between. An older replaced database that still has it says that it probably joined between two
#   dumps. If there is none, it is not clear.
when="AT TIME ZONE 'utc', 'YYYYMMDD\"t\"HH24MISS.US'"
history="SELECT id, to_char(create_time ${when}), 'account' FROM users
  UNION ALL SELECT session_id, to_char(opened_at ${when}), 'game' FROM game.game_session"
rows nakama "$history" > "$tmp/dump"
: > "$tmp/all"
for name in $replaced; do
  rows "$name" "$history" > "$tmp/other"
  awk -F '|' -v replaced="${name#nakama_before_}" '
    FILENAME == ARGV[1] { if ($1 == "there") older[$2]; next }
    FILENAME == ARGV[2] { other[$1]; next }
    $1 in other { if ($2 > newest) newest = $2; if ($3 == "account") print "there|" $1; next }
    $3 == "account" { missing[$1] = $2 }
    END {
      for (id in missing) {
        if (missing[id] < newest) print "deleted|" id
        else if (missing[id] < replaced) print ((id in older) ? "kept|" : "unclear|") id
      }
    }' "$tmp/all" "$tmp/other" "$tmp/dump" > "$tmp/one"
  echo "${name}: $(grep -c '^deleted' "$tmp/one" || true) deleted there"
  cat "$tmp/one" >> "$tmp/all"
done
# One database that knows is enough, and one that does not know outweighs a guess.
awk -F '|' '
  $1 == "deleted" { answer[$2] = $1 }
  $1 == "unclear" && answer[$2] != "deleted" { answer[$2] = $1 }
  $1 == "kept" && answer[$2] == "" { answer[$2] = $1 }
  END { for (id in answer) print answer[id] "|" id }' "$tmp/all" | LC_ALL=C sort > "$tmp/answers"
for kind in deleted kept unclear; do sed -n "s/^${kind}|//p" "$tmp/answers" > "$tmp/$kind"; done
found="$(grep -c . "$tmp/deleted" || true)"
unclear="$(grep -c . "$tmp/unclear" || true)"

echo "deleted since the dump: ${found} of $(grep -c 'account$' "$tmp/dump" || true)"
show "$tmp/deleted"
if [ -s "$tmp/kept" ]; then
  echo "probably not deleted, joined between two dumps: $(grep -c . "$tmp/kept"). Check any that you know of"
  show "$tmp/kept"
fi
if [ "$unclear" -gt 0 ]; then
  echo "not clear: ${unclear}"
  show "$tmp/unclear"
  cat >&2 <<END
No replaced database can say whether the accounts under "not clear" were deleted. Either this is a new server, and
what it replaced was empty, or they were the last to join before the dump. Write down the ids under "deleted since
the dump", and those under "not clear" that you know were deleted. Then start Nakama, and delete these by hand:
deploy/README.md, "After a restore".
END
  ending="Delete only accounts that you know were deleted."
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
You expected ${expected}. Look for the others by name in the restored database: deploy/README.md, "After a restore".
One that is there has to be deleted too, so write down its id. One that is not there joined after the dump.
Then run this again with ${found}.
END
  exit 1
fi
mv "$tmp/deleted" "$list"
listed=1
if [ "$found" = 0 ]; then
  echo "As far as the databases know, no account of the dump was deleted after it. You can start Nakama."
else
  echo "The list is ${list}. Start Nakama, then delete these accounts again: deploy/README.md, \"After a restore\"."
  echo "Not one that you made this restore for: an account that was deleted by mistake is on the list too."
fi

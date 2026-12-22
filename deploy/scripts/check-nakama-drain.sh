#!/usr/bin/env bash
# Refuse a Nakama restart while a hard match is still running.
#
#   deploy/scripts/check-nakama-drain.sh
#   deploy/scripts/check-nakama-drain.sh --allow-open
#   deploy/scripts/check-nakama-drain.sh --allow-unreachable
#
# --allow-open is the explicit override. It prints the counts and exits 0.
# --allow-unreachable is for a rollback: it exits 0 only when nothing answers on the port (a server
# that is down has no match to protect). A server that answers is still checked.
# Any other failed read (database or maint.live) also refuses, unless --allow-open is set.
set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "$(readlink -f "$0")")/lib.sh"

allow=0
unreachable=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --allow-open) allow=1 ;;
    --allow-unreachable) unreachable=1 ;;
    -h|--help)
      echo "usage: check-nakama-drain.sh [--allow-open] [--allow-unreachable]" >&2
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      exit 2
      ;;
  esac
  shift
done

dir="$(deploy_dir)"
env_file="${dir}/.env"

http_key="$(read_env "$env_file" NAKAMA_HTTP_KEY)" || exit 1
out="$(mktemp)"
code="$(printf 'url = "http://127.0.0.1:7350/v2/rpc/maint.live?unwrap=true&http_key=%s"\n' "$http_key" \
  | curl -sS -K - -X POST -H 'Content-Type: application/json' --max-time 10 --data '{}' -o "$out" -w '%{http_code}')" || code="000"
body="$(head -c 2000 "$out" | tr -d '\n' || true)"
rm -f "$out"
hard="$(printf '%s' "$body" | sed -n 's/.*"hard"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -n 1)"
if [ "$code" != 200 ] || [ -z "$hard" ]; then
  echo "could not read live matches (HTTP ${code})" >&2
  if [ "$code" = 000 ] && [ "$unreachable" = 1 ]; then
    echo "nakama does not answer, so no match is live; continuing the rollback" >&2
  elif [ "$allow" != 1 ]; then
    echo "Nothing was restarted. Pass --allow-open to continue without the count." >&2
    exit 1
  else
    echo "override: continuing without a live-match count" >&2
  fi
  hard="?"
fi

if [ "$hard" != "?" ] && [ "$hard" != 0 ]; then
  echo "refusing restart: hard matches=${hard}. Pass --allow-open to continue." >&2
  if [ "$allow" != 1 ]; then
    exit 1
  fi
  echo "override: restarting with open matches" >&2
else
  echo "drain ok (hard=${hard})"
fi

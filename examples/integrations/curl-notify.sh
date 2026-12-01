#!/bin/sh
set -eu

key="$1"
message="$2"
: "${RINGLET_TOKEN_FILE:?Set RINGLET_TOKEN_FILE to the source token file}"
token=$(cat "$RINGLET_TOKEN_FILE")
case "$token" in
  ''|*[!a-zA-Z0-9_-]*) printf '%s\n' 'Invalid source token file' >&2; exit 1 ;;
esac

# Read the bearer header from stdin so the token does not appear in curl's arguments.
printf 'Authorization: Bearer %s\n' "$token" | curl --fail-with-body --silent --show-error \
  --noproxy '127.0.0.1,localhost,::1' --proto '=http,https' --max-time 10 \
  "${RINGLET_URL:-http://127.0.0.1:8787}/v1/messages" \
  --header @- --header 'Content-Type: application/json' --header "Idempotency-Key: $key" \
  --data-binary "$message"

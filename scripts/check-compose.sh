#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
project="ringlet-smoke-$$"
compose() { docker compose -f docker-compose.example.yml -p "$project" "$@"; }
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs >&2; fi
  compose down --volumes --remove-orphans
}
trap cleanup EXIT

compose up --build --wait --wait-timeout 60
[ "$(compose exec -T ringlet id -u)" = 1000 ]
if [ "$#" -gt 0 ]; then
  [ "$(compose exec -T ringlet node -p process.arch)" = "$1" ]
fi

url="http://127.0.0.1:${RINGLET_PORT:-8787}"
token=$(cat examples/docker/source-token.fixture)
submit() {
  curl --noproxy '*' --fail --silent --show-error --max-time 10 "$url/v1/messages" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -H 'Idempotency-Key: compose:sample-001' --data-binary @examples/message.minimal.json
}
result=$(submit)
id=$(printf '%s' "$result" | jq -er 'select(.duplicate == false) | .id')
state() {
  curl --noproxy '*' --fail --silent --show-error --max-time 10 "$url/v1/messages/$id" \
    -H "Authorization: Bearer $token"
}
for attempt in $(seq 1 35); do
  if state | jq -e '.status == "accepted" and (.deliveries | length == 1)' > /dev/null; then break; fi
  sleep 1
done
state | jq -e '.status == "accepted" and (.deliveries | length == 1)' > /dev/null
compose logs --no-color mock | grep -F "$id"

# Recreate the container and use its named volume to recover the original message.
compose rm -s -f ringlet
compose up --wait --wait-timeout 60
submit | jq -e --arg id "$id" '.id == $id and .duplicate == true' > /dev/null
state | jq -e '.status == "accepted"' > /dev/null

# Run the same isolated burst test against the built CLI on each native architecture.
compose exec -T ringlet node --input-type=module < scripts/check-backlog.mjs

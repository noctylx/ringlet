#!/bin/sh
set -eu

slot=${1:-$(date -u +%Y-%m-%d)}
case "$slot" in
  [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
  *) printf '%s\n' 'Provide a UTC date in YYYY-MM-DD format' >&2; exit 1 ;;
esac

exec sh "$(dirname "$0")/../curl-notify.sh" "cron:sample-daily:$slot:completed" \
  '{"type":"agent.run.completed","title":"Daily job finished","body":"The local scheduled job example completed."}'

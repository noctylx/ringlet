#!/bin/sh
set -eu

: "${GITHUB_RUN_ID:?Set GITHUB_RUN_ID to the workflow run ID}"
case "$GITHUB_RUN_ID" in *[!0-9]*) printf '%s\n' 'Expected a numeric workflow run ID' >&2; exit 1 ;; esac

exec sh "$(dirname "$0")/../curl-notify.sh" "github-actions:$GITHUB_RUN_ID:completed" \
  '{"type":"agent.run.completed","title":"GitHub Actions run finished","body":"The local workflow example completed."}'

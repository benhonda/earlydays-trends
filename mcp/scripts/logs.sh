#!/usr/bin/env bash
set -euo pipefail
if [ $# -lt 2 ]; then
  echo "usage: task mcp:logs -- <from> <to> [text]   e.g. task mcp:logs -- '2026-12-06T15:00Z' now '[tool]'" >&2
  exit 1
fi
from=$(date -d "$1" +%s000)
to=$(date -d "$2" +%s000)
account=$(grep -o '"account_id": *"[^"]*"' "$(dirname "$0")/../wrangler.jsonc" | cut -d'"' -f4)
filters='{"key":"$metadata.service","operation":"eq","type":"string","value":"earlydays-trends"}'
if [ -n "${3:-}" ]; then
  filters="$filters,$(jq -cn --arg v "$3" '{key:"$metadata.message",operation:"includes",type:"string",value:$v}')"
fi
curl -sf -X POST "https://api.cloudflare.com/client/v4/accounts/$account/workers/observability/telemetry/query" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" \
  --data "{\"queryId\":\"logs\",\"timeframe\":{\"from\":$from,\"to\":$to},\"view\":\"events\",\"limit\":2000,\"parameters\":{\"filters\":[$filters]}}" |
  jq -r '.result.events.events | sort_by(.timestamp)[] | "\(.timestamp / 1000 | strftime("%m-%d %H:%M:%S")) \(."$metadata".message // "")"'

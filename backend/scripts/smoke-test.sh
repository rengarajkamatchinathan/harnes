#!/usr/bin/env bash
# End-to-end check through the gateway: health, model list, streaming chat, tool call.
#   GATEWAY=https://llm.example.com GATEWAY_API_KEY=... bash scripts/smoke-test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .env ]] && { set -a; . ./.env; set +a; }
GATEWAY=${GATEWAY:-http://127.0.0.1:${GATEWAY_PORT:-8000}}
MODEL=${DEFAULT_MODEL:-qwen3-8b}
AUTH=(); [[ -n "${GATEWAY_API_KEY:-}" ]] && AUTH=(-H "Authorization: Bearer $GATEWAY_API_KEY")

echo "== GET /health";            curl -fsS "$GATEWAY/health"; echo
echo "== GET /v1/models";         curl -fsS "${AUTH[@]+"${AUTH[@]}"}" "$GATEWAY/v1/models"; echo

echo "== POST /v1/chat/completions (stream)"
curl -fsSN "${AUTH[@]+"${AUTH[@]}"}" "$GATEWAY/v1/chat/completions" -H 'Content-Type: application/json' -d "{
  \"model\": \"$MODEL\", \"stream\": true, \"stream_options\": {\"include_usage\": true},
  \"max_tokens\": 200,
  \"messages\": [{\"role\": \"user\", \"content\": \"Say hello in five words. /no_think\"}]
}" | grep -o '"content":"[^"]*"' | sed 's/"content":"//;s/"$//' | tr -d '\n'; echo

echo "== tool call (stream)"
curl -fsSN "${AUTH[@]+"${AUTH[@]}"}" "$GATEWAY/v1/chat/completions" -H 'Content-Type: application/json' -d "{
  \"model\": \"$MODEL\", \"stream\": true, \"max_tokens\": 400,
  \"tools\": [{\"type\": \"function\", \"function\": {\"name\": \"get_weather\",
     \"description\": \"Current weather for a city\",
     \"parameters\": {\"type\": \"object\", \"properties\": {\"city\": {\"type\": \"string\"}}, \"required\": [\"city\"]}}}],
  \"messages\": [{\"role\": \"user\", \"content\": \"What is the weather in Chennai? /no_think\"}]
}" | grep -oE '"name":"[a-z_]+"|"finish_reason":"[a-z_]+"' | sort -u

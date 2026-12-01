#!/usr/bin/env bash
# Starts llama-server (the inference engine) on 127.0.0.1:$ENGINE_PORT using the Mac GPU.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .env ]] || cp .env.example .env
set -a; . ./.env; set +a

SERVER=$(find bin/llama -name llama-server -type f 2>/dev/null | head -1)
[[ -n "$SERVER" ]] || { echo "llama-server not found; run scripts/setup.sh first"; exit 1; }
[[ -f "models/$MODEL_FILE" ]] || { echo "models/$MODEL_FILE not found; run scripts/setup.sh first"; exit 1; }

# --jinja: use the model's chat template, required for OpenAI-style tool calls.
# -ngl 999: put every layer on the GPU (Metal).
exec "$SERVER" \
  -m "models/$MODEL_FILE" \
  --alias "${MODEL_ALIAS:-qwen3-8b}" \
  --jinja \
  -ngl 999 \
  -c "${CTX_SIZE:-16384}" \
  --host 127.0.0.1 \
  --port "${ENGINE_PORT:-8080}"

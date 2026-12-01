#!/usr/bin/env bash
# Starts the FastAPI gateway on 127.0.0.1:$GATEWAY_PORT (what Genie connects to).
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .env ]] || cp .env.example .env
set -a; . ./.env; set +a
[[ -x .venv/bin/uvicorn ]] || { echo ".venv missing; run scripts/setup.sh first"; exit 1; }

exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "${GATEWAY_PORT:-8000}" "$@"

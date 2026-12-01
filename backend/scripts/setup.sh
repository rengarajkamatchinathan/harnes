#!/usr/bin/env bash
# One-time local setup: Python venv + gateway deps, llama.cpp engine, model weights.
#   SKIP_MODEL=1   skip the ~5 GB model download
#   LLAMA_BUILD=bNNNNN  pin a different llama.cpp build
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)

[[ -f .env ]] || cp .env.example .env
set -a; . ./.env; set +a

LLAMA_BUILD=${LLAMA_BUILD:-b12858}
MODEL_FILE=${MODEL_FILE:-Qwen3-8B-Q4_K_M.gguf}
MODEL_URL=${MODEL_URL:-https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/$MODEL_FILE}

bash scripts/check-machine.sh
echo

echo "==> Python venv + gateway dependencies"
if [[ ! -d .venv ]]; then python3 -m venv .venv; fi
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -r requirements.txt
echo "    ok"

echo "==> llama.cpp engine ($LLAMA_BUILD)"
if [[ "$(uname -s)/$(uname -m)" != "Darwin/arm64" ]]; then
  echo "    skipped: not a Mac on Apple Silicon. On a GPU server run vLLM instead (see README)."
elif [[ -n "$(find bin/llama -name llama-server -type f 2>/dev/null | head -1)" ]]; then
  echo "    already installed"
else
  mkdir -p bin/llama
  ASSET="llama-$LLAMA_BUILD-bin-macos-arm64.tar.gz"
  curl -fL --progress-bar -o "bin/$ASSET" \
    "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_BUILD/$ASSET"
  tar -xzf "bin/$ASSET" -C bin/llama
  rm "bin/$ASSET"
  echo "    installed: $(find bin/llama -name llama-server -type f | head -1)"
fi

echo "==> Model weights ($MODEL_FILE)"
mkdir -p models
if [[ -f "models/$MODEL_FILE" ]]; then
  echo "    already downloaded"
elif [[ "${SKIP_MODEL:-0}" == "1" ]]; then
  echo "    skipped (SKIP_MODEL=1)"
else
  # -C - resumes an interrupted download.
  curl -fL -C - --progress-bar -o "models/$MODEL_FILE.part" "$MODEL_URL"
  mv "models/$MODEL_FILE.part" "models/$MODEL_FILE"
  echo "    ok"
fi

echo
echo "Setup done. Next:"
echo "  1. bash scripts/run-engine.sh     # terminal 1"
echo "  2. bash scripts/run-gateway.sh    # terminal 2"
echo "  3. bash scripts/smoke-test.sh"

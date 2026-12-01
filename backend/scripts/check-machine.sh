#!/usr/bin/env bash
# Checks whether this machine can run a local model and what size fits.
set -uo pipefail

ok()   { printf "  \033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$1"; }
bad()  { printf "  \033[31m✗\033[0m %s\n" "$1"; FAIL=1; }
FAIL=0

echo "Machine check"
OS=$(uname -s); ARCH=$(uname -m)
if [[ "$OS" == "Darwin" && "$ARCH" == "arm64" ]]; then
  CHIP=$(sysctl -n machdep.cpu.brand_string)
  ok "Apple Silicon ($CHIP): llama.cpp runs on the GPU via Metal"
  RAM_GB=$(( $(sysctl -n hw.memsize) / 1073741824 ))
elif [[ "$OS" == "Linux" ]]; then
  RAM_GB=$(( $(grep MemTotal /proc/meminfo | awk '{print $2}') / 1048576 ))
  if command -v nvidia-smi >/dev/null; then
    ok "NVIDIA GPU: $(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader | head -1) — use vLLM here"
  else
    warn "Linux without an NVIDIA GPU: CPU-only inference will be slow"
  fi
else
  bad "Unsupported platform $OS/$ARCH (scripts target macOS arm64 and Linux)"
  RAM_GB=0
fi

# Unified memory on a Mac is shared by the OS, apps and the model.
if   (( RAM_GB >= 32 )); then ok "${RAM_GB} GB memory: 8B–14B comfortably, ~30B at Q4"
elif (( RAM_GB >= 16 )); then ok "${RAM_GB} GB memory: 7–8B at Q4 recommended (≈5 GB + context)"
elif (( RAM_GB >= 8 ));  then warn "${RAM_GB} GB memory: 3–4B models only"
else bad "${RAM_GB} GB memory: too little for a useful local model"; fi

FREE_GB=$(df -g "$HOME" 2>/dev/null | tail -1 | awk '{print $4}')
[[ -z "$FREE_GB" ]] && FREE_GB=$(df -BG "$HOME" | tail -1 | awk '{print $4}' | tr -d G)
if (( FREE_GB >= 15 )); then ok "${FREE_GB} GB free disk"; else bad "${FREE_GB} GB free disk (need ≥15 GB)"; fi

if command -v python3 >/dev/null; then
  PYV=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')
  if python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'; then
    ok "python3 $PYV"
  else bad "python3 $PYV (need ≥3.9)"; fi
else bad "python3 not found"; fi

command -v curl >/dev/null && ok "curl" || bad "curl not found"
command -v docker >/dev/null && ok "docker (for the cloud image; can't use the Mac GPU)" || warn "docker not found (only needed for the cloud image)"

echo
if (( FAIL )); then echo "Result: NOT ready — fix the ✗ items."; exit 1; fi
echo "Result: ready to run a local model."

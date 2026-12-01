# Local model backend

An OpenAI-compatible API that Genie connects to as a **custom provider**. It runs the
model on your laptop today. Later, the same gateway code runs in the cloud on a GPU
server, and only Genie's base URL and API key change.

```
Genie ──HTTP──▶ gateway (FastAPI, :8000) ──HTTP──▶ engine ──▶ model weights
                 auth, logging, your logic          laptop: llama.cpp (Metal GPU, :8080)
                                                     cloud:  vLLM (NVIDIA GPU)
```

The gateway forwards the engine's SSE stream unchanged, so tool calls, reasoning and
usage reach Genie exactly as the engine produced them.

## Laptop (macOS, Apple Silicon)

```bash
cd backend
bash scripts/check-machine.sh   # can this machine run it?
bash scripts/setup.sh           # venv + llama.cpp + Qwen3-8B Q4 (~5 GB)
bash scripts/run-engine.sh      # terminal 1
bash scripts/run-gateway.sh     # terminal 2
bash scripts/smoke-test.sh      # health, models, streaming chat, tool call
```

Settings live in `backend/.env`, which `setup.sh` creates from `.env.example`: model
file, alias, context size and ports.

## Connect Genie

In **Settings → Providers → Add custom**, set the endpoint to `http://127.0.0.1:8000`, or
add this to `~/.genie/settings.json`:

```json
{ "providers": { "local-llm": { "kind": "openai-compatible", "base_url": "http://127.0.0.1:8000" } } }
```

Enter the base URL **without `/v1`**, because Genie appends `/v1/chat/completions` itself.
The model then shows up as `local-llm/qwen3-8b`.

## Cloud

```bash
GATEWAY_API_KEY=$(openssl rand -hex 32) docker compose -f docker-compose.cloud.yml up -d
```

- The host needs an NVIDIA GPU and the NVIDIA container toolkit. A 24 GB GPU (L4, A10)
  is enough for Qwen3-8B.
- Put HTTPS in front of port 8000.
- In Genie, change `base_url` to the HTTPS URL and add `GATEWAY_API_KEY` as the
  provider's API key. Genie sends it as `Authorization: Bearer …`.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Gateway status, plus whether the engine is reachable |
| GET | `/v1/models` | Passed through from the engine |
| POST | `/v1/chat/completions` | Streaming and non-streaming; tools supported |

Add your own logic (routing, limits, audit) in `app/main.py` at the "Hook point"
comment.

Tests run against a fake engine, so no model is needed:
`.venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest -q`

## Memory guide (16 GB Mac)

| Model | Q4 size | Fits? |
|---|---|---|
| 3–4B | ~2.5 GB | Easily |
| 7–8B (default) | ~5 GB | Yes, with 16k context |
| 14B | ~9 GB | Tight; close other apps |
| 30B+ | 18 GB+ | No |

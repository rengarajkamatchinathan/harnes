"""Gateway settings from environment variables (and backend/.env when present)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader: KEY=VALUE lines; real environment variables win."""
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(Path(__file__).resolve().parent.parent / ".env")


@dataclass(frozen=True)
class Settings:
    # Where the inference engine listens (llama-server locally, vLLM in the cloud).
    engine_url: str = os.getenv("ENGINE_URL", "http://127.0.0.1:8080")
    # Bearer key clients must send. Leave empty for local dev; always set it in the cloud.
    api_key: str = os.getenv("GATEWAY_API_KEY", "")
    # Model name used when a request omits "model".
    default_model: str = os.getenv("DEFAULT_MODEL", "")
    log_level: str = os.getenv("LOG_LEVEL", "INFO").upper()


settings = Settings()

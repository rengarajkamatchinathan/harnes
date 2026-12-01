"""OpenAI-compatible gateway in front of a local or cloud inference engine.

Genie (provider kind "openai-compatible") talks to this service. The service forwards
requests to the inference engine (llama.cpp on a laptop, vLLM in the cloud) and streams
the engine's SSE response back byte for byte, so tool calls, reasoning and usage chunks
reach Genie exactly as the engine produced them.

Endpoints:
    GET  /health                -> gateway + engine liveness
    GET  /v1/models             -> engine model list (Genie discovery + "Test" button)
    POST /v1/chat/completions   -> streaming or non-streaming chat
"""

from __future__ import annotations

import logging
import secrets
import time
from contextlib import asynccontextmanager
from typing import Optional

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.background import BackgroundTask

from .config import settings

log = logging.getLogger("gateway")
logging.basicConfig(level=settings.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.engine = httpx.AsyncClient(
        base_url=settings.engine_url,
        # No read timeout: long generations stream for minutes.
        timeout=httpx.Timeout(connect=10.0, read=None, write=60.0, pool=10.0),
    )
    log.info("gateway up; engine=%s auth=%s", settings.engine_url, "on" if settings.api_key else "off")
    yield
    await app.state.engine.aclose()


app = FastAPI(title="Genie local model gateway", lifespan=lifespan)


def openai_error(status: int, message: str, kind: str = "server_error") -> JSONResponse:
    """Errors in the OpenAI shape, so Genie's error classifier reads them correctly."""
    return JSONResponse(status_code=status, content={"error": {"message": message, "type": kind}})


def check_auth(request: Request) -> None:
    """Bearer-key check. Disabled when GATEWAY_API_KEY is unset (local dev)."""
    if not settings.api_key:
        return
    header = request.headers.get("authorization", "")
    token: Optional[str] = header[7:] if header.lower().startswith("bearer ") else None
    if not token or not secrets.compare_digest(token, settings.api_key):
        raise HTTPException(status_code=401, detail="invalid or missing API key")


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException) -> JSONResponse:
    kind = "authentication_error" if exc.status_code == 401 else "invalid_request_error"
    return openai_error(exc.status_code, str(exc.detail), kind)


@app.get("/health")
async def health(request: Request) -> JSONResponse:
    try:
        r = await request.app.state.engine.get("/health", timeout=5.0)
        engine = "ok" if r.status_code == 200 else f"status {r.status_code}"
    except httpx.HTTPError as e:
        engine = f"unreachable ({e.__class__.__name__})"
    return JSONResponse({"gateway": "ok", "engine": engine})


@app.get("/v1/models")
async def models(request: Request) -> Response:
    check_auth(request)
    try:
        r = await request.app.state.engine.get("/v1/models")
    except httpx.HTTPError as e:
        return openai_error(503, f"inference engine unreachable: {e}")
    return Response(content=r.content, status_code=r.status_code, media_type="application/json")


@app.post("/v1/chat/completions")
async def chat_completions(request: Request) -> Response:
    check_auth(request)
    try:
        body = await request.json()
    except ValueError:
        return openai_error(400, "request body is not valid JSON", "invalid_request_error")

    # Hook point for your own logic: routing, prompt policy, request limits ...
    if settings.default_model and not body.get("model"):
        body["model"] = settings.default_model

    engine: httpx.AsyncClient = request.app.state.engine
    started = time.monotonic()
    model = body.get("model")
    stream = bool(body.get("stream"))
    log.info("chat model=%s stream=%s messages=%d tools=%d", model, stream,
             len(body.get("messages", [])), len(body.get("tools", []) or []))

    try:
        upstream = await engine.send(
            engine.build_request("POST", "/v1/chat/completions", json=body), stream=True
        )
    except httpx.HTTPError as e:
        return openai_error(503, f"inference engine unreachable: {e}")

    if upstream.status_code != 200 or not stream:
        content = await upstream.aread()
        await upstream.aclose()
        log.info("chat done status=%d in %.1fs", upstream.status_code, time.monotonic() - started)
        return Response(content=content, status_code=upstream.status_code,
                        media_type=upstream.headers.get("content-type", "application/json"))

    async def relay():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            log.info("chat stream closed in %.1fs", time.monotonic() - started)

    return StreamingResponse(
        relay(),
        status_code=200,
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        background=BackgroundTask(upstream.aclose),
    )

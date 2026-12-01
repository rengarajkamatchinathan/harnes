"""Gateway tests against a fake engine (no model needed): .venv/bin/pytest -q"""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.config import Settings

SSE = (
    b'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'
    b'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function",'
    b'"function":{"name":"get_weather","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n'
    b"data: [DONE]\n\n"
)


def fake_engine(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/health":
        return httpx.Response(200, json={"status": "ok"})
    if request.url.path == "/v1/models":
        return httpx.Response(200, json={"object": "list", "data": [{"id": "qwen3-8b", "object": "model"}]})
    if request.url.path == "/v1/chat/completions":
        body = json.loads(request.content)
        if body.get("model") == "missing":
            return httpx.Response(404, json={"error": {"message": "model not found"}})
        if body.get("stream"):
            async def chunks():  # streamed in pieces, like a real engine
                for line in SSE.split(b"\n\n")[:-1]:
                    yield line + b"\n\n"
            return httpx.Response(200, content=chunks(), headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={"model": body.get("model"), "choices": []})
    return httpx.Response(404)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "settings", Settings(engine_url="http://engine", api_key="", default_model="qwen3-8b"))
    with TestClient(main.app) as c:
        main.app.state.engine = httpx.AsyncClient(base_url="http://engine", transport=httpx.MockTransport(fake_engine))
        yield c


def test_health(client):
    assert client.get("/health").json() == {"gateway": "ok", "engine": "ok"}


def test_models_passthrough(client):
    assert client.get("/v1/models").json()["data"][0]["id"] == "qwen3-8b"


def test_stream_is_relayed_byte_for_byte(client):
    r = client.post("/v1/chat/completions", json={"model": "qwen3-8b", "stream": True, "messages": []})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.content == SSE


def test_non_stream_and_default_model(client):
    r = client.post("/v1/chat/completions", json={"messages": []})
    assert r.status_code == 200 and r.json()["model"] == "qwen3-8b"


def test_engine_error_status_passes_through(client):
    r = client.post("/v1/chat/completions", json={"model": "missing", "stream": True, "messages": []})
    assert r.status_code == 404 and r.json()["error"]["message"] == "model not found"


def test_bad_json(client):
    r = client.post("/v1/chat/completions", content=b"{nope", headers={"content-type": "application/json"})
    assert r.status_code == 400 and r.json()["error"]["type"] == "invalid_request_error"


def test_engine_down(monkeypatch, client):
    def down(_):
        raise httpx.ConnectError("refused")
    main.app.state.engine = httpx.AsyncClient(base_url="http://engine", transport=httpx.MockTransport(down))
    assert client.post("/v1/chat/completions", json={"messages": []}).status_code == 503
    assert client.get("/health").json()["engine"].startswith("unreachable")


def test_auth_required_when_key_set(monkeypatch, client):
    monkeypatch.setattr(main, "settings", Settings(engine_url="http://engine", api_key="s3cret"))
    assert client.get("/v1/models").status_code == 401
    assert client.get("/v1/models", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/v1/models", headers={"Authorization": "Bearer s3cret"}).status_code == 200
    assert client.get("/health").status_code == 200  # health stays open for load balancers

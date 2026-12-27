import json
import threading

import pytest
from fastapi.testclient import TestClient

from app import web
from demo.server import reply as demo_reply
from tests.fake_llm import FakeLLM, default_reply


@pytest.fixture
def serve(tmp_path, monkeypatch):
    """serve(reply, delay) gives a client whose model is the fake endpoint."""
    opened = []

    def open_client(reply=default_reply, delay=0.0):
        server = FakeLLM(reply, delay=delay)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        monkeypatch.setattr(web, "DATABASE", tmp_path / "council.db")
        monkeypatch.setenv("LLM_BASE_URL", f"http://127.0.0.1:{server.server_port}/v1")
        monkeypatch.setenv("LLM_MODEL", "fake")
        client = TestClient(web.app, base_url="http://localhost:8000")
        client.__enter__()
        opened.append((client, server))
        return client

    yield open_client
    for client, server in opened:
        client.__exit__(None, None, None)
        server.shutdown()
        server.server_close()


def ask(client, council="kangs"):
    response = client.post("/api/sessions", json={"council": council, "question": "Should I?"})
    assert response.status_code == 201
    return response.json()["id"]


def read_events(client, session):
    text = client.get(f"/api/sessions/{session}/events").text
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]


@pytest.mark.parametrize("council", ["kangs", "ricks"])
def test_session_streams_and_is_saved(serve, council):
    client = serve(demo_reply, delay=0.002)
    session = ask(client, council)
    assert client.get(f"/api/sessions/{session}").json()["live"]
    events = read_events(client, session)
    assert events[0]["type"] == "session", "a tab that joins late still gets everything"
    assert events[-1] == {"type": "done", "status": "done", "error": None}
    saved = client.get(f"/api/sessions/{session}").json()
    assert saved["status"] == "done" and not saved["live"]
    assert all(f["value"] for f in saved["verdict"])
    votes = sum(len(m["votes"]) for m in saved["messages"])
    assert votes == (5 if council == "kangs" else 20), "every demo vote is readable"
    assert all(m["short"] and "SHORT" not in m["content"] for m in saved["messages"])
    assert saved["council_info"]["slug"] == council
    assert client.get("/api/sessions").json()[0]["id"] == session
    assert client.get(f"/api/sessions/{session}/events").status_code == 404


def test_stop(serve):
    client = serve(delay=0.3)
    session = ask(client)
    assert client.post(f"/api/sessions/{session}/stop").status_code == 204
    if client.get(f"/api/sessions/{session}").json()["live"]:
        assert read_events(client, session)[-1]["status"] == "stopped"
    assert client.get(f"/api/sessions/{session}").json()["status"] == "stopped"


def test_other_sites_are_refused(serve):
    client = serve()
    body = {"council": "kangs", "question": "Hi"}
    assert client.post("/api/sessions", json=body, headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/sessions", headers={"Host": "evil.example"}).status_code == 400
    assert client.get("/api/sessions").json() == []


def test_bad_requests(serve):
    client = serve()
    assert client.post("/api/sessions", json={"council": "nope", "question": "Hi"}).status_code == 404
    assert client.post("/api/sessions", json={"council": "kangs", "question": "  "}).status_code == 422
    assert client.get("/api/sessions/99").status_code == 404


def test_page_opens_without_settings(serve, monkeypatch, tmp_path):
    monkeypatch.setattr(web, "DATABASE", tmp_path / "council.db")
    monkeypatch.delenv("LLM_BASE_URL", raising=False)
    with TestClient(web.app, base_url="http://localhost:8000") as client:
        assert client.get("/").status_code == 200
        assert "LLM_BASE_URL" in client.get("/api/councils").json()["setup_error"]
        assert client.post("/api/sessions", json={"council": "kangs", "question": "Hi"}).status_code == 503

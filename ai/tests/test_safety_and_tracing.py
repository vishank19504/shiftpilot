from __future__ import annotations

import base64
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from app import copilot as copilot_module
from app.copilot import CopilotRequest, Workspace, run_copilot
from app.prompts import versions
from app.tracing import LangfuseExporter
from evals.fixtures import TODAY, scheduled_week


def _request(message: str, locked: list[str] | None = None) -> CopilotRequest:
    workers, shifts = scheduled_week()
    return CopilotRequest(message=message, today=TODAY, workers=workers, shifts=shifts, lockedShiftIds=locked or [])


def test_tools_refuse_ids_outside_this_location():
    ws = Workspace(_request("anything"))
    assert ws.propose_reassign("shift-from-another-location", "u-maya")["ok"] is False
    assert ws.propose_reassign("d0-lunch", "u-someone-at-another-location")["ok"] is False
    assert "error" in ws.find_eligible_workers("shift-from-another-location")[0]
    assert ws.changes == []


def test_started_shifts_cannot_be_reassigned():
    req = _request("Maya is sick Monday, cover her shifts", locked=["d0-cashier"])
    ws = Workspace(req)
    assert ws.propose_reassign("d0-cashier", "u-vishank")["ok"] is False
    result = run_copilot(req)
    assert all(change.shiftId != "d0-cashier" for change in result.changes)
    assert "already started" in result.reply


def test_tool_calls_are_capped_per_request():
    ws = Workspace(_request("anything"))
    for _ in range(copilot_module.MAX_TOOL_CALLS):
        assert "error" not in ws.call("get_schedule", {})
    assert "limit" in ws.call("get_schedule", {})["error"]


def test_copilot_never_changes_the_schedule_it_was_given():
    req = _request("Emma is out Friday, cover her shifts")
    before = [s.model_dump() for s in req.shifts]
    result = run_copilot(req)
    assert result.changes, "expected a proposal"
    assert [s.model_dump() for s in req.shifts] == before


def test_prompt_versions_change_with_the_prompt_source():
    v = versions()
    assert set(v) == {"swap_parser", "rules_parser", "copilot", "policy_qa"}
    assert all(len(x) == 8 for x in v.values())


def test_langfuse_exporter_sends_traces_with_basic_auth(monkeypatch):
    received: list[dict] = []
    auth_headers: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            auth_headers.append(self.headers["Authorization"])
            received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(207)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk-test")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "sk-test")
    monkeypatch.setenv("LANGFUSE_HOST", f"http://127.0.0.1:{server.server_port}")
    exporter = LangfuseExporter()
    exporter.send({"at": "2027-01-04T10:00:00+00:00", "feature": "copilot", "provider": "anthropic",
                   "model": "claude-sonnet-5-5", "promptVersion": "abc12345", "latencyMs": 900,
                   "inputTokens": 1200, "outputTokens": 300, "costUsd": 0.0081, "ok": True})
    for _ in range(50):
        if exporter.sent:
            break
        time.sleep(0.1)
    server.shutdown()

    assert exporter.sent == 1
    assert auth_headers[0] == "Basic " + base64.b64encode(b"pk-test:sk-test").decode()
    events = received[0]["batch"]
    assert [e["type"] for e in events] == ["trace-create", "generation-create"]
    generation = events[1]["body"]
    assert generation["traceId"] == events[0]["body"]["id"]
    assert generation["model"] == "claude-sonnet-5-5"
    assert generation["usage"] == {"input": 1200, "output": 300, "unit": "TOKENS"}
    assert generation["version"] == "abc12345"


def test_langfuse_exporter_is_off_without_keys(monkeypatch):
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    exporter = LangfuseExporter()
    exporter.send({"feature": "x"})
    assert exporter.enabled is False and exporter.sent == 0

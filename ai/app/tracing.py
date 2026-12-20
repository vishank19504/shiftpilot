from __future__ import annotations

import base64
import json
import os
import queue
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone

import httpx

PRICE_PER_MTOK = {"input": 3.0, "output": 15.0}

_lock = threading.Lock()
_recent: deque[dict] = deque(maxlen=500)
TRACE_FILE = os.getenv("TRACE_FILE", "traces.jsonl")


def record(feature: str, provider: str, model: str, started: float, usage: dict[str, int], ok: bool) -> dict:
    tokens_in = usage.get("input", 0)
    tokens_out = usage.get("output", 0)
    from .prompts import version

    latency_ms = int((time.perf_counter() - started) * 1000)
    input_cost = tokens_in / 1e6 * PRICE_PER_MTOK["input"]
    output_cost = tokens_out / 1e6 * PRICE_PER_MTOK["output"]
    entry = {
        "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "feature": feature,
        "provider": provider,
        "model": model,
        "promptVersion": version(feature),
        "latencyMs": latency_ms,
        "inputTokens": tokens_in,
        "outputTokens": tokens_out,
        "costUsd": round(input_cost + output_cost, 6),
        "ok": ok,
    }
    with _lock:
        _recent.append(entry)
        try:
            with open(TRACE_FILE, "a", encoding="utf-8") as log:
                log.write(json.dumps(entry) + "\n")
        except OSError:
            pass
    langfuse.send(entry)
    return entry


def recent(limit: int = 50) -> list[dict]:
    with _lock:
        return list(_recent)[-limit:][::-1]


def summary() -> dict:
    with _lock:
        rows = list(_recent)
    by_feature: dict[str, dict] = {}
    for row in rows:
        stats = by_feature.setdefault(row["feature"], {"calls": 0, "failures": 0, "costUsd": 0.0, "latencies": []})
        stats["calls"] += 1
        if not row["ok"]:
            stats["failures"] += 1
        stats["costUsd"] += row["costUsd"]
        stats["latencies"].append(row["latencyMs"])
    summary_by_feature = {}
    for name, stats in by_feature.items():
        latencies = sorted(stats["latencies"])
        count = len(latencies)
        p50 = latencies[count // 2]
        p95 = latencies[min(count - 1, int(0.95 * count))]
        summary_by_feature[name] = {
            "calls": stats["calls"],
            "failures": stats["failures"],
            "costUsd": round(stats["costUsd"], 4),
            "p50LatencyMs": p50,
            "p95LatencyMs": p95,
        }
    return summary_by_feature


class LangfuseExporter:

    def __init__(self) -> None:
        self.public = os.getenv("LANGFUSE_PUBLIC_KEY")
        self.secret = os.getenv("LANGFUSE_SECRET_KEY")
        self.host = os.getenv("LANGFUSE_HOST", "https://cloud.langfuse.com").rstrip("/")
        self.enabled = bool(self.public and self.secret)
        self.sent = 0
        self.failed = 0
        self._queue: "queue.Queue[dict]" = queue.Queue(maxsize=1000)
        if self.enabled:
            threading.Thread(target=self._run, daemon=True).start()

    def send(self, entry: dict) -> None:
        if not self.enabled:
            return
        try:
            self._queue.put_nowait(entry)
        except queue.Full:
            self.failed += 1

    @staticmethod
    def events(entry: dict) -> list[dict]:
        end = datetime.fromisoformat(entry["at"])
        start = end - timedelta(milliseconds=entry["latencyMs"])
        trace_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()
        meta = {"provider": entry["provider"], "promptVersion": entry.get("promptVersion"), "costUsd": entry["costUsd"]}
        return [
            {"id": str(uuid.uuid4()), "type": "trace-create", "timestamp": now,
             "body": {"id": trace_id, "name": entry["feature"], "timestamp": start.isoformat(), "metadata": meta,
                      "tags": [entry["feature"], entry["provider"]]}},
            {"id": str(uuid.uuid4()), "type": "generation-create", "timestamp": now,
             "body": {"id": str(uuid.uuid4()), "traceId": trace_id, "name": entry["feature"], "model": entry["model"],
                      "startTime": start.isoformat(), "endTime": end.isoformat(),
                      "usage": {"input": entry["inputTokens"], "output": entry["outputTokens"], "unit": "TOKENS"},
                      "level": "DEFAULT" if entry["ok"] else "ERROR",
                      "version": entry.get("promptVersion"), "metadata": meta}},
        ]

    def _run(self) -> None:
        auth = base64.b64encode(f"{self.public}:{self.secret}".encode()).decode()
        with httpx.Client(timeout=10) as client:
            while True:
                batch = [self._queue.get()]
                while len(batch) < 50:
                    try:
                        batch.append(self._queue.get(timeout=1))
                    except queue.Empty:
                        break
                events = [e for entry in batch for e in self.events(entry)]
                try:
                    res = client.post(f"{self.host}/api/public/ingestion", json={"batch": events},
                                      headers={"Authorization": f"Basic {auth}"})
                    if res.status_code < 300:
                        self.sent += len(batch)
                    else:
                        self.failed += len(batch)
                except httpx.HTTPError:
                    self.failed += len(batch)


langfuse = LangfuseExporter()

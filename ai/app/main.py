from __future__ import annotations

import os
import time

from fastapi import Depends, FastAPI, Header, HTTPException

from . import forecast as forecasting
from . import policy, tracing
from .baseline import solve_greedy
from .copilot import CopilotRequest, CopilotResponse, run_copilot
from .llm import model_name, provider
from .rules_parser import RuleParseRequest, RuleParseResult, parse_rule
from .schemas import SolveRequest, SolveResult
from .solver import solve
from .swap_parser import ParsedSwap, SwapParseRequest, parse_swap


def check_token(x_internal_token: str | None = Header(default=None)) -> None:
    expected = os.getenv("AI_INTERNAL_TOKEN")
    if expected and x_internal_token != expected:
        raise HTTPException(status_code=401, detail="Invalid internal token")


app = FastAPI(title="ShiftPilot AI service", version="1.0.0", dependencies=[Depends(check_token)])


@app.on_event("startup")
def _startup() -> None:
    policy.load_handbook()
    forecasting.warm()


@app.get("/health")
def health() -> dict:
    return {"ok": True, "llmProvider": provider(), "model": model_name()}


@app.post("/solve", response_model=SolveResult)
def solve_schedule(req: SolveRequest) -> SolveResult:
    return solve(req)


@app.post("/solve/greedy", response_model=SolveResult)
def solve_schedule_greedy(req: SolveRequest) -> SolveResult:
    return solve_greedy(req)


@app.post("/swaps/parse", response_model=ParsedSwap)
def swaps_parse(req: SwapParseRequest) -> ParsedSwap:
    started = time.perf_counter()
    result = parse_swap(req)
    if result.mode == "offline":
        tracing.record("swap_parser", "offline", "offline-rules", started, {}, True)
    return result


@app.post("/rules/parse", response_model=RuleParseResult)
def rules_parse(req: RuleParseRequest) -> RuleParseResult:
    started = time.perf_counter()
    result = parse_rule(req)
    if result.mode == "offline":
        tracing.record("rules_parser", "offline", "offline-rules", started, {}, True)
    return result


@app.post("/copilot", response_model=CopilotResponse)
def copilot(req: CopilotRequest) -> CopilotResponse:
    started = time.perf_counter()
    result = run_copilot(req)
    if result.mode == "offline":
        tracing.record("copilot", "offline", "offline-planner", started, {}, True)
    return result


@app.post("/forecast", response_model=forecasting.ForecastResponse)
def forecast(req: forecasting.ForecastRequest) -> forecasting.ForecastResponse:
    return forecasting.forecast(req)


@app.post("/policy/ask", response_model=policy.PolicyAnswer)
def policy_ask(req: policy.PolicyQuestion) -> policy.PolicyAnswer:
    started = time.perf_counter()
    result = policy.answer(req)
    if result.mode == "offline":
        tracing.record("policy_qa", "offline", "tfidf-extractive", started, {}, True)
    return result


@app.get("/policy/sections", response_model=list[policy.Section])
def policy_sections() -> list[policy.Section]:
    return policy.sections()


@app.post("/policy/document", response_model=list[policy.Section])
def policy_document(body: dict) -> list[policy.Section]:
    text = body.get("markdown", "")
    if len(text) > 200_000:
        raise HTTPException(status_code=413, detail="Handbook is too large")
    try:
        return policy.load_handbook(text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/traces")
def traces(limit: int = 50) -> dict:
    return {"recent": tracing.recent(limit), "summary": tracing.summary()}

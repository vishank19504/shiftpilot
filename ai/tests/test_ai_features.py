from fastapi.testclient import TestClient

from app.forecast import ForecastRequest, TemplateIn, _staffing, forecast
from app.main import app
from app.policy import PolicyQuestion, answer, split_sections
from app.rules_parser import Person, RuleParseRequest, parse_rule
from app.swap_parser import SwapParseRequest, parse_swap
from app.textparse import find_days, find_time_range
from evals.fixtures import MAYA_SHIFTS, ROSTER, TODAY
from evals.run import THRESHOLDS, _check, run_all


def test_time_ranges_read_like_people_say_them():
    assert find_time_range("can't do 4-8") == (960, 1200)
    assert find_time_range("7-11") == (420, 660)
    assert find_time_range("11-3") == (660, 900)
    assert find_time_range("16:00-20:00") == (960, 1200)
    assert find_time_range("4pm to 8") == (960, 1200)


def test_days_come_back_in_the_order_written():
    assert find_days("trade tuesday for a weekend shift")[0] == 1


def test_swap_parser_never_returns_a_shift_that_is_not_mine():
    result = parse_swap(SwapParseRequest(message="can't do Wednesday", today=TODAY, myShifts=MAYA_SHIFTS))
    assert result.matchedShiftId is None
    assert result.followUp


def test_rules_readback_comes_from_the_spec():
    result = parse_rule(RuleParseRequest(text="Nobody closes more than 3 nights in a row",
                                         roster=[Person(**p) for p in ROSTER]))
    assert result.readback == "At most 3 closing shifts in a row, for everyone."


def test_unsupported_rule_is_refused_not_guessed():
    result = parse_rule(RuleParseRequest(text="Pay overtime after 40 hours", roster=[Person(**p) for p in ROSTER]))
    assert result.status == "unsupported" and result.spec is None


def test_policy_says_not_found_instead_of_guessing():
    assert answer(PolicyQuestion(question="Who is the CEO of the company?")).status == "not_found"


def test_handbook_sections_split_on_headings():
    sections = split_sections("# Title\n\n## One\nFirst.\n\n## Two\nSecond.")
    assert [s.id for s in sections] == ["one", "two"]


def test_forecast_model_beats_seasonal_naive_in_backtest():
    result = forecast(ForecastRequest(locationId="test", templates=[
        TemplateIn(id="t", label="Lunch", days=[0], startMin=660, endMin=900, staffNeeded=2)]))
    assert result.backtest["gradient_boosting"].mape < result.backtest["seasonal_naive"].mape
    assert 1 <= result.suggestions[0].suggested <= 6
    assert "synthetic" in result.dataSource


def test_duplicate_template_days_do_not_double_count_staff_on_the_floor():
    templates = [
        TemplateIn(id="lunch", label="Lunch", days=[0, 0], startMin=720, endMin=780, staffNeeded=1),
        TemplateIn(id="cashier", label="Cashier", days=[0], startMin=720, endMin=780,
                   staffNeeded=2, staffByDay={"0": 3}),
    ]
    suggestions = _staffing(templates, {(0, 12): 210})
    assert [(s.templateId, s.current, s.suggested) for s in suggestions] == [
        ("lunch", 1, 2), ("lunch", 1, 2), ("cashier", 3, 5),
    ]


def test_eval_scorecard_meets_every_threshold():
    card = run_all()
    failing = [key for key, limit in THRESHOLDS.items() if not _check(card, key, limit)]
    assert failing == []


def test_http_endpoints_smoke():
    with TestClient(app) as client:
        assert client.get("/health").json()["ok"] is True
        parsed = client.post("/swaps/parse", json={"message": "can't do thursday 4-8", "today": TODAY,
                                                   "myShifts": [s.model_dump() for s in MAYA_SHIFTS]}).json()
        assert parsed["matchedShiftId"] == "s-thu-dinner"
        sections = client.get("/policy/sections").json()
        assert len(sections) >= 10
        traces = client.get("/traces").json()
        assert "swap_parser" in traces["summary"]

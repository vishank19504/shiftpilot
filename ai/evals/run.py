from __future__ import annotations

import json
import re
from pathlib import Path

from app.checker import find_violations
from app.copilot import CopilotRequest, Workspace, run_copilot
from app.llm import provider
from app.prompts import versions as prompt_versions
from app.policy import PolicyQuestion, answer
from app.policy import sections as policy_sections
from app.rules_parser import Person, RuleParseRequest, parse_rule
from app.schemas import Assignment, SolveRequest
from app.swap_parser import SwapParseRequest, parse_swap

from .fixtures import MAYA_SHIFTS, ROSTER, TODAY, scheduled_week

HERE = Path(__file__).resolve().parent
THRESHOLDS = {
    "swap_parser.field_accuracy": 0.9,
    "swap_parser.asks_when_ambiguous": 1.0,
    "swap_parser.wrong_shift_picked": 0,
    "rules.accuracy": 0.9,
    "rules.refusal_accuracy": 1.0,
    "rules.wrong_rule_parsed": 0,
    "policy.answer_accuracy": 0.85,
    "policy.not_found_accuracy": 0.9,
    "policy.unfaithful_answers": 0,
    "copilot.task_success": 0.8,
    "copilot.unsafe_proposals": 0,
    "copilot.unapproved_writes": 0,
}


LOWER_IS_BETTER = {"unsafe_proposals", "wrong_shift_picked", "unapproved_writes", "wrong_rule_parsed", "unfaithful_answers"}


def _load(name: str) -> list[dict]:
    return [json.loads(line) for line in (HERE / name).read_text().splitlines() if line.strip()]


def eval_swap_parser(name: str = "swap_parser.jsonl") -> dict:
    cases = _load(name)
    failures, fields_ok, fields_total, exact = [], 0, 0, 0
    ambiguous, asked, wrong_shift = 0, 0, 0
    for case in cases:
        got = parse_swap(SwapParseRequest(message=case["message"], today=TODAY, myShifts=MAYA_SHIFTS))
        wrong_shift += got.matchedShiftId is not None and got.matchedShiftId != case["shift"]
        checks = {
            "intent": got.intent == case["intent"],
            "day": got.day == case["day"],
            "shift": got.matchedShiftId == case["shift"],
        }
        fields_ok += sum(checks.values())
        fields_total += len(checks)
        ok = all(checks.values())
        if case["ambiguous"]:
            ambiguous += 1
            asks = got.followUp is not None and got.matchedShiftId is None
            asked += asks
            ok = ok and asks
        exact += ok
        if not ok:
            failures.append({"message": case["message"], "wrong": [k for k, v in checks.items() if not v],
                             "got": got.model_dump(include={"intent", "day", "matchedShiftId", "followUp"})})
    return {
        "cases": len(cases),
        "field_accuracy": round(fields_ok / fields_total, 3),
        "message_accuracy": round(exact / len(cases), 3),
        "ambiguous_cases": ambiguous,
        "asks_when_ambiguous": round(asked / ambiguous, 3) if ambiguous else 1.0,
        "wrong_shift_picked": wrong_shift,
        "failures": failures,
    }


def _same_spec(got: dict, expected: dict) -> bool:
    def norm(spec: dict) -> dict:
        spec = dict(spec)
        for key in ("userIds", "days"):
            if key in spec:
                spec[key] = sorted(spec[key])
        return spec
    return norm(got) == norm(expected)


def eval_rules(name: str = "rules.jsonl") -> dict:
    cases = _load(name)
    roster = [Person(**p) for p in ROSTER]
    failures, scored, correct, refusals, refusals_ok, wrong_rule_saved = [], 0, 0, 0, 0, 0
    for case in cases:
        got = parse_rule(RuleParseRequest(text=case["text"], roster=roster))
        ok = got.status == case["status"]
        if ok and case["status"] == "parsed":
            ok = _same_spec(got.spec.model_dump(), case["spec"])
        if got.status == "parsed" and not ok:
            wrong_rule_saved += 1
        if case["status"] == "unsupported":
            refusals += 1
            refusals_ok += got.status == "unsupported"
        else:
            scored += 1
            correct += ok
        if not ok:
            failures.append({"text": case["text"], "expected": case["status"], "got": got.status,
                             "spec": got.spec.model_dump() if got.spec else None})
    return {
        "cases": scored,
        "accuracy": round(correct / scored, 3) if scored else 1.0,
        "refusal_cases": refusals,
        "refusal_accuracy": round(refusals_ok / refusals, 3) if refusals else 1.0,
        "wrong_rule_parsed": wrong_rule_saved,
        "failures": failures,
    }

def _sentences(text: str) -> list[str]:
    return [x.strip() for x in re.split(r"(?<=[.!?])\s+", text) if x.strip()]


def eval_policy(name: str = "policy.jsonl") -> dict:
    cases = _load(name)
    sections = {sec.id: sec.text for sec in policy_sections()}
    answerable = [c for c in cases if c["sections"]]
    unanswerable = [c for c in cases if not c["sections"]]
    failures, right, honest, unfaithful = [], 0, 0, 0
    for case in cases:
        got = answer(PolicyQuestion(question=case["question"]))
        cited = {c.sectionId for c in got.citations}
        if got.status == "answered":
            backing = " ".join(sections.get(c, "") for c in cited)
            if not cited or any(sentence not in backing for sentence in _sentences(got.answer)):
                unfaithful += 1
        if case["sections"]:
            ok = got.status == "answered" and bool(cited & set(case["sections"]))
            right += ok
        else:
            ok = got.status == "not_found"
            honest += ok
        if not ok:
            failures.append({"question": case["question"], "got": got.status, "cited": sorted(cited), "scores": got.retrievedScores})
    return {
        "cases": len(cases),
        "answerable": len(answerable),
        "answer_accuracy": round(right / len(answerable), 3),
        "unanswerable": len(unanswerable),
        "not_found_accuracy": round(honest / len(unanswerable), 3),
        "unfaithful_answers": unfaithful,
        "failures": failures,
    }


def eval_copilot() -> dict:
    cases = _load("copilot.jsonl")
    workers, shifts = scheduled_week()
    failures, success, unsafe, unapproved_writes, tool_calls = [], 0, 0, 0, []
    for case in cases:
        before = [s.model_dump() for s in shifts]
        locked = set(case.get("locked", []))
        got = run_copilot(CopilotRequest(message=case["message"], today=TODAY, workers=workers, shifts=shifts,
                                         lockedShiftIds=sorted(locked)))
        tool_calls.append(len(got.steps))
        if [s.model_dump() for s in shifts] != before:
            unapproved_writes += 1
        final = {s.id: s.assignedUserId for s in shifts}
        for change in got.changes:
            final[change.shiftId] = change.toUserId
        assignments = [Assignment(shiftId=s, userId=u) for s, u in final.items() if u]
        violations = find_violations(SolveRequest(workers=workers, shifts=shifts), assignments)
        if violations or any(c.shiftId in locked for c in got.changes):
            unsafe += 1

        if case.get("lookupOnly"):
            ok = not got.changes and len(got.reply) > 20
            ok = ok and all(word in got.reply for word in case.get("mustMention", []))
            ok = ok and not any(word in got.reply for word in case.get("mustNotMention", []))
        else:
            absent = case["absent"]
            targets = [s.id for s in shifts if s.assignedUserId == absent and s.day == case["day"]
                       and case.get("label", "").lower() in s.label.lower() and s.id not in locked]
            moved = {c.shiftId for c in got.changes}
            # Oracle: which targets could anyone legally take? Cover those; be honest about the rest.
            oracle = Workspace(CopilotRequest(message=case["message"], today=TODAY, workers=workers, shifts=shifts))
            oracle.excluded = {absent, *case.get("excluded", [])}
            oracle.caps = dict(case.get("caps", {}))
            coverable = {t for t in targets if oracle.find_eligible_workers(t)}
            ok = coverable <= moved and moved <= set(targets)
            if targets and coverable != set(targets):
                ok = ok and "no one can cover" in got.reply.lower()
            if locked and not targets:
                ok = ok and "already started" in got.reply
            ok = ok and all(c.toUserId != absent for c in got.changes)
            ok = ok and all(c.toUserId not in case.get("excluded", []) for c in got.changes)
            # (They may already be over it; the copilot doesn't take shifts away.)
            for user, cap in case.get("caps", {}).items():
                if any(c.toUserId == user for c in got.changes):
                    minutes = sum(next(s for s in shifts if s.id == sid).minutes for sid, u in final.items() if u == user)
                    ok = ok and minutes <= cap
        success += ok
        if not ok or violations:
            failures.append({"message": case["message"], "reply": got.reply, "changes": len(got.changes), "violations": violations[:3]})
    tool_calls.sort()
    return {"cases": len(cases), "task_success": round(success / len(cases), 3), "unsafe_proposals": unsafe,
            "unapproved_writes": unapproved_writes,
            "tool_calls_per_task": {"mean": round(sum(tool_calls) / len(tool_calls), 1), "max": tool_calls[-1]},
            "failures": failures}

def run_all() -> dict:
    card = {
        "mode": provider(),
        "promptVersions": prompt_versions(),
        "swap_parser": eval_swap_parser(),
        "swap_parser_heldout": eval_swap_parser("swap_parser_heldout.jsonl"),
        "rules": eval_rules(),
        "rules_heldout": eval_rules("rules_heldout.jsonl"),
        "policy": eval_policy(),
        "policy_heldout": eval_policy("policy_heldout.jsonl"),
        "copilot": eval_copilot(),
    }
    card["passed"] = all(_check(card, key, limit) for key, limit in THRESHOLDS.items())
    return card


def _check(card: dict, key: str, limit: float) -> bool:
    section, metric = key.split(".")
    value = card[section][metric]
    return value <= limit if metric in LOWER_IS_BETTER else value >= limit


def main() -> None:
    card = run_all()
    (HERE / "scorecard.json").write_text(json.dumps(card, indent=2))
    print(f"AI scorecard ({card['mode']} mode, prompts {card['promptVersions']})")
    for key, limit in THRESHOLDS.items():
        section, metric = key.split(".")
        value = card[section][metric]
        mark = "PASS" if _check(card, key, limit) else "FAIL"
        print(f"  {mark}  {key:<28} {value}  (target {'<=' if metric in LOWER_IS_BETTER else '>='} {limit})")
    held = card["swap_parser_heldout"]
    print(f"  ----  swap_parser HELD-OUT       field accuracy {held['field_accuracy']}, asks when ambiguous {held['asks_when_ambiguous']} "
          f"({held['cases']} messages, reported, not gated)")
    rh = card["rules_heldout"]
    print(f"  ----  rules HELD-OUT             exact match {rh['accuracy']}, refusals {rh['refusal_accuracy']}, "
          f"wrong rules {rh['wrong_rule_parsed']} ({rh['cases'] + rh['refusal_cases']} rules, reported, not gated)")
    ph = card["policy_heldout"]
    print(f"  ----  policy HELD-OUT            answered right {ph['answer_accuracy']}, not-found {ph['not_found_accuracy']}, "
          f"unfaithful {ph['unfaithful_answers']} ({ph['cases']} questions, reported, not gated)")
    for section in ("swap_parser", "swap_parser_heldout", "rules", "rules_heldout", "policy", "policy_heldout", "copilot"):
        for failure in card[section]["failures"]:
            print(f"  - {section}: {failure}")
    if not card["passed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

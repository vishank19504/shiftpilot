from __future__ import annotations

import hashlib
import inspect
from functools import lru_cache


@lru_cache(maxsize=1)
def versions() -> dict[str, str]:
    # Prompt source text also determines the version shown in traces and evals.
    from . import copilot, policy, rules_parser, swap_parser

    sources = {
        "swap_parser": [swap_parser._parse_live],
        "rules_parser": [rules_parser._parse_live],
        "copilot": [copilot._system_prompt, copilot.TOOL_SPECS],
        "policy_qa": [policy._answer_live],
    }
    versions_by_feature = {}
    for feature, parts in sources.items():
        text = "".join(inspect.getsource(p) if callable(p) else repr(p) for p in parts)
        versions_by_feature[feature] = hashlib.sha1(text.encode()).hexdigest()[:8]
    return versions_by_feature


def version(feature: str) -> str | None:
    try:
        return versions().get(feature)
    except Exception:
        return None

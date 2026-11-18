# SPDX-License-Identifier: AGPL-3.0-only
"""What a soak instance did (`soak.sh`), from the files it wrote.

    python3 -I docs/agent-2026-11-13/live/soak-report.py tmp/soak/<name> [...]

Prints one JSON object an instance and writes it beside the instance's
files as `report.json`:

- the pages the browser loaded through the proxy: how many, how many
  failed and how, each ytfilter notice the page showed and when first;
- the latency the proxy adds: the same address loaded without it, a
  moment later, in a browser of its own (every fourth action), compared
  pair by pair;
- the model calls, from the provider's own `usage` (the relay's log):
  tokens by kind, dollars at list prices, a rate limit's refusals and
  whether the daemon's wait got past them;
- **the accounting check**: what the plugin's inference grant says was
  spent (`state.tokens`, `state.day_tokens`) against the sum of the
  provider's `usage` for the calls it answered.
"""

import collections
import json
import os
import re
import statistics
import sys

# Dollars per million tokens (input, output, cache read); a cache write is
# 1.25 times the input price. As `capabilities/annotate/eval/lib.py`.
PRICES = {"claude-haiku-5-5": (0.10, 0.50, 0.01), "claude-sonnet-5-5": (2.00, 10.00, 0.10), "claude-opus-5-5": (4.00, 20.00, 0.20)}


def rows(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def q(xs, p):
    xs = sorted(x for x in xs if x is not None)
    return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else None


def spread(xs):
    xs = [x for x in xs if x is not None]
    return {"n": len(xs), "p50": q(xs, 0.5), "p90": q(xs, 0.9), "max": max(xs) if xs else None}


def report(directory):
    name = os.path.basename(directory.rstrip("/"))
    drive = rows(os.path.join(directory, "drive.jsonl"))
    usage = rows(os.path.join(directory, "usage.jsonl"))
    proxied = [r for r in drive if r["via"] == "proxy"]
    direct = {r["n"]: r for r in drive if r["via"] == "direct"}
    out = {"name": name}

    # ==========================================================================
    # Pages
    # ==========================================================================
    if proxied:
        first, last = proxied[0]["t"], proxied[-1]["t"]
        out["browsing"] = {"from": first, "to": last, "pages": len(proxied), "by_kind": dict(collections.Counter(r["kind"] for r in proxied))}
    bad = [r for r in proxied if not r["ok"]]
    out["failures"] = {
        "pages_not_ok": len(bad),
        "what": dict(collections.Counter((r.get("error") or f"status {r.get('status')}, {r.get('videos')} videos")[:80] for r in bad)),
        "pages_with_failed_requests": sum(1 for r in proxied if r["failed_requests"]),
        "the_same_without_the_proxy": sum(1 for r in direct.values() if r["failed_requests"]),
        "scrolls_with_no_more_in_20s": sum(1 for r in proxied for m in r.get("more_ms", []) if m is None),
    }
    notices = collections.OrderedDict()
    for r in proxied:
        for text in set(r["notices"]):
            slot = notices.setdefault(text, {"pages": 0, "first": r["t"], "first_page": r["n"]})
            slot["pages"] += 1
    out["notices"] = notices
    out["pages_with_no_notice"] = sum(1 for r in proxied if not r["notices"])

    # ==========================================================================
    # Latency, pair by pair
    # ==========================================================================
    pairs = [(r, direct[r["n"]]) for r in proxied if r["n"] in direct and r["ok"] and direct[r["n"]]["ok"]]
    diff = lambda k: [a[k] - b[k] for a, b in pairs if a.get(k) is not None and b.get(k) is not None]
    more = lambda rs: [m for r in rs for m in r.get("more_ms", []) if m is not None]
    out["latency_ms"] = {
        "pairs": len(pairs),
        "document_through_the_proxy": spread([a.get("ms_dom") for a, _ in pairs]),
        "document_direct": spread([b.get("ms_dom") for _, b in pairs]),
        "document_added": spread(diff("ms_dom")),
        "first_video_through_the_proxy": spread([a.get("ms_first_video") for a, _ in pairs]),
        "first_video_direct": spread([b.get("ms_first_video") for _, b in pairs]),
        "first_video_added": spread(diff("ms_first_video")),
        "more_on_scroll_through_the_proxy": spread(more([a for a, _ in pairs])),
        "more_on_scroll_direct": spread(more([b for _, b in pairs])),
    }

    # ==========================================================================
    # Model calls, by the provider's own figures
    # ==========================================================================
    answered = [u for u in usage if u.get("status") == 200 and u.get("usage")]
    refused = [u for u in usage if u.get("status") != 200]
    tokens = collections.Counter()
    usd = 0.0
    for u in answered:
        us = u["usage"]
        inp, outp, read = PRICES.get(u.get("model"), (0, 0, 0))
        tokens["fresh_input"] += us.get("input_tokens", 0)
        tokens["cache_written"] += us.get("cache_creation_input_tokens", 0)
        tokens["cache_read"] += us.get("cache_read_input_tokens", 0)
        tokens["output"] += us.get("output_tokens", 0)
        usd += (us.get("input_tokens", 0) * inp + us.get("cache_creation_input_tokens", 0) * inp * 1.25 + us.get("cache_read_input_tokens", 0) * read + us.get("output_tokens", 0) * outp) / 1e6
    total = sum(tokens.values())
    minutes = (usage[-1]["t"] - usage[0]["t"]) / 60 if len(usage) > 1 else 0
    out["model"] = {
        "calls_answered": len(answered),
        "calls_refused": dict(collections.Counter(u.get("status") for u in refused)),
        "models": dict(collections.Counter(u.get("model") for u in answered)),
        "system_prompt_marked_for_the_cache": sum(1 for u in answered if u.get("system_cached")),
        "calls_that_read_the_cache": sum(1 for u in answered if u["usage"].get("cache_read_input_tokens", 0) > 0),
        "tokens": dict(tokens),
        "tokens_total": total,
        "usd": round(usd, 4),
        "minutes_of_model_use": round(minutes, 1),
        "tokens_an_hour_while_asking": round(total / minutes * 60) if minutes else None,
        "usd_an_hour_while_asking": round(usd / minutes * 60, 3) if minutes else None,
        "call_ms": spread([u.get("ms") for u in answered]),
    }

    # ==========================================================================
    # The accounting check
    # ==========================================================================
    grants = rows(os.path.join(directory, "grants-after.json"))
    inference = [g for g in grants if g.get("kind") == "inference"]
    if inference:
        spent = inference[0]["spent"]
        out["accounting"] = {
            "the_grant_says": {"tokens": spent.get("tokens"), "day_tokens": spent.get("day_tokens"), "calls": spent.get("calls")},
            "the_provider_says": total,
            "difference": (spent.get("tokens") or 0) - total,
            "scope": inference[0]["scope"]["allow"],
        }

    # ==========================================================================
    # The log
    # ==========================================================================
    log = os.path.join(directory, "witm.log")
    if os.path.exists(log):
        with open(log, encoding="utf-8", errors="replace") as f:
            text = re.sub(r"(\\x1b|\x1b)\[[0-9;]*m", "", f.read())
        lines = text.splitlines()
        out["log"] = {
            "lines": len(lines),
            "panics": sum(1 for line in lines if "panicked" in line),
            "errors": sum(1 for line in lines if " ERROR " in line),
            "warnings": dict(collections.Counter(re.sub(r"[0-9a-f]{12,}|\d+", "#", line.split(" WARN ", 1)[1])[:110] for line in lines if " WARN " in line).most_common(8)),
            "refused_and_charged_nothing": sum(1 for line in lines if "nothing charged" in line),
            "calls_settled_on_the_providers_usage": sum(1 for line in lines if "settled on the provider's usage" in line),
        }
    with open(os.path.join(directory, "report.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1, ensure_ascii=False)
    return out


if __name__ == "__main__":
    for d in sys.argv[1:]:
        print(json.dumps(report(d), indent=1, ensure_ascii=False))

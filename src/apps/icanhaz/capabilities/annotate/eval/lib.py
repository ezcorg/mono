# SPDX-License-Identifier: AGPL-3.0-only
"""The plumbing of the annotate evaluation: the Messages API client, the
bridge to the shipped prompt and parser, the call store and the ledger.

Standard library only (run with `python3 -I`). What the *annotator* does is
never reimplemented here: prompts come from, and replies are read by, the
`evalkit` example of `annotate-core` (the shipped `prompt.rs`, `reply.rs`
and `rubric.rs`). This file sends what that program wrote and stores what
came back.
"""

import collections
import concurrent.futures
import gzip
import hashlib
import json
import os
import random
import re
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "../../../../../.."))
RESULTS = os.path.join(HERE, "results")
CALLS = os.path.join(RESULTS, "calls")

# ==============================================================================
# Prices
# ==============================================================================

# US dollars per million tokens: (input, output, cache read). A cache write
# with the default five-minute lifetime is 1.25 times the input price. From
# Anthropic's published table as of 2026-11-03; Haiku 5.5's are for prompts
# up to 100K tokens, which every call here is.
PRICES = {
    "claude-fable-5-2": (8.00, 40.00, 0.20),
    "claude-fable-5-1": (10.00, 50.00, 0.25),
    "claude-fable-5": (10.00, 50.00, 1.00),
    "claude-opus-5-5": (4.00, 20.00, 0.20),
    "claude-opus-5": (5.00, 25.00, 0.50),
    "claude-opus-4-8": (5.00, 25.00, 0.50),
    "claude-opus-4-7": (5.00, 25.00, 0.50),
    "claude-opus-4-6": (5.00, 25.00, 0.50),
    "claude-opus-4-5-20251101": (5.00, 25.00, 0.50),
    "claude-sonnet-5-5": (2.00, 10.00, 0.10),
    "claude-sonnet-5": (2.00, 10.00, 0.20),
    "claude-sonnet-4-6": (3.00, 15.00, 0.30),
    "claude-sonnet-4-5-20250929": (3.00, 15.00, 0.30),
    "claude-haiku-5-5": (0.10, 0.50, 0.01),
    "claude-haiku-4-5-20251001": (1.00, 5.00, 0.10),
}


def cost(model, usage):
    """Dollars for one call's `usage` as the API reported it."""
    inp, out, read = PRICES[model]
    return (
        usage.get("input_tokens", 0) * inp
        + usage.get("cache_creation_input_tokens", 0) * inp * 1.25
        + usage.get("cache_read_input_tokens", 0) * read
        + usage.get("output_tokens", 0) * out
    ) / 1e6


# ==============================================================================
# The shipped prompt and parser (the Rust kit)
# ==============================================================================

KIT = os.environ.get("EVALKIT", os.path.join(REPO, "tmp/eval-target/release/examples/evalkit"))


def kit(op, calls):
    """Run `evalkit <op>` over `calls`; the answers, in order."""
    if not calls:
        return []
    feed = "\n".join(json.dumps(c, ensure_ascii=False) for c in calls) + "\n"
    out = subprocess.run([KIT, op], input=feed.encode(), capture_output=True, check=True)
    answers = [json.loads(line) for line in out.stdout.decode().splitlines() if line.strip()]
    if len(answers) != len(calls):
        raise RuntimeError(f"evalkit {op}: {len(calls)} calls, {len(answers)} answers")
    for a in answers:
        if "error" in a:
            raise RuntimeError(f"evalkit {op}: {a['error']} (id {a.get('id')})")
    return answers


# ==============================================================================
# The call store: every API call ever made, so none is paid for twice
# ==============================================================================


class Store:
    """An append-only JSON-lines file per experiment, keyed by what was
    asked. A call already in the store is never sent again; a failed
    attempt goes to `<name>.errors.jsonl` and is retried on the next run.
    """

    def __init__(self, name, also=()):
        os.makedirs(CALLS, exist_ok=True)
        self.path = os.path.join(CALLS, name + ".jsonl")
        self.err_path = os.path.join(CALLS, name + ".errors.jsonl")
        self.lock = threading.Lock()
        self.rows = {}
        self.torn = 0
        # `also`: stores whose rows count as this one's (an experiment's
        # first calls were kept in one file for all its models).
        for base in tuple(also) + (name,):
            for path, opener in ((os.path.join(CALLS, base + ".jsonl.gz"), gzip.open), (os.path.join(CALLS, base + ".jsonl"), open)):
                if not os.path.exists(path):
                    continue
                with opener(path, "rt", encoding="utf-8") as f:
                    for line in f:
                        if not line.strip():
                            continue
                        try:
                            row = json.loads(line)
                        except ValueError:
                            # Two processes appending at once can tear a
                            # line; the call is then simply sent again.
                            self.torn += 1
                            continue
                        self.rows[row["key"]] = row
        self.out = open(self.path, "a", encoding="utf-8")

    def get(self, key):
        return self.rows.get(key)

    def put(self, row):
        with self.lock:
            self.rows[row["key"]] = row
            self.out.write(json.dumps(row, ensure_ascii=False) + "\n")
            self.out.flush()

    def error(self, row):
        with self.lock:
            with open(self.err_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")


def key_of(*parts):
    h = hashlib.sha256()
    for p in parts:
        b = p if isinstance(p, bytes) else str(p).encode()
        h.update(len(b).to_bytes(8, "big"))
        h.update(b)
    return h.hexdigest()[:32]


# ==============================================================================
# The ledger: dollars from the API's own `usage`, and a hard stop
# ==============================================================================


def scan_calls():
    """Spend by experiment and model, summed from every stored call: the
    ledger is derived from the calls, never kept beside them, so several
    harness processes can run at once and none can lose another's spend."""
    by = {}
    total = 0.0
    calls = 0
    if os.path.isdir(CALLS):
        for name in sorted(os.listdir(CALLS)):
            if not (name.endswith(".jsonl") or name.endswith(".jsonl.gz")):
                continue
            if ".errors." in name:
                # A reply from the wrong model was paid for and thrown away.
                total += sum(row.get("usd", 0.0) for row in load_jsonl(os.path.join(CALLS, name)))
                continue
            exp = name.split(".")[0]
            for row in load_jsonl(os.path.join(CALLS, name)):
                slot = by.setdefault(f"{exp}|{row['model']}", {"calls": 0, "usd": 0.0, "in": 0, "out": 0, "cache_write": 0, "cache_read": 0, "retried": 0})
                u = row["usage"]
                slot["calls"] += 1
                slot["usd"] += row["usd"]
                slot["in"] += u.get("input_tokens", 0)
                slot["out"] += u.get("output_tokens", 0)
                slot["cache_write"] += u.get("cache_creation_input_tokens", 0)
                slot["cache_read"] += u.get("cache_read_input_tokens", 0)
                slot["retried"] += 1 if row.get("attempts", 1) > 1 else 0
                total += row["usd"]
                calls += 1
    return {"total_usd": round(total, 4), "calls": calls, "by": by}


class Ledger:
    """What the harness has spent: every stored call at the start, plus
    this process's own calls since. `cap` stops new calls once that
    reaches it (calls in flight still settle). `results/ledger.json` is
    rewritten from the stored calls by `run.py ledger`."""

    def __init__(self, cap):
        self.cap = cap
        self.lock = threading.Lock()
        self.total = scan_calls()["total_usd"]
        self.counts = collections.Counter()

    def spent(self):
        return self.total

    def open(self):
        return self.total < self.cap

    def add(self, exp, model, usage, usd):
        with self.lock:
            self.total += usd
            self.counts["calls"] += 1

    def note(self, what):
        with self.lock:
            self.counts[what] += 1

    def save(self):
        pass


# ==============================================================================
# The Messages API
# ==============================================================================

API = os.environ.get("EVAL_API_BASE", "https://api.anthropic.com")
# The key's variable is the daemon's own; it is read here and never printed.
KEY_VAR = "ICANHAZ_ANTHROPIC_API_KEY"

_ctx = ssl.create_default_context()
# Python 3.13 verifies with `VERIFY_X509_STRICT` by default, which refuses a
# CA certificate without an Authority Key Identifier. An egress proxy's own
# CA (this VM's re-signs TLS, trusted through `SSL_CERT_FILE`) is often such
# a certificate; curl and the daemon's rustls accept it. The chain is still
# verified against the trusted roots; only the strict-profile check is off.
_ctx.verify_flags &= ~ssl.VERIFY_X509_STRICT
_opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=_ctx))


class Refused(Exception):
    """A 4xx that a retry would not change."""


def post_messages(body, ledger, timeout=600):
    """One `POST /v1/messages`, retried with jittered backoff on 429, 529
    and 5xx (at most eight attempts). Returns (message, milliseconds of the
    attempt that succeeded, attempts, last rate-limit headers)."""
    key = os.environ.get(KEY_VAR)
    if not key:
        raise RuntimeError(f"{KEY_VAR} is not set")
    data = json.dumps(body).encode()
    headers = {"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    delay = 2.0
    for attempt in range(1, 9):
        req = urllib.request.Request(API + "/v1/messages", data=data, headers=headers, method="POST")
        started = time.monotonic()
        try:
            with _opener.open(req, timeout=timeout) as resp:
                text = resp.read().decode()
                ms = int((time.monotonic() - started) * 1000)
                limits = {k.lower(): v for k, v in resp.headers.items() if k.lower().startswith("anthropic-ratelimit")}
                return json.loads(text), ms, attempt, limits
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:500]
            if e.code == 429:
                ledger.note("rate_limited")
            elif e.code == 529:
                ledger.note("overloaded")
            if e.code in (408, 409, 429) or e.code >= 500:
                wait = e.headers.get("retry-after")
                pause = min(float(wait), 120.0) if wait and wait.replace(".", "").isdigit() else delay
                time.sleep(pause + random.uniform(0, pause / 2))
                delay = min(delay * 2, 60.0)
                last = f"HTTP {e.code}: {detail}"
                continue
            raise Refused(f"HTTP {e.code}: {detail}") from e
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            last = f"{type(e).__name__}: {e}"
            if "CERTIFICATE_VERIFY_FAILED" in last:
                raise Refused(last) from e  # a retry would not change it
            time.sleep(delay + random.uniform(0, delay / 2))
            delay = min(delay * 2, 60.0)
    raise RuntimeError(f"gave up after 8 attempts: {last}")


def served_as_asked(asked, served):
    """Whether the model that answered is the model asked: the same id, or
    an alias and its dated snapshot (`claude-opus-4-5` and
    `claude-opus-4-5-20251101`), in either direction. Not a prefix: a
    request for `claude-opus-5` answered by `claude-opus-5-5` is another
    model."""
    if not served:
        return False
    if served == asked:
        return True
    short, long = sorted((asked, served), key=len)
    tail = long[len(short) :]
    return long.startswith(short) and len(tail) == 9 and tail[0] == "-" and tail[1:].isdigit()


def scrub(text):
    """An error's text without what names the account: the provider's
    request ids. (The rows keep no response header either: the
    rate-limit headers carry the organisation's limits.)"""
    return re.sub(r"req_[A-Za-z0-9]+", "req_…", text)


def text_of(message):
    return "".join(b.get("text", "") for b in message.get("content", []) if b.get("type") == "text")


def run_calls(exp, jobs, ledger, workers=16, extra=None):
    """Send every job not already stored. A job is a dict with `key`,
    `model`, `system`, `user`, `max_tokens` and whatever labels the
    experiment wants kept (`meta`). Returns the stored rows by key.

    `extra(job)` may add request fields (an effort, a cache marker); what
    it adds must already be part of the job's key.
    """
    # One file per experiment and model, so processes running different
    # models never append to the same file.
    models = sorted({j["model"] for j in jobs})
    store = Store(f"{exp}.{models[0]}", also=(exp,)) if len(models) == 1 else Store(exp)
    # Two jobs with one key are one request (two items with the same text,
    # asked alone): sent once, read by both.
    todo = list({j["key"]: j for j in jobs if store.get(j["key"]) is None}.values())
    done = [0]

    def one(job):
        if not ledger.open():
            return
        body = {
            "model": job["model"],
            "max_tokens": job["max_tokens"],
            "system": job["system"],
            "messages": [{"role": "user", "content": job["user"]}],
        }
        if extra:
            body.update(extra(job))
        try:
            message, ms, attempts, limits = post_messages(body, ledger)
        except Exception as e:  # recorded, never scored
            store.error({"key": job["key"], "meta": job.get("meta"), "model": job["model"], "error": scrub(str(e)[:800]), "ts": time.time()})
            return
        usage = message.get("usage", {})
        # The model that answered must be the model asked (an alias may
        # resolve to its dated snapshot, nothing else).
        served = message.get("model", "")
        if not served_as_asked(job["model"], served):
            # Paid for, and of no use: kept beside the errors with its
            # cost, so the ledger can count it (`scan_calls`).
            store.error({"key": job["key"], "model": job["model"], "error": f"served by {served!r}", "usd": cost(job["model"], usage), "ts": time.time()})
            return
        usd = cost(job["model"], usage)
        ledger.add(exp, job["model"], usage, usd)
        store.put(
            {
                "key": job["key"],
                "model": job["model"],
                "served": served,
                "meta": job.get("meta"),
                "stop_reason": message.get("stop_reason"),
                "text": text_of(message),
                "thinking": "".join(b.get("thinking", "") for b in message.get("content", []) if b.get("type") == "thinking") or None,
                "usage": {k: v for k, v in usage.items() if isinstance(v, int)},
                "usd": round(usd, 6),
                "ms": ms,
                "attempts": attempts,
                "ts": round(time.time(), 1),
            }
        )
        done[0] += 1
        if done[0] % 50 == 0:
            print(f"  {exp}: {done[0]}/{len(todo)} sent, total ${ledger.spent():.2f}", flush=True)

    if todo:
        print(f"{exp}: {len(todo)} calls to send ({len(jobs) - len(todo)} stored)", flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(one, todo))
        ledger.save()
    store.out.close()
    return {j["key"]: store.get(j["key"]) for j in jobs if store.get(j["key"]) is not None}


def load_jsonl(path):
    opener = gzip.open if path.endswith(".gz") else open
    rows = []
    with opener(path, "rt", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass  # a torn line: see `Store`
    return rows

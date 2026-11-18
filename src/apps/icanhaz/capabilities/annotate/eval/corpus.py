# SPDX-License-Identifier: AGPL-3.0-only
"""Turn the collector's raw responses into the corpus fixture.

    python3 -I corpus.py <raw dir> corpus/items.jsonl

Each raw response is read by ytfilter's own code (the `asks` example:
`feed::Feed::parse`, `filter::distinct_items`, `filter::ask_for`), so an
item here is byte for byte what the shipped plugin would send the
annotator for that response. One line per distinct video (the first
response it appeared in), in the order the responses arrived:

    {"id": "<video id>", "kind": "<the plan's kind of page>", "source":
     "<search:kind:query | channel:@handle | watch:<id> | page:<path>>",
     "site": "desktop" | "mobile", "page": <response number>, "pos": <place
     in that response>, "ask": {"subject", "medium", "metadata", "context"}}

Nothing else of a response is kept: no cookies, visitor ids, tokens or
thumbnails. What remains is public page text (titles, channel names,
snippets, view counts as displayed).
"""

import collections
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "../../../../../.."))
ASKS = os.environ.get("ASKS", os.path.join(REPO, "tmp/eval-target/release/examples/asks"))


def main():
    raw, out_path = sys.argv[1], sys.argv[2]
    metas = sorted(f for f in os.listdir(raw) if f.endswith(".meta.json"))
    seen = set()
    rows = []
    unread = collections.Counter()
    for name in metas:
        with open(os.path.join(raw, name), encoding="utf-8") as f:
            meta = json.load(f)
        body = os.path.join(raw, meta["n"] + ".body")
        if meta["status"] != 200 or not os.path.exists(body):
            continue
        run = subprocess.run([ASKS, meta["path"], meta["contentType"], body], capture_output=True, check=False)
        lines = [line for line in run.stdout.decode().splitlines() if line.strip()]
        if not lines:
            unread[run.stderr.decode().strip().split(": ", 1)[-1][:60] or "no items"] += 1
        for pos, line in enumerate(lines):
            ask = json.loads(line)
            video = ask["subject"].rsplit("=", 1)[-1]
            if video in seen:
                continue
            seen.add(video)
            renderer = ask.pop("renderer")
            rows.append(
                {
                    "id": video,
                    "kind": meta["visit"]["kind"],
                    "source": meta["visit"]["name"],
                    "site": "mobile" if meta["host"].startswith("m.") else "desktop",
                    "page": int(meta["n"]),
                    "pos": pos,
                    "renderer": renderer,
                    "ask": ask,
                }
            )
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
    by = lambda k: dict(collections.Counter(r[k] if k != "medium" else r["ask"]["medium"] for r in rows).most_common())
    print(json.dumps({"items": len(rows), "responses": len(metas), "kind": by("kind"), "medium": by("medium"), "site": by("site"), "surface": dict(collections.Counter(dict(r["ask"]["context"]).get("surface") for r in rows)), "unread": dict(unread)}, indent=1))


# ==============================================================================
# The fixture: sixty of the collected responses' first batches
# ==============================================================================

# How many batches each kind of page gives the fixture. A batch is the first
# twenty distinct items of one response, in feed order: what the shipped
# annotator would put in its first model call for that response.
QUOTA = [
    ("learning", "desktop", 5), ("bait", "desktop", 5), ("entertainment", "desktop", 4), ("news", "desktop", 4),
    ("money", "desktop", 3), ("craft", "desktop", 3), ("gaming", "desktop", 3), ("health", "desktop", 3),
    ("kids", "desktop", 2), ("sports", "desktop", 2), ("fringe", "desktop", 2), ("vlog", "desktop", 2),
    ("talk", "desktop", 2), ("channel", "desktop", 8), ("watch", "desktop", 6), ("browse", "desktop", 3),
    ("learning", "mobile", 1), ("bait", "mobile", 1), ("entertainment", "mobile", 1),
]


def select():
    """`corpus.py select <all.jsonl> <items.jsonl>`: the stratified
    fixture. Deterministic: within a kind, pages are taken evenly spaced in
    arrival order; batches are numbered round-robin over the kinds, so the
    first N batches are themselves a stratified sample (the harness's
    smaller sets are prefixes)."""
    src, out_path = sys.argv[2], sys.argv[3]
    with open(src, encoding="utf-8") as f:
        rows = [json.loads(line) for line in f if line.strip()]
    pages = collections.OrderedDict()
    for r in rows:
        pages.setdefault(r["page"], []).append(r)
    picked = []
    for kind, site, want in QUOTA:
        # A desktop batch is a full twenty (or a watch page's eighteen); the
        # mobile site's responses are small, and are taken whole.
        least = 5 if site == "mobile" else 18
        have = [v for v in pages.values() if v[0]["kind"] == kind and v[0]["site"] == site and len(v) >= least]
        step = max(len(have) / want, 1.0)
        chosen = [have[int(i * step)] for i in range(min(want, len(have)))]
        picked.append([page[:20] for page in chosen])
    batches = []
    while any(picked):
        for group in picked:
            if group:
                batches.append(group.pop(0))
    with open(out_path, "w", encoding="utf-8") as f:
        for n, batch in enumerate(batches):
            for pos, row in enumerate(batch):
                row = dict(row, batch=n, pos=pos)
                f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
    items = [r for b in batches for r in b]
    count = lambda fn: dict(collections.Counter(fn(r) for r in items).most_common())
    print(json.dumps({"batches": len(batches), "items": len(items), "kind": count(lambda r: r["kind"]), "medium": count(lambda r: r["ask"]["medium"]), "surface": count(lambda r: dict(r["ask"]["context"]).get("surface")), "site": count(lambda r: r["site"])}, indent=1))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "select":
        select()
    else:
        main()

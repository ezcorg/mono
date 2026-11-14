"""Check fixtures/ against raw/: nothing session-bound left, structure kept.

    python3 -I /work/wt/youtube-capture/verify.py

1. Collects the session's secrets from raw/: every Set-Cookie value, every
   visitorData (and the visitor id inside it), the client IP seen in
   googlevideo URLs, the page event ids, CSP nonces, a sample of tracking
   params. Searches each fixture, both as stored and with its inline JSON
   decoded (mobile payloads are `\\x`-escaped, which would hide a match).
2. Greps for the generic markers: `ip=`, `visitorData`, `trackingParams`
   with a real value, `VISITOR_INFO`, and long base64 runs.
3. Re-reads each fixture's feed items and compares their (type, id, title)
   sequence to the same raw response, so scrubbing provably kept the feed.

Never prints a secret: only how many were searched and which kind matched.
"""

import base64
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
import feed  # noqa: E402
import scrub  # noqa: E402
import ytlib  # noqa: E402

# In the plugin crate these tools live in `fixtures/tools/`: the fixtures are
# the parent directory. raw/ is only on the machine that made the capture
# (`YT_CAPTURE_RAW`, default `fixtures/raw/`); without it only the generic
# markers are checked.
FIX = os.path.dirname(ROOT)
RAW = os.environ.get("YT_CAPTURE_RAW", os.path.join(FIX, "raw"))
HAVE_RAW = os.path.isdir(RAW)


def collect_secrets():
    secrets = {}

    def add(kind, value):
        if value and len(value) >= 6:
            secrets.setdefault(value, kind)

    for f in sorted(os.listdir(RAW)):
        path = os.path.join(RAW, f)
        if f.endswith(".meta.json"):
            meta = json.load(open(path))
            for line in (meta["responseHeaders"].get("set-cookie") or "").split("\n"):
                name, _, rest = line.partition("=")
                add(f"cookie {name.strip()}", rest.split(";")[0])
        elif f.endswith(".body"):
            text = open(path, "rb").read().decode("utf-8", "replace")
            # Inline JSON on m. is \x-escaped; decode what we can find.
            try:
                decoded = "\n".join(json.dumps(v) for _, v in ytlib.load_text(text))
            except Exception:
                decoded = ""
            for t in (text, decoded):
                for m in re.finditer(r'(?:visitorData|VISITOR_DATA|visitor_data)\\?"\s*[:,]\s*(?:\\?"value\\?"\s*:\s*)?\\?"([A-Za-z0-9_\-%=]+)', t):
                    vd = m.group(1)
                    add("visitorData", vd)
                    try:
                        raw = base64.urlsafe_b64decode(vd.replace("%3D", "=") + "==")
                        # protobuf field 1 (tag 0x0a), length-prefixed visitor id
                        if raw[:1] == b"\x0a":
                            add("visitor id", raw[2:2 + raw[1]].decode("ascii", "replace"))
                    except Exception:
                        pass
                for m in re.finditer(r"[?&]ip=([0-9a-fA-F.:]+)", t):
                    add("client ip", m.group(1))
                for m in re.finditer(r'"(?:EVENT_ID|responseId|GetSearch_rid|rid)\\?"\s*[:,]\s*(?:\\?"value\\?"\s*:\s*)?\\?"([^"\\]+)', t):
                    add("event/response id", m.group(1))
                for m in re.finditer(r'nonce="([^"]+)"', t):
                    add("csp nonce", m.group(1))
                for m in list(re.finditer(r'"(?:clickTrackingParams|trackingParams)\\?"\s*:\s*\\?"([^"\\]+)', t))[:200]:
                    add("trackingParams", m.group(1))
    # Things that are not secrets even if they are long enough.
    for benign in ("SCRUBBED", "CONTINUATION_TOKEN", "NONCE"):
        secrets.pop(benign, None)
    return secrets


def fixture_texts():
    for name in sorted(os.listdir(FIX)):
        if name == "MANIFEST.json" or not name.endswith((".html", ".json")):
            continue
        text = open(os.path.join(FIX, name), encoding="utf-8").read()
        decoded = "\n".join(json.dumps(v, ensure_ascii=False) for _, v in ytlib.load_text(text))
        yield name, text, decoded


def main():
    if not HAVE_RAW:
        print(f"no raw/ at {RAW}: checking the generic markers only")
    secrets = collect_secrets() if HAVE_RAW else {}
    kinds = {}
    for v, k in secrets.items():
        kinds[k] = kinds.get(k, 0) + 1
    print(f"searched for {len(secrets)} session values: {dict(sorted(kinds.items()))}")
    failures = 0

    print("\n-- session values found in fixtures (kind only):")
    for name, text, decoded in fixture_texts():
        hits = {}
        for v, k in secrets.items():
            if v in text or v in decoded:
                hits[k] = hits.get(k, 0) + 1
        if hits:
            failures += 1
            print(f"  {name}: {hits}")
    print("  (none)" if not failures else "")

    print("\n-- generic markers:")
    pats = {
        "ip=": r"[?&]ip=",
        "visitorData key": r"visitorData",
        "VISITOR_INFO": r"VISITOR_INFO",
        "trackingParams with a real value": r'(?:[Tt]rackingParams?)"\s*:\s*"(?!SCRUBBED")[^"]',
        "serviceTrackingParams non-empty": r'serviceTrackingParams"\s*:\s*\[\s*\{',
        "base64 run > 200": r"[A-Za-z0-9_\-+/=%]{201,}",
        "base64 run 100-200": r"[A-Za-z0-9_\-+/=%]{100,200}",
        "googlevideo with query": r"googlevideo\.com/[^\"\s]*\?",
        "ytimg with signature": r"ytimg\.com/[^\"\s]*[?&](rs|sqp)=",
        "INNERTUBE_CONTEXT": r"INNERTUBE_CONTEXT|INNERTUBE_API_KEY|\"key\"\s*:\s*\"AIza",
        "cookie header": r"[Ss]et-[Cc]ookie|VISITOR_PRIVACY|__Secure-",
        "geo (gl/countryCode)": r'"(gl|countryCode|regionCode|contentRegion)"\s*:',
    }
    for label, pat in pats.items():
        found = []
        for name, text, decoded in fixture_texts():
            n = len(re.findall(pat, decoded)) + (len(re.findall(pat, text)) if label in ("ip=", "cookie header") else 0)
            if n:
                found.append(f"{name}:{n}")
        print(f"  {label:36s} {'none' if not found else ', '.join(found)}")
        if found and label in ("ip=", "visitorData key", "VISITOR_INFO", "trackingParams with a real value",
                               "serviceTrackingParams non-empty", "googlevideo with query", "INNERTUBE_CONTEXT",
                               "cookie header", "ytimg with signature"):
            failures += 1

    print("\n-- feed preserved (type, id, title sequence vs raw):")
    for n, name, _ in scrub.FIXTURES if HAVE_RAW else []:
        raw_text = open(os.path.join(RAW, f"{n}.body"), "rb").read().decode("utf-8")
        fix_text = open(os.path.join(FIX, name), encoding="utf-8").read()

        def seq(t):
            out = []
            for pname, tree in ytlib.load_text(t):
                if pname != "ytInitialPlayerResponse":
                    out += [(i["type"], i.get("video_id") or i.get("content_id"), i.get("title"),
                             i.get("channel"), i.get("duration"), i.get("views"), i.get("published"),
                             tuple(i.get("badges") or ())) for i in feed.items_of(tree)]
            return out
        a, b = seq(raw_text), seq(fix_text)
        ok = a == b
        failures += not ok
        print(f"  {name:48s} {'ok' if ok else 'MISMATCH'} ({len(b)} items)")

    print(f"\n{'PASS' if not failures else f'FAIL ({failures})'}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

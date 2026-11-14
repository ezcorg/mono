"""Shared helpers: find YouTube's inline JSON in HTML, decode it, walk it.

Used by scrub.py (to rewrite fixtures) and analyse.py (to describe them).
Standard library only; run with `python3 -I`.
"""

import json
import re

# ==============================================================================
# Inline JSON in HTML
# ==============================================================================

# YouTube emits each payload as its own `<script nonce=...>` whose text starts
# with `var <name> = `. Desktop writes a JSON object literal; mobile (m.)
# writes ytInitialData as a single-quoted JS string with every `{`, `}`, `"`,
# `[`, `]` and non-ASCII byte written as `\xHH`, decoded later by
# `window['ytInitialData'] = JSON.parse(window['ytInitialData'])` in the
# serverContract script.
ASSIGN_RE = re.compile(r"var (ytInitialData|ytInitialPlayerResponse) = ")


def scripts(html):
    """Yield (open_tag_start, body_start, body_end) for each inline script."""
    for m in re.finditer(r"<script\b[^>]*>", html):
        end = html.find("</script>", m.end())
        if end < 0:
            return
        yield m.start(), m.end(), end


def decode_js_string(lit):
    """Decode the body of a single-quoted JS string literal (no quotes)."""
    out = []
    i = 0
    simple = {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}
    while i < len(lit):
        c = lit[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        n = lit[i + 1]
        if n == "x":
            out.append(chr(int(lit[i + 2 : i + 4], 16)))
            i += 4
        elif n == "u":
            out.append(chr(int(lit[i + 2 : i + 6], 16)))
            i += 6
        else:
            out.append(simple.get(n, n))
            i += 2
    # Non-ASCII characters are written literally, so `\xHH` is a code point.
    return "".join(out)


def encode_js_string(s):
    """Encode JSON text the way m.youtube.com does: `\\xHH` for `"{}[]='`,
    `\\/` for `/`, `\\\\` for backslash; everything else, including
    non-ASCII, literal."""
    out = []
    for ch in s:
        if ch in "\"{}[]='<>&":
            out.append("\\x%02x" % ord(ch))
        elif ch == "/":
            out.append("\\/")
        elif ch == "\\":
            out.append("\\\\")
        else:
            out.append(ch)
    return "".join(out)


def json_text(value):
    """JSON text as YouTube's serializer writes it, before any JS-string
    wrapping: compact, non-ASCII literal, `&<>` as `\\u00XX`."""
    s = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return s.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")


def encode_payload(value, form):
    """Text to put back at a payload's span, in the original form."""
    if form == "null" or value is None:
        return "null"
    if form == "string":
        return "'" + encode_js_string(json_text(value)) + "'"
    return json_text(value)


def find_payloads(html):
    """Return a list of dicts describing each ytInitial* assignment:
    name, form ('object' | 'string' | 'null'), value (parsed JSON or None),
    span (start, end) of the value text within html, script span."""
    found = []
    dec = json.JSONDecoder()
    for tag_start, b0, b1 in scripts(html):
        body = html[b0:b1]
        m = ASSIGN_RE.match(body)
        if not m:
            continue
        v0 = b0 + m.end()
        if html.startswith("null", v0):
            found.append(dict(name=m.group(1), form="null", value=None, span=(v0, v0 + 4), script=(tag_start, b1)))
        elif html[v0] == "'":
            v1 = html.index("'", v0 + 1)
            # Single quotes inside are always \x27-escaped, so the first
            # unescaped quote ends the literal.
            text = decode_js_string(html[v0 + 1 : v1])
            found.append(dict(name=m.group(1), form="string", value=json.loads(text), span=(v0, v1 + 1), script=(tag_start, b1)))
        else:
            value, v1 = dec.raw_decode(html, v0)
            found.append(dict(name=m.group(1), form="object", value=value, span=(v0, v1), script=(tag_start, b1)))
    return found


# ==============================================================================
# Tree walking
# ==============================================================================


def walk(node, path=()):
    """Yield (path, key, value) for every dict entry in the tree."""
    if isinstance(node, dict):
        for k, v in node.items():
            yield path, k, v
            yield from walk(v, path + (k,))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from walk(v, path + (i,))


def is_renderer_key(k):
    return k.endswith("Renderer") or k.endswith("ViewModel") or k.endswith("Model") and k[0].islower()


def text_of(t):
    """Text of a `{simpleText}` / `{runs:[...]}` / `{content}` text object."""
    if t is None:
        return None
    if isinstance(t, str):
        return t
    if "simpleText" in t:
        return t["simpleText"]
    if "runs" in t:
        return "".join(r.get("text", "") for r in t["runs"])
    if "content" in t:
        return t["content"]
    return None


def load(path):
    """[(payload name, value)] for an HTML document or a JSON body."""
    return load_text(open(path, "rb").read().decode("utf-8"))


def load_text(text):
    """[(payload name, value)] for HTML or JSON text."""
    if text.lstrip().startswith("{"):
        return [("json", json.loads(text))]
    return [(p["name"], p["value"]) for p in find_payloads(text) if p["value"] is not None]

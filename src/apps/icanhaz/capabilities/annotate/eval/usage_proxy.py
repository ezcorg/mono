# SPDX-License-Identifier: AGPL-3.0-only
"""A recording relay for the Messages API: what the provider says a call
used, written down beside the call, independently of the daemon.

    python3 -I usage_proxy.py <port> <log.jsonl>

Point a daemon's Anthropic backend at `http://127.0.0.1:<port>` (its
`base_url`); every `POST /v1/messages` is forwarded to the real API
(through the environment's egress proxy, if any) and streamed back
unchanged. For each call one line is appended to the log:

    {"t", "model", "status", "ms", "system_cached": <whether the request
     marked its system prompt for the cache>, "usage": {"input_tokens",
     "cache_creation_input_tokens", "cache_read_input_tokens",
     "output_tokens"}}

taken from the stream's own `message_start` and `message_delta` events
(or the body, for a call that does not stream). Checking icanhaz's
accounting is then a subtraction: what `state.tokens` moved by against the
sum of these lines (annotate.md, "What a budget counts").

It relays headers as they came, the key included, to the API's host only;
it logs no header and no content.
"""

import http.server
import json
import os
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request

UPSTREAM = os.environ.get("USAGE_PROXY_UPSTREAM", "https://api.anthropic.com")
_ctx = ssl.create_default_context()
_ctx.verify_flags &= ~ssl.VERIFY_X509_STRICT  # see lib.py: an egress proxy's CA
_opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=_ctx))
_lock = threading.Lock()


class Relay(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    log_path = None

    def log_message(self, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = self.rfile.read(length)
        started = time.monotonic()
        row = {"t": round(time.time(), 2), "path": self.path}
        try:
            asked = json.loads(body)
            row["model"] = asked.get("model")
            system = asked.get("system")
            row["system_cached"] = isinstance(system, list) and any("cache_control" in b for b in system if isinstance(b, dict))
            row["max_tokens"] = asked.get("max_tokens")
        except ValueError:
            pass
        headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "content-length", "connection", "accept-encoding")}
        req = urllib.request.Request(UPSTREAM + self.path, data=body, headers=headers, method="POST")
        usage = {}
        try:
            resp = _opener.open(req, timeout=600)
            status = resp.status
        except urllib.error.HTTPError as e:
            resp, status = e, e.code
        row["status"] = status
        self.send_response(status)
        for k, v in resp.headers.items():
            if k.lower() in ("content-type", "retry-after", "request-id") or k.lower().startswith("anthropic-"):
                self.send_header(k, v)
        self.send_header("transfer-encoding", "chunked")
        self.send_header("connection", "close")
        self.end_headers()
        pending = b""
        whole = b""
        try:
            while True:
                chunk = resp.read1(65536)
                if not chunk:
                    break
                self.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                self.wfile.flush()
                whole += chunk if len(whole) < 1_000_000 else b""
                pending += chunk
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    if line.startswith(b"data:"):
                        try:
                            event = json.loads(line[5:])
                        except ValueError:
                            continue
                        u = (event.get("message") or {}).get("usage") or event.get("usage")
                        if isinstance(u, dict):
                            for k, v in u.items():
                                if isinstance(v, int):
                                    usage[k] = v
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            row["client_left"] = True
        if not usage:
            try:
                usage = {k: v for k, v in json.loads(whole).get("usage", {}).items() if isinstance(v, int)}
            except ValueError:
                pass
        row["usage"] = usage
        row["ms"] = int((time.monotonic() - started) * 1000)
        with _lock:
            with open(self.log_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(row) + "\n")
        self.close_connection = True


def main():
    port, Relay.log_path = int(sys.argv[1]), sys.argv[2]
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Relay)
    server.daemon_threads = True
    print(f"relaying 127.0.0.1:{port} to {UPSTREAM}; usage in {Relay.log_path}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()

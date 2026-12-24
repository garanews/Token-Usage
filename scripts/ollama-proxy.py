"""Local Ollama usage proxy. Python 3.10+, standard library only.

Example:
  python scripts/ollama-proxy.py --upstream workstation=http://192.168.1.20:11434
  python scripts/ollama-proxy.py --upstream workstation=http://192.168.1.20:11434 \
      --upstream colab=https://your-tunnel.example --default workstation
"""

import argparse
import http.client
import json
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit
from uuid import uuid4


LOG_LOCK = Lock()
HOP_HEADERS = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
}
LOG_ENDPOINTS = {
    "/api/chat", "/api/generate", "/v1/chat/completions", "/v1/completions",
}


def nonnegative_int(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def usage_from_event(event):
    if not isinstance(event, dict):
        return None
    usage = event.get("usage")
    if isinstance(usage, dict):
        details = usage.get("prompt_tokens_details")
        cached = details.get("cached_tokens") if isinstance(details, dict) else None
        return (nonnegative_int(usage.get("prompt_tokens")),
                nonnegative_int(usage.get("completion_tokens")), None, None,
                nonnegative_int(cached))
    if event.get("done") is True:
        return (nonnegative_int(event.get("prompt_eval_count")),
                nonnegative_int(event.get("eval_count")),
                nonnegative_int(event.get("prompt_eval_duration")),
                nonnegative_int(event.get("eval_duration")), None)
    return None


def prompt_text(endpoint, request):
    """Return the latest user text, excluding system, tool, and image content."""
    if endpoint in {"/api/generate", "/v1/completions"}:
        value = request.get("prompt")
        if isinstance(value, str):
            return value
        if isinstance(value, list) and all(isinstance(item, str) for item in value):
            return "\n".join(value)
        return ""
    messages = request.get("messages")
    if not isinstance(messages, list):
        return ""
    for message in reversed(messages):
        if not isinstance(message, dict) or message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                    parts.append(part["text"])
            return "\n".join(parts)
        return ""
    return ""


class UsageReader:
    def __init__(self):
        self.pending = b""
        self.usage = None
        self.model = None

    def feed(self, chunk):
        self.pending += chunk
        while b"\n" in self.pending:
            line, self.pending = self.pending.split(b"\n", 1)
            self.parse_line(line)

    def parse_line(self, line):
        line = line.strip()
        if line.startswith(b"data:"):
            line = line[5:].strip()
        if not line or line == b"[DONE]":
            return
        try:
            event = json.loads(line)
        except (ValueError, UnicodeDecodeError):
            return
        if isinstance(event, dict):
            self.model = event.get("model") or self.model
            self.usage = usage_from_event(event) or self.usage

    def finish(self):
        if self.pending:
            self.parse_line(self.pending)


def append_record(root, record):
    day = record["timestamp"][:10]
    directory = root / "sessions"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{day}.jsonl"
    payload = (json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    with LOG_LOCK:
        try:
            with path.open("ab") as output:
                output.write(payload)
        except OSError:
            # A scanner may briefly hold the daily file on Windows. Keep this
            # call in its own JSONL file; the adapter scans both forms.
            fallback = directory / f"{day}-{record['id']}.jsonl"
            with fallback.open("xb") as output:
                output.write(payload)


def make_handler(upstreams, default, log_root, log_prompts=False):
    class ProxyHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def do_GET(self):
            self.forward()

        def do_POST(self):
            self.forward()

        def do_DELETE(self):
            self.forward()

        def forward(self):
            alias = self.headers.get("X-Ollama-Upstream", default)
            if alias not in upstreams:
                self.send_error(400, "Unknown Ollama upstream")
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 0 or length > 64 * 1024 * 1024:
                    raise ValueError("request body too large")
                body = self.rfile.read(length)
            except ValueError:
                self.send_error(400, "Invalid Content-Length")
                return

            parsed = upstreams[alias]
            path = (parsed.path.rstrip("/") + self.path) or "/"
            headers = {
                key: value for key, value in self.headers.items()
                if key.lower() not in HOP_HEADERS | {
                    "host", "content-length", "accept-encoding", "x-ollama-upstream",
                    "x-ollama-client", "x-ollama-project",
                }
            }
            headers["Accept-Encoding"] = "identity"
            request_data = None
            endpoint = urlsplit(self.path).path
            if self.command == "POST" and endpoint in LOG_ENDPOINTS:
                try:
                    request_data = json.loads(body)
                    if not isinstance(request_data, dict):
                        request_data = None
                    elif endpoint.startswith("/v1/") and request_data.get("stream") is True:
                        options = request_data.get("stream_options")
                        if not isinstance(options, dict):
                            options = {}
                        request_data["stream_options"] = {**options, "include_usage": True}
                        body = json.dumps(request_data, separators=(",", ":")).encode("utf-8")
                except (ValueError, UnicodeDecodeError):
                    pass
            headers["Content-Length"] = str(len(body))

            connection_class = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
            connection = connection_class(parsed.hostname, parsed.port, timeout=3600)
            try:
                connection.request(self.command, path, body=body, headers=headers)
                response = connection.getresponse()
                self.send_response(response.status, response.reason)
                for key, value in response.getheaders():
                    if key.lower() not in HOP_HEADERS | {"content-length"}:
                        self.send_header(key, value)
                self.send_header("Connection", "close")
                self.end_headers()

                reader = UsageReader()
                completed = False
                while True:
                    chunk = response.read1(4096)
                    if not chunk:
                        completed = True
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    if response.status < 400 and request_data is not None:
                        reader.feed(chunk)
                reader.finish()
                if completed and response.status < 400 and request_data is not None and reader.usage:
                    prompt, output, prompt_duration, eval_duration, cached = reader.usage
                    if prompt is not None or output is not None:
                        record = {
                            "schema": 1,
                            "id": str(uuid4()),
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                            "host": alias,
                            "model": reader.model or request_data.get("model") or "unknown",
                            "endpoint": endpoint,
                            "client": self.headers.get("X-Ollama-Client", "Ollama client"),
                            "project": self.headers.get("X-Ollama-Project", ""),
                            "prompt_eval_count": prompt,
                            "eval_count": output,
                            "prompt_eval_duration": prompt_duration,
                            "eval_duration": eval_duration,
                        }
                        if cached is not None:
                            record["cached_input_count"] = cached
                        if log_prompts:
                            captured = prompt_text(endpoint, request_data)
                            if captured:
                                record["prompt"] = captured
                        try:
                            append_record(log_root, record)
                        except OSError as error:
                            self.log_error("Ollama usage log failed: %s", error)
            except (OSError, http.client.HTTPException) as error:
                if not self.wfile.closed:
                    try:
                        self.send_error(502, f"Ollama upstream error: {error}")
                    except OSError:
                        pass
            finally:
                connection.close()

    return ProxyHandler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--listen", default="127.0.0.1:11435")
    parser.add_argument("--upstream", action="append", required=True, metavar="NAME=URL")
    parser.add_argument("--default", help="Default upstream name (first configured if omitted)")
    parser.add_argument("--log-root", type=Path, default=Path.home() / ".ollama-usage")
    parser.add_argument("--log-prompts", action="store_true", help="Save user prompt text in local usage logs")
    args = parser.parse_args()
    upstreams = {}
    for entry in args.upstream:
        name, sep, url = entry.partition("=")
        parsed = urlsplit(url)
        if not sep or not name or parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.query or parsed.fragment:
            parser.error(f"Invalid upstream: {entry}")
        upstreams[name] = parsed
    default = args.default or next(iter(upstreams))
    if default not in upstreams:
        parser.error(f"Unknown default upstream: {default}")
    host, sep, port = args.listen.rpartition(":")
    if not sep or not host:
        parser.error("--listen must be HOST:PORT")
    server = ThreadingHTTPServer((host, int(port)), make_handler(upstreams, default, args.log_root, args.log_prompts))
    print(f"Ollama usage proxy listening at http://{args.listen}; upstreams: {', '.join(upstreams)}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

"""Integration checks for the standard-library Ollama proxy."""

import importlib.util
import json
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).resolve().parents[1] / "scripts" / "ollama-proxy.py"
SPEC = importlib.util.spec_from_file_location("ollama_proxy", MODULE_PATH)
proxy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(proxy)


class Upstream(BaseHTTPRequestHandler):
    received = []
    openai_usage = {"prompt_tokens": 8, "completion_tokens": 3}

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.received.append((self.path, request))
        self.send_response(200)
        if self.path.startswith("/v1/"):
            self.send_header("Content-Type", "text/event-stream")
            payload = (
                b'data: {"model":"gemma:3b","choices":[{"delta":{"content":"hi"}}]}\n\n'
                b'data: ' + json.dumps({
                    "model": "gemma:3b", "choices": [], "usage": self.openai_usage,
                }).encode() + b'\n\n'
                b'data: [DONE]\n\n'
            )
        elif request.get("stream") is False:
            self.send_header("Content-Type", "application/json")
            payload = b'{"model":"qwen:7b","response":"hi","done":true,"prompt_eval_count":12,"eval_count":4}'
        else:
            self.send_header("Content-Type", "application/x-ndjson")
            payload = (
                b'{"model":"qwen:7b","response":"hi","done":false}\n'
                b'{"model":"qwen:7b","done":true,"prompt_eval_count":12,"eval_count":4,"eval_duration":1000000000}\n'
            )
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args):
        pass


class ProxyIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        url = f"http://127.0.0.1:{self.upstream.server_port}"
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            proxy.make_handler({"workstation": proxy.urlsplit(url)}, "workstation", Path(self.temp.name), True),
        )
        self.threads = [
            threading.Thread(target=server.serve_forever, daemon=True)
            for server in (self.upstream, self.server)
        ]
        for thread in self.threads:
            thread.start()
        Upstream.received.clear()

    def tearDown(self):
        for server in (self.server, self.upstream):
            server.shutdown()
            server.server_close()
        self.temp.cleanup()

    def request(self, path, body, port=None):
        connection = HTTPConnection("127.0.0.1", port or self.server.server_port, timeout=5)
        connection.request("POST", path, json.dumps(body), {
            "Content-Type": "application/json",
            "X-Ollama-Client": "analysis.py",
            "X-Ollama-Project": "sample",
        })
        response = connection.getresponse()
        data = response.read()
        connection.close()
        self.assertEqual(response.status, 200)
        return data

    def records(self):
        files = list((Path(self.temp.name) / "sessions").glob("*.jsonl"))
        self.assertEqual(len(files), 1)
        return [json.loads(line) for line in files[0].read_text().splitlines()]

    def test_native_stream_is_forwarded_and_logged(self):
        data = self.request("/api/generate", {"model": "qwen:7b", "prompt": "secret", "stream": True})
        self.assertIn(b'"response":"hi"', data)
        record = self.records()[0]
        self.assertEqual((record["prompt_eval_count"], record["eval_count"]), (12, 4))
        self.assertEqual(record["host"], "workstation")
        self.assertEqual(record["client"], "analysis.py")
        self.assertEqual(record["prompt"], "secret")

    def test_openai_stream_requests_usage_and_logs_final_chunk(self):
        data = self.request("/v1/chat/completions", {
            "model": "gemma:3b", "stream": True,
            "messages": [
                {"role": "system", "content": "private instructions"},
                {"role": "user", "content": "old prompt"},
                {"role": "assistant", "content": "old answer"},
                {"role": "user", "content": [
                    {"type": "text", "text": "latest prompt"},
                    {"type": "image_url", "image_url": {"url": "private image"}},
                ]},
            ],
        })
        self.assertIn(b"data: [DONE]", data)
        self.assertTrue(Upstream.received[0][1]["stream_options"]["include_usage"])
        record = self.records()[0]
        self.assertEqual((record["prompt_eval_count"], record["eval_count"]), (8, 3))
        self.assertEqual(record["model"], "gemma:3b")
        self.assertEqual(record["prompt"], "latest prompt")
        self.assertNotIn("private instructions", json.dumps(record))
        self.assertNotIn("private image", json.dumps(record))

    def test_openai_cached_tokens_are_logged_when_reported(self):
        base = {"prompt_tokens": 100, "completion_tokens": 3}
        cases = [
            ({**base, "prompt_tokens_details": {"cached_tokens": 90}}, 90),
            ({**base, "prompt_tokens_details": {"cached_tokens": 0}}, 0),
            ({**base, "prompt_tokens_details": {"cached_tokens": -1}}, None),
            ({**base, "prompt_tokens_details": None}, None),
            (base, None),
        ]
        for usage, _expected in cases:
            with patch.object(Upstream, "openai_usage", usage):
                self.request("/v1/chat/completions", {"model": "mistral-5-nano", "stream": True, "messages": []})
        records = self.records()
        self.assertEqual([row.get("cached_input_count") for row in records],
                         [expected for _usage, expected in cases])
        self.assertNotIn("cached_input_count", records[-1])
        self.assertEqual({row["prompt_eval_count"] for row in records}, {100})

    def test_native_nonstream_response_is_logged(self):
        data = self.request("/api/generate", {"model": "qwen:7b", "prompt": "secret", "stream": False})
        self.assertEqual(json.loads(data)["response"], "hi")
        record = self.records()[0]
        self.assertEqual((record["prompt_eval_count"], record["eval_count"]), (12, 4))

    def test_chat_and_completion_prompt_text(self):
        self.request("/api/chat", {"model": "qwen:7b", "stream": False,
                                   "messages": [{"role": "user", "content": "native chat"}]})
        self.request("/v1/completions", {"model": "gemma:3b", "stream": True,
                                         "prompt": "openai completion"})
        self.assertEqual([row["prompt"] for row in self.records()],
                         ["native chat", "openai completion"])

    def test_prompt_logging_is_opt_in(self):
        with tempfile.TemporaryDirectory() as disabled_log:
            url = f"http://127.0.0.1:{self.upstream.server_port}"
            server = ThreadingHTTPServer(
                ("127.0.0.1", 0),
                proxy.make_handler({"workstation": proxy.urlsplit(url)},
                                   "workstation", Path(disabled_log)),
            )
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.request("/api/generate", {"model": "qwen:7b", "prompt": "secret",
                                               "stream": False}, server.server_port)
                files = list((Path(disabled_log) / "sessions").glob("*.jsonl"))
                self.assertEqual(len(files), 1)
                self.assertNotIn("prompt", json.loads(files[0].read_text()))
            finally:
                server.shutdown()
                server.server_close()

    def test_usage_log_falls_back_when_daily_file_is_locked(self):
        record = {
            "id": "locked-file-test", "timestamp": "2026-12-03T11:00:00Z",
            "model": "gemma:3b", "prompt_eval_count": 8, "eval_count": 3,
        }
        original_open = Path.open

        def sometimes_locked(path, mode="r", *args, **kwargs):
            if path.name == "2026-12-03.jsonl" and mode == "ab":
                raise PermissionError("daily file in use")
            return original_open(path, mode, *args, **kwargs)

        with patch.object(Path, "open", sometimes_locked):
            proxy.append_record(Path(self.temp.name), record)
        fallback = Path(self.temp.name) / "sessions" / "2026-12-03-locked-file-test.jsonl"
        self.assertEqual(json.loads(fallback.read_text())["model"], "gemma:3b")


if __name__ == "__main__":
    unittest.main()

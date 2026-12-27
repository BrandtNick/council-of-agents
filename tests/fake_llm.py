"""A fake OpenAI-compatible endpoint. Run it with: python -m tests.fake_llm [port]"""

import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def default_reply(system: str, user: str) -> str:
    name = re.match(r"You are (.+?), ", system)[1]
    if ", the chair of" in system:
        keys = re.findall(r"^## (\w+)\n\(", user, re.MULTILINE)
        return "\n\n".join(f"## {k}\n{'70% because it is a test' if k == 'confidence' else f'Text for {k}'}" for k in keys)
    if options := re.search(r"You can vote for: (.+)\.", user):
        first = options[1].split(", ")[0]
        return f"{name} answers {first}.\nVOTE: {first}"
    votes = re.findall(r"^VOTE: (.+) = agree or disagree$", user, re.MULTILINE)
    return "\n".join([f"{name} speaks."] + [f"VOTE: {n} = agree" for n in votes])


class FakeLLM(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, reply=default_reply, host="127.0.0.1", port=0, delay=0.0):
        super().__init__((host, port), Handler)
        self.reply, self.delay, self.requests = reply, delay, []


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(body)
        reply = self.server.reply(body["messages"][0]["content"], body["messages"][1]["content"])
        self.send_response(500 if reply is None else 200)
        self.end_headers()
        if reply is None:
            self.wfile.write(b"model exploded")
            return
        try:
            for i in range(0, len(reply), 5):
                self.send({"choices": [{"delta": {"content": reply[i : i + 5]}, "finish_reason": None}]})
                time.sleep(self.server.delay)
            self.send({"choices": [{"delta": {}, "finish_reason": "stop"}]})
            self.wfile.write(b"data: [DONE]\n\n")
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send(self, chunk):
        self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.flush()

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8099
    print(f"Fake endpoint on port {port}")
    FakeLLM(host="0.0.0.0", port=port, delay=0.01).serve_forever()

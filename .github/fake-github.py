import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

statuses = {}


class Handler(BaseHTTPRequestHandler):
    def answer(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.answer(200, statuses.get(self.path.split("?")[0].split("/")[-2], []))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        sha = self.path.split("/")[-1]
        statuses.setdefault(sha, []).insert(0, body)
        with open(sys.argv[1], "a") as log:
            log.write(f"{sha} {body['state']} {body.get('description')}\n")
        self.answer(201, body)

    def log_message(self, *args):
        pass


ThreadingHTTPServer(("0.0.0.0", 9999), Handler).serve_forever()

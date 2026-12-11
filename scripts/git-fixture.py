"""Serve the test-only bare repository over Git smart HTTP on the kind gateway."""

import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit


class GitFixture(BaseHTTPRequestHandler):
    def serve_git(self):
        request = urlsplit(self.path)
        environment = {
            **os.environ,
            "GIT_PROJECT_ROOT": sys.argv[2],
            "PATH_INFO": request.path,
            "QUERY_STRING": request.query,
            "REQUEST_METHOD": self.command,
            "CONTENT_TYPE": self.headers.get("Content-Type", ""),
            "CONTENT_LENGTH": self.headers.get("Content-Length", "0"),
            "HTTP_GIT_PROTOCOL": self.headers.get("Git-Protocol", ""),
        }
        length = int(environment["CONTENT_LENGTH"])
        if length > 65536 or request.path not in ("/release.git/info/refs", "/release.git/git-upload-pack"):
            self.send_error(404)
            return
        result = subprocess.run(["git", "http-backend"], env=environment, check=True,
                                input=self.rfile.read(length), capture_output=True, timeout=15)
        headers, body = result.stdout.split(b"\r\n\r\n", 1)
        fields = dict(line.split(": ", 1) for line in headers.decode().split("\r\n"))
        self.send_response(int(fields.pop("Status", "200 OK").split()[0]))
        for name, value in fields.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = serve_git
    do_POST = serve_git


ThreadingHTTPServer((sys.argv[1], 18765), GitFixture).serve_forever()

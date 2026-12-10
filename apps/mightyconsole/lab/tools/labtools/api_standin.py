"""The lab's `api` stand-in (TSK-264, DOC-30 section 3.15): the Swagger UI pages captured in
api_pages/, served as each framework serves them, and a Payments API spec that changes between
two versions on request (POST /_lab/version with 1 or 2), to drive the API client's discovery and
sync. Under /echo and /v1/echo it answers sends (TSK-266, DOC-30 section 3.8): .../echo/... returns
the request as JSON, .../echo/redirect a 302 to .../echo/moved, .../echo/slow?ms=N waits,
.../echo/gzip a gzip body and .../echo/big 33 MiB, past the client's 32 MiB limit. Two ports, as two frameworks share a path (/docs, /swagger-ui.html, /swagger/index.js):

  8090  FastAPI (/docs), Swashbuckle with one document (/swagger), springdoc (/swagger-ui.html)
  8091  NestJS (/docs, its spec inline), Swashbuckle with two (/swagger), springdoc groups

Both are on routes-internal as api.routes.internal, behind the lab's SSH jump hosts."""

import base64
import gzip
import hashlib
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .common import log

PAGES = os.path.join(os.path.dirname(__file__), "api_pages")
VERSION = {"current": 1}


def page(name):
    with open(os.path.join(PAGES, name), "rb") as f:
        return f.read()


def spec(title="Payments API"):
    """The Payments API at the current version. Version 2 retypes User.id, drops User.email, adds
    User.phone, adds GET /users and removes GET /payments."""
    v2 = VERSION["current"] == 2
    user = {"type": "object", "required": ["id", "name"], "properties": {"id": {"type": "integer" if v2 else "string"}, "name": {"type": "string"}}}
    user["properties"]["phone" if v2 else "email"] = {"type": "string"}
    ok = lambda schema: {"200": {"description": "OK", "content": {"application/json": {"schema": schema}}}}  # noqa: E731
    user_ref = {"$ref": "#/components/schemas/User"}
    paths = {
        "/users/{id}": {
            "parameters": [{"name": "id", "in": "path", "required": True, "schema": {"type": "string"}}],
            "get": {"operationId": "getUser", "tags": ["users"], "responses": ok(user_ref)},
        },
        "/users": {"post": {"operationId": "createUser", "tags": ["users"], "requestBody": {"content": {"application/json": {"schema": user_ref}}}, "responses": ok(user_ref)}},
    }
    if v2:
        paths["/users"]["get"] = {"operationId": "listUsers", "tags": ["users"], "responses": ok({"type": "array", "items": user_ref})}
    else:
        paths["/payments"] = {"get": {"operationId": "listPayments", "tags": ["payments"], "responses": ok({"type": "array", "items": {"type": "object"}})}}
    return json.dumps(
        {
            "openapi": "3.0.3",
            "info": {"title": title, "version": f"{VERSION['current']}.0.0"},
            "servers": [{"url": "/v1"}],
            "paths": paths,
            "components": {"schemas": {"User": user}},
        }
    ).encode()


HTML, JS, JSON = "text/html; charset=utf-8", "application/javascript", "application/json"

# path -> (type, body) or ("->", location); a callable body is computed per request.
FIRST = {
    "/docs": (HTML, page("fastapi-docs.html")),
    "/openapi.json": (JSON, spec),
    "/swagger": ("->", "/swagger/index.html"),
    "/swagger/index.html": (HTML, page("swashbuckle-index.html")),
    "/swagger/index.js": (JS, page("swashbuckle-index.js")),
    "/swagger/v1/swagger.json": (JSON, spec),
    "/swagger-ui.html": ("->", "/swagger-ui/index.html"),
    "/swagger-ui/index.html": (HTML, page("dist-index.html")),
    "/swagger-ui/swagger-initializer.js": (JS, page("springdoc-swagger-initializer.js")),
    "/v3/api-docs/swagger-config": (JSON, page("springdoc-swagger-config.json")),
    "/v3/api-docs": (JSON, spec),
}
SECOND = {
    "/docs": (HTML, page("nest-docs.html")),
    "/docs/swagger-ui-init.js": (JS, page("nest-swagger-ui-init.js")),
    "/swagger": ("->", "/swagger/index.html"),
    "/swagger/index.html": (HTML, page("swashbuckle-index.html")),
    "/swagger/index.js": (JS, page("swashbuckle-index-two.js")),
    "/swagger/v1/swagger.json": (JSON, spec),
    "/swagger/v2/swagger.json": (JSON, lambda: spec("Payments API v2")),
    "/swagger-ui.html": ("->", "/swagger-ui/index.html"),
    "/swagger-ui/index.html": (HTML, page("dist-index.html")),
    "/swagger-ui/swagger-initializer.js": (JS, page("springdoc-swagger-initializer.js")),
    "/v3/api-docs/swagger-config": (JSON, page("springdoc-swagger-config-groups.json")),
    "/v3/api-docs/payments-admin": (JSON, lambda: spec("Payments admin")),
    "/v3/api-docs/payments-public": (JSON, lambda: spec("Payments public")),
}


def echo(req, body):
    """What /echo answers: (status, type, body, extra headers)."""
    path, _, query = req.path.partition("?")
    path = path.removeprefix("/v1")
    if path == "/echo/redirect":
        return 302, "text/plain", b"", [("Location", "moved")]
    if path == "/echo/slow":
        ms = dict(p.partition("=")[::2] for p in query.split("&") if p).get("ms", "1000")
        time.sleep(min(int(ms) if ms.isdigit() else 1000, 60000) / 1000)
    if path == "/echo/gzip":
        return 200, JSON, gzip.compress(b'{"zipped":true}'), [("Content-Encoding", "gzip")]
    if path == "/echo/big":
        return 200, "application/octet-stream", b"x" * (33 << 20), []
    seen = {
        "method": req.command,
        "target": req.path,
        "headers": [[k, v] for k, v in req.headers.items()],
        "body": base64.b64encode(body).decode(),
    }
    return 200, JSON, json.dumps(seen).encode(), []


def handler(routes):
    class Handler(BaseHTTPRequestHandler):
        def answer(self, status, kind, body, extra=()):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            for name, value in extra:
                self.send_header(name, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_echo(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.answer(*echo(self, body))

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path.startswith(("/echo/", "/v1/echo/")):
                return self.do_echo()
            if path == "/_lab/version":
                return self.answer(200, JSON, json.dumps(VERSION).encode())
            found = routes.get(path)
            if found is None:
                return self.answer(404, "text/plain", b"not found")
            kind, body = found
            if kind == "->":
                return self.answer(301, "text/plain", b"", [("Location", body)])
            body = body() if callable(body) else body
            # The ETag of what is served, so that a sync can ask again with If-None-Match.
            etag = f'"{hashlib.sha256(body).hexdigest()[:16]}"'
            if self.headers.get("If-None-Match") == etag:
                return self.answer(304, kind, b"", [("ETag", etag)])
            self.answer(200, kind, body, [("ETag", etag)])

        do_HEAD = do_GET

        def do_POST(self):
            if self.path.startswith(("/echo/", "/v1/echo/")):
                return self.do_echo()
            if self.path != "/_lab/version":
                return self.answer(404, "text/plain", b"not found")
            asked = self.rfile.read(int(self.headers.get("Content-Length") or 0)).strip()
            if asked not in (b"1", b"2"):
                return self.answer(400, "text/plain", b"1 or 2")
            VERSION["current"] = int(asked)
            log(f"api-standin: the spec is at version {asked.decode()}")
            self.answer(200, JSON, json.dumps(VERSION).encode())

        do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_echo

        def log_message(self, *args):
            pass

    return Handler


def main():
    second = ThreadingHTTPServer(("0.0.0.0", 8091), handler(SECOND))
    threading.Thread(target=second.serve_forever, daemon=True).start()
    log("api-standin: 8090 (FastAPI, Swashbuckle, springdoc) and 8091 (NestJS, Swashbuckle two, springdoc groups)")
    ThreadingHTTPServer(("0.0.0.0", 8090), handler(FIRST)).serve_forever()

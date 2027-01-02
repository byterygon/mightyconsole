"""The lab's `api` stand-in (TSK-264, DOC-30 section 3.15): the Swagger UI pages captured in
api_pages/, served as each framework serves them, and a Payments API spec that changes between
three versions on request (POST /_lab/version with 1, 2 or 3), to drive the API client's discovery and
sync. Under /echo and /v1/echo it answers sends (TSK-266, DOC-30 section 3.8): .../echo/... returns
the request as JSON, .../echo/redirect a 302 to .../echo/moved, .../echo/slow?ms=N waits,
.../echo/gzip a gzip body and .../echo/big 33 MiB, past the client's 32 MiB limit. Open answers
(TSK-422, DOC-41 section 12.2): .../echo/events sends an event every `ms` (default 1000) until the client
goes, .../echo/events/ends sends three and answers 204 to the reconnect, .../echo/events/drops closes
after every three and goes on after the Last-Event-ID, and .../echo/lines sends `n` NDJSON lines
(default 5; 0 is without end). Under /v1/users,
/v1/people and /v1/payments it is the Payments API itself (TSK-270): a bearer token is required (the
answer's X-Lab-Token says which one arrived), the answers follow the spec's version, and a few ids and
`?fail=1` answer what the spec does not allow, to drive the spec check and the drift report.
/v1/services/invoices is a SOAP service (TSK-426): a GET gives its fixed WSDL, a POST of GetInvoice an
answer, or a fault for the number 2026-9999. /v1/graphql and the WebSocket on 8092 are graphql_standin.py's
(TSK-424), and /ws/... there websocket_standin.py's (TSK-427). Two HTTP ports, as two frameworks share a path (/docs, /swagger-ui.html, /swagger/index.js):

  8090  FastAPI (/docs), Swashbuckle with one document (/swagger), springdoc (/swagger-ui.html)
  8091  NestJS (/docs, its spec inline), Swashbuckle with two (/swagger), springdoc groups
  8093  gRPC (TSK-428): api_grpc.py

All are on routes-internal as api.routes.internal, behind the lab's SSH jump hosts."""

import base64
import gzip
import hashlib
import itertools
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from xml.etree import ElementTree
from xml.sax.saxutils import escape, quoteattr

from . import api_grpc, graphql_standin
from .common import log

PAGES = os.path.join(os.path.dirname(__file__), "api_pages")
VERSION = {"current": 1}


def page(name):
    with open(os.path.join(PAGES, name), "rb") as f:
        return f.read()


def spec(title="Payments API"):
    """The Payments API at the current version (TSK-270: what the lab walk and the acceptance need).

    1  the baseline: GET /users/{id}, DELETE /users/{id}, POST /users, GET /payments.
    2  breaking: User.id is an integer, User.email goes and User.phone comes, GET /users/{id}'s
       `expand` is an integer, `verbose` goes and `region` is a new required query parameter, POST
       /users' body loses `email` and requires `currency`; GET /users comes and GET /payments goes;
       the spec lists a second server.
    3  from 2: getUser moves to GET /people/{id} (the same operationId), and User gets an optional
       `nickname`, which breaks nobody."""
    v = VERSION["current"]
    v2 = v >= 2
    schemas = "#/components/schemas/"
    ref = lambda name: {"$ref": schemas + name}  # noqa: E731
    json_of = lambda schema, **more: {"application/json": {"schema": schema, **more}}  # noqa: E731
    user = {
        "type": "object",
        "required": ["id", "name"],
        "properties": {"id": {"type": "integer" if v2 else "string", "example": 1001 if v2 else "u-1001"}, "name": {"type": "string", "example": "Ada Lovelace"}},
    }
    user["properties"]["phone" if v2 else "email"] = {"type": "string"}
    if v >= 3:
        user["properties"]["nickname"] = {"type": "string"}
    new_user = {
        "type": "object",
        "required": ["name", "currency"] if v2 else ["name"],
        "properties": {
            "name": {"type": "string", "example": "Ada Lovelace"},
            "role": {"type": "string", "enum": ["admin", "member", "guest"], "default": "member"},
            "tags": {"type": "array", "items": {"type": "string"}, "example": ["vip"]},
            "address": {
                "type": "object",
                "properties": {
                    "street": {"type": "string"},
                    "city": {"type": "string"},
                    "geo": {"type": "object", "properties": {"lat": {"type": "number"}, "lon": {"type": "number"}}},
                },
            },
            "contact": {"oneOf": [ref("EmailContact"), ref("PhoneContact")]},
        },
    }
    new_user["properties"]["currency" if v2 else "email"] = {"type": "string"}
    example = {"name": "Ada Lovelace", "role": "member", "tags": ["vip"], "address": {"street": "1 Analytical Way", "city": "London"}}
    example["currency" if v2 else "email"] = "GBP" if v2 else "ada@example.com"
    id_param = {"name": "id", "in": "path", "required": True, "schema": {"type": "string"}, "example": "u-1001"}
    get_user = {
        "operationId": "getUser",
        "tags": ["users"],
        "summary": "One user",
        "parameters": [
            {"name": "expand", "in": "query", "schema": {"type": "integer" if v2 else "string"}},
            {"name": "X-Request-Id", "in": "header", "schema": {"type": "string"}},
        ],
        "responses": {
            "200": {"description": "The user", "content": json_of(ref("User"))},
            "401": {"description": "No token", "content": json_of(ref("Error"))},
            "404": {"description": "No such user", "content": json_of(ref("Error"))},
        },
    }
    if v2:
        get_user["parameters"].append({"name": "region", "in": "query", "required": True, "schema": {"type": "string", "enum": ["eu", "us"]}})
    else:
        get_user["parameters"].append({"name": "verbose", "in": "query", "schema": {"type": "boolean"}})
    delete_user = {"operationId": "deleteUser", "tags": ["users"], "summary": "Delete a user", "responses": {"204": {"description": "Deleted"}}}
    one = {"parameters": [id_param], "delete": delete_user}
    one["get"] = get_user
    paths = {
        ("/people/{id}" if v >= 3 else "/users/{id}"): one,
        "/users": {
            "post": {
                "operationId": "createUser",
                "tags": ["users"],
                "summary": "Add a user",
                "requestBody": {
                    "required": True,
                    "content": {
                        **json_of(ref("NewUser"), example=example),
                        "application/x-www-form-urlencoded": {"schema": {"type": "object", "properties": {"name": {"type": "string"}, "role": {"type": "string", "enum": ["admin", "member", "guest"]}}}},
                    },
                },
                "responses": {"201": {"description": "Created", "content": json_of(ref("User"))}, "400": {"description": "Refused", "content": json_of(ref("Error"))}},
            }
        },
    }
    if v >= 3:
        # DELETE stays where it was; only getUser moved.
        paths["/users/{id}"] = {"parameters": [id_param], "delete": paths["/people/{id}"].pop("delete")}
    if v2:
        paths["/users"]["get"] = {"operationId": "listUsers", "tags": ["users"], "summary": "All users", "responses": {"200": {"description": "OK", "content": json_of({"type": "array", "items": ref("User")})}}}
    else:
        paths["/payments"] = {
            "get": {
                "operationId": "listPayments",
                "tags": ["payments"],
                "summary": "Payments",
                "parameters": [{"name": "fail", "in": "query", "schema": {"type": "boolean"}}],
                "responses": {"200": {"description": "OK", "content": json_of({"type": "array", "items": ref("Payment")})}},
            }
        }
    servers = [{"url": "/v1"}]
    if v2:
        servers.append({"url": "https://sandbox.payments.example/v1", "description": "Sandbox"})
    return json.dumps(
        {
            "openapi": "3.0.3",
            "info": {"title": title, "version": f"{v}.0.0"},
            "servers": servers,
            "security": [{"bearerAuth": []}],
            "paths": paths,
            "components": {
                "securitySchemes": {"bearerAuth": {"type": "http", "scheme": "bearer"}},
                "schemas": {
                    "User": user,
                    "NewUser": new_user,
                    "EmailContact": {"type": "object", "required": ["email"], "properties": {"email": {"type": "string"}}},
                    "PhoneContact": {"type": "object", "required": ["phone"], "properties": {"phone": {"type": "string"}}},
                    "Payment": {"type": "object", "properties": {"id": {"type": "string"}, "amount": {"type": "number"}, "status": {"type": "string", "enum": ["pending", "settled"]}}},
                    "Error": {"type": "object", "required": ["error"], "properties": {"error": {"type": "string"}}},
                },
            },
        }
    ).encode()


def shaped(user_id):
    """A user as the current version declares it."""
    v2 = VERSION["current"] >= 2
    out = {"id": (int(user_id) if user_id.isdigit() else 0) if v2 else user_id, "name": f"User {user_id}"}
    out["phone" if v2 else "email"] = "+44 20 7946 0000" if v2 else f"{user_id}@example.com"
    return out


def api(req, body):
    """What the Payments API itself answers under /v1 (the walk sends to it): (status, type, body,
    extra headers). Ids with a meaning: `missing` is a 404 the spec declares, `drift` a user whose
    name is null (the spec says string), `retype` one whose id has the other version's type and
    `teapot` a 418 the spec does not declare; GET /payments?fail=1 answers a 503 it does not declare."""
    path, _, query = req.path.partition("?")
    parts = path.removeprefix("/v1").strip("/").split("/")
    auth = req.headers.get("Authorization", "")
    token = auth.removeprefix("Bearer ").strip() if auth.startswith("Bearer ") else ""
    seen = [("X-Lab-Token", token)] if token else []
    error = lambda status, text: (status, JSON, json.dumps({"error": text}).encode(), seen)  # noqa: E731
    if not token:
        return error(401, "send a bearer token")
    if parts[0] in ("users", "people") and len(parts) == 2:
        user_id = parts[1]
        if req.command == "DELETE":
            return 204, JSON, b"", seen
        if req.command != "GET":
            return error(405, "GET or DELETE")
        if user_id == "missing":
            return error(404, "no such user")
        if user_id == "teapot":
            return error(418, "short and stout")
        user = shaped(user_id)
        if user_id == "drift":
            user["name"] = None
        if user_id == "retype":
            user["id"] = user["id"] + 1 if isinstance(user["id"], int) else 7
        return 200, JSON, json.dumps(user).encode(), seen
    if parts == ["users"]:
        if req.command == "POST":
            try:
                made = json.loads(body or b"{}")
            except ValueError:
                return error(400, "not JSON")
            if not isinstance(made, dict) or not made.get("name"):
                return error(400, "name is required")
            user = shaped("new")
            user["name"] = made["name"]
            return 201, JSON, json.dumps(user).encode(), seen
        if req.command == "GET":
            return 200, JSON, json.dumps([shaped("1"), shaped("2")]).encode(), seen
    if parts == ["payments"] and req.command == "GET":
        if "fail=1" in query.split("&"):
            return error(503, "try later")
        return 200, JSON, json.dumps([{"id": "p-1", "amount": 12.5, "status": "settled"}, {"id": "p-2", "amount": 3, "status": "pending"}]).encode(), seen
    return error(404, "not found")


API = ("/v1/users", "/v1/people", "/v1/payments")
HTML, JS, JSON = "text/html; charset=utf-8", "application/javascript", "application/json"
EVENTS = "text/event-stream"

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
    "/v1/services/invoices": ("text/xml; charset=utf-8", page("invoices.wsdl")),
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


SOAP = "/v1/services/invoices"
GRAPHQL = ("/v1/graphql", "/v1/graphql/closed")


def soap(req, body):
    """The SOAP service: (status, type, body, extra headers), in the version it was asked in."""
    twelve = req.headers.get("Content-Type", "").startswith("application/soap+xml")
    kind = "application/soap+xml; charset=utf-8" if twelve else "text/xml; charset=utf-8"
    of = "http://www.w3.org/2003/05/soap-envelope" if twelve else "http://schemas.xmlsoap.org/soap/envelope/"

    def envelope(inner):
        return f'<soap:Envelope xmlns:soap="{of}" xmlns:inv="urn:example:invoices"><soap:Body>{inner}</soap:Body></soap:Envelope>'.encode()

    def fault(text):
        if twelve:
            return envelope(f'<soap:Fault><soap:Code><soap:Value>soap:Sender</soap:Value></soap:Code><soap:Reason><soap:Text xml:lang="en">{text}</soap:Text></soap:Reason></soap:Fault>')
        return envelope(f"<soap:Fault><faultcode>soap:Client</faultcode><faultstring>{text}</faultstring></soap:Fault>")

    try:
        call = ElementTree.fromstring(body).find(f"{{{of}}}Body")[0]
    except (ElementTree.ParseError, TypeError, IndexError):
        return 500, kind, fault("The message is not a SOAP envelope."), []
    number = escape(call.findtext("{urn:example:invoices}number") or "")
    if number == "2026-9999":
        return 500, kind, fault(f"Invoice {number} does not exist."), []
    if call.tag == "{urn:example:invoices}GetInvoice":
        return 200, kind, envelope(f"<inv:GetInvoiceResponse number={quoteattr(number)}><inv:total>250.00</inv:total></inv:GetInvoiceResponse>"), []
    return 200, kind, envelope("<inv:Done>yes</inv:Done>"), []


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


def stream(req):
    """An answer that stays open: (status, type, the pieces of its body); None for another path."""
    path, _, query = req.path.partition("?")
    path = path.removeprefix("/v1")
    asked = dict(p.partition("=")[::2] for p in query.split("&") if p)
    number = lambda name, default: int(asked[name]) if asked.get(name, "").isdigit() else default  # noqa: E731
    pause = min(max(number("ms", 1000), 1), 60000) / 1000
    last = req.headers.get("Last-Event-ID", "")
    first = int(last) + 1 if last.isdigit() else 1

    def pieces(numbers, write):
        for n in numbers:
            yield write(n)
            time.sleep(pause)

    def event(n):
        return f'id: {n}\nevent: tick\ndata: {{"n": {n}}}\n\n'.encode()

    if path == "/echo/events":
        return 200, EVENTS, pieces(itertools.count(first), event)
    if path == "/echo/events/ends":
        return (204, EVENTS, ()) if last else (200, EVENTS, itertools.chain([b"retry: 1000\n\n"], pieces(range(1, 4), event)))
    if path == "/echo/events/drops":
        return 200, EVENTS, itertools.chain([b"retry: 1000\n\n"], pieces(range(first, first + 3), event))
    if path == "/echo/lines":
        many = number("n", 5)
        return 200, "application/x-ndjson", pieces(range(1, many + 1) if many else itertools.count(1), lambda n: f'{{"n": {n}}}\n'.encode())
    return None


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

        def answer_stream(self, status, kind, pieces):
            """No Content-Length: the body ends when the connection does (HTTP/1.0)."""
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.end_headers()
            try:
                for piece in pieces:
                    self.wfile.write(piece)
            except OSError:
                pass  # The client closed it.

        def do_graphql(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            status, kind, given = graphql_standin.answer(self, body, VERSION["current"])
            if isinstance(given, bytes):
                return self.answer(status, kind, given)
            self.answer_stream(status, kind, given)

        def do_echo(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            opened = stream(self)
            if opened:
                return self.answer_stream(*opened)
            self.answer(*(api if self.path.startswith(API) else echo)(self, body))

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path.startswith(("/echo/", "/v1/echo/") + API):
                return self.do_echo()
            if path in GRAPHQL:
                return self.do_graphql()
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
            if self.path.startswith(("/echo/", "/v1/echo/") + API):
                return self.do_echo()
            if self.path.split("?", 1)[0] in GRAPHQL:
                return self.do_graphql()
            if self.path == SOAP:
                return self.answer(*soap(self, self.rfile.read(int(self.headers.get("Content-Length") or 0))))
            if self.path != "/_lab/version":
                return self.answer(404, "text/plain", b"not found")
            asked = self.rfile.read(int(self.headers.get("Content-Length") or 0)).strip()
            if asked not in (b"1", b"2", b"3"):
                return self.answer(400, "text/plain", b"1, 2 or 3")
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
    threading.Thread(target=graphql_standin.start, args=(lambda: VERSION["current"],), daemon=True).start()
    rpc = api_grpc.start()  # noqa: F841 - it ends when nothing holds it
    log("api-standin: 8090 (FastAPI, Swashbuckle, springdoc) and 8091 (NestJS, Swashbuckle two, springdoc groups), 8092 (GraphQL subscriptions, WebSockets), 8093 (gRPC)")
    ThreadingHTTPServer(("0.0.0.0", 8090), handler(FIRST)).serve_forever()

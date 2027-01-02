"""GraphQL on the lab's API stand-in (TSK-424, DOC-41 section 12.2), with graphql-core and websockets.

8090  POST and GET /v1/graphql, whose schema changes with POST /_lab/version (1, 2 or 3) as the spec
      does; /v1/graphql/closed is the same with introspection off. A POST that accepts only
      text/event-stream follows a subscription as events (`next`, `complete`).
8092  the subscriptions over a WebSocket, subprotocol graphql-transport-ws, on any path but /ws/...,
      which is websocket_standin.py's. An API of the
      old protocol is /old: it agrees to no subprotocol.

`viewer.token` says which bearer token arrived, or over the WebSocket the `token` of connection_init;
the token `refused` closes the WebSocket with 4403. `ticks(count, ms)` counts, with a ping before the
first; `count: 0` is without end."""

import asyncio
import json
from urllib.parse import parse_qs

from graphql import ExecutionResult, GraphQLError, NoSchemaIntrospectionCustomRule, build_schema, get_operation_ast, graphql_sync, parse, specified_rules, subscribe, validate
from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

from . import websocket_standin

PROTOCOL = "graphql-transport-ws"


def sdl(version):
    """1: the baseline. 2: breaking, `User.email` goes and `User.phone` comes, `users` requires a
    `region`. 3: from 2, `User` gets a `nickname` and `phone` is deprecated, which breaks nobody."""
    users = "users(region: Region!): [User!]!" if version >= 2 else "users: [User!]!"
    phone = 'phone: String @deprecated(reason: "Use contact")\n  nickname: String' if version >= 3 else "phone: String"
    return f'''
"""The Payments API"""
type Query {{
  "Whoever sent the token"
  viewer: Viewer!
  user(id: ID!): User
  {users}
  search(text: String!, kinds: [Kind!] = [USER]): [Found!]!
}}
type Mutation {{
  createUser(input: NewUser!): User!
}}
type Subscription {{
  ticks(count: Int = 3, ms: Int = 1000): Tick!
}}
type Viewer {{ token: String }}
interface Node {{ id: ID! }}
type User implements Node {{
  id: ID!
  name: String!
  role: Role!
  {phone if version >= 2 else "email: String"}
}}
type Payment implements Node {{ id: ID! amount: Float! }}
union Found = User | Payment
type Tick {{ n: Int! token: String }}
input NewUser {{ name: String! role: Role = MEMBER }}
enum Role {{ ADMIN MEMBER GUEST }}
enum Kind {{ USER PAYMENT }}
enum Region {{ EU US }}
'''


def user(user_id, name=None, role="MEMBER"):
    return {"__typename": "User", "id": user_id, "name": name or f"User {user_id}", "role": role, "email": f"{user_id}@example.com", "phone": "+44 20 7946 0000", "nickname": None}


def create_user(_info, input):  # noqa: A002: the argument's name in the schema
    if not input["name"].strip():
        raise GraphQLError("name is required", extensions={"code": "BAD_USER_INPUT"})
    return user("new", input["name"], input["role"])


def search(_info, text, kinds):
    found = {"USER": user("1", text), "PAYMENT": {"__typename": "Payment", "id": "p-1", "amount": 12.5}}
    return [found[kind] for kind in kinds]


async def ticks(info, count, ms):
    n = 0
    while count == 0 or n < count:
        n += 1
        yield {"ticks": {"n": n, "token": info.context}}
        await asyncio.sleep(min(max(ms, 1), 60000) / 1000)


ROOT = {
    "viewer": lambda info: {"token": info.context},
    "user": lambda _info, id: None if id == "missing" else user(id),  # noqa: A002
    "users": lambda _info, region=None: [user("1"), user("2")],
    "search": search,
    "createUser": create_user,
}
SCHEMAS = {version: build_schema(sdl(version)) for version in (1, 2, 3)}


def token_of(headers):
    auth = headers.get("Authorization", "")
    return auth.removeprefix("Bearer ").strip() if auth.startswith("Bearer ") else None


def answer(req, body, version):
    """What /v1/graphql answers: (status, type, body), or (status, type, pieces) for events."""
    path, _, query = req.path.partition("?")
    kind = "application/graphql-response+json" if "graphql-response" in req.headers.get("Accept", "") else "application/json"
    failed = lambda status, text: (status, kind, json.dumps({"errors": [{"message": text}]}).encode())  # noqa: E731
    try:
        if req.command == "GET":
            asked = {name: values[-1] for name, values in parse_qs(query).items()}
            asked["variables"] = json.loads(asked.get("variables") or "null")
        else:
            asked = json.loads(body)
        document = parse(asked["query"])
    except (ValueError, KeyError, TypeError, GraphQLError) as e:
        return failed(400, f"not a GraphQL request: {e}")
    operation = get_operation_ast(document, asked.get("operationName"))
    if req.command == "GET" and operation and operation.operation.value != "query":
        return failed(405, "GET is for queries")
    schema = SCHEMAS[version]
    rules = [*specified_rules, NoSchemaIntrospectionCustomRule] if path.endswith("/closed") else specified_rules
    errors = validate(schema, document, rules)
    if errors:
        return 400 if "graphql-response" in kind else 200, kind, json.dumps({"errors": [e.formatted for e in errors]}).encode()
    if operation and operation.operation.value == "subscription":
        return 200, "text/event-stream", events(schema, document, asked, token_of(req.headers))
    done = graphql_sync(schema, asked["query"], ROOT, token_of(req.headers), asked.get("variables"), asked.get("operationName"))
    return 200, kind, json.dumps(done.formatted).encode()


def results(schema, document, asked, token):
    """The results of a subscription, one by one, for a thread of its own."""
    loop = asyncio.new_event_loop()

    async def start():
        found = subscribe(schema, document, None, token, asked.get("variables"), asked.get("operationName"), subscribe_field_resolver=lambda _root, info, **args: ticks(info, **args))
        return await found if asyncio.iscoroutine(found) else found

    try:
        given = loop.run_until_complete(start())
        if isinstance(given, ExecutionResult):
            yield given.formatted
            return
        while True:
            try:
                yield loop.run_until_complete(anext(given)).formatted
            except StopAsyncIteration:
                return
    finally:
        loop.close()


def events(schema, document, asked, token):
    for result in results(schema, document, asked, token):
        yield f"event: next\ndata: {json.dumps(result)}\n\n".encode()
    yield b"event: complete\ndata:\n\n"


def follow(ws, version):
    """One connection of graphql-transport-ws: a subscription for each, as the client under test asks."""
    if ws.subprotocol != PROTOCOL:
        return ws.close(1002, "subprotocol")
    said = lambda **message: ws.send(json.dumps(message))  # noqa: E731
    hello = json.loads(ws.recv(timeout=10))
    if hello.get("type") != "connection_init":
        return ws.close(4401, "Unauthorized")
    token = (hello.get("payload") or {}).get("token") or token_of(ws.request.headers)
    if token == "refused":
        return ws.close(4403, "Forbidden")
    said(type="connection_ack")
    asked = json.loads(ws.recv())
    if asked.get("type") != "subscribe":
        return ws.close(4400, "subscribe first")
    payload, schema = asked["payload"], SCHEMAS[version]
    try:
        document = parse(payload["query"])
        errors = validate(schema, document)
    except GraphQLError as e:
        errors = [e]
    if errors:
        return said(id=asked["id"], type="error", payload=[e.formatted for e in errors])
    said(type="ping")
    for result in results(schema, document, payload, token):
        said(id=asked["id"], type="next", payload=result)
    said(id=asked["id"], type="complete")


def start(version):
    """Serves the WebSocket until the process ends. `version()` is the schema's current one."""

    def connection(ws):
        try:
            if ws.request.path.startswith(websocket_standin.PREFIX):
                return websocket_standin.talk(ws)
            follow(ws, version())
        except (ConnectionClosed, TimeoutError, ValueError, KeyError):
            pass  # The client went, or is not one of the protocol.

    def choose(conn, offered):
        if conn.request.path.startswith(websocket_standin.PREFIX):
            return offered[0] if offered else None
        return PROTOCOL if PROTOCOL in offered and conn.request.path != "/old" else None

    with serve(connection, "0.0.0.0", 8092, subprotocols=[PROTOCOL], select_subprotocol=choose, process_request=websocket_standin.refuse) as server:
        server.serve_forever()

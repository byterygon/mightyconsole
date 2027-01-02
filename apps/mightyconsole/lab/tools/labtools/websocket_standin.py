"""The plain WebSockets of the lab's API stand-in (TSK-427, DOC-41 section 12.2), on port 8092 beside
the GraphQL subscriptions:

/ws/echo         sends each message back, text as text and binary as binary; takes the first subprotocol
/ws/close/CODE   closes with that code and the reason "as asked", on the first message
/ws/refused      answers the handshake with 403
/ws/flood        sends numbered messages without end, as fast as the client reads them"""

import itertools
from http import HTTPStatus

PREFIX = "/ws/"


def refuse(conn, request):
    """The answer to a handshake that is not agreed to, or None."""
    if request.path == PREFIX + "refused":
        return conn.respond(HTTPStatus.FORBIDDEN, "not from here\n")
    return None


def talk(ws):
    what, _, code = ws.request.path.removeprefix(PREFIX).partition("?")[0].partition("/")
    if what == "flood":
        for n in itertools.count(1):
            ws.send(f"flood {n}")
    for message in ws:
        if what == "close":
            return ws.close(int(code), "as asked")
        ws.send(message)

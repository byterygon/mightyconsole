"""The gRPC port of the lab's `api` stand-in (TSK-428, DOC-41 section 12.2), 8093 without TLS:
lab.payments.v1.Payments with the four types of call, trailers and an error with details, and
lab.ledger.v1.Ledger, which works too but which the reflection does not list. The descriptors are
those of schemas/lab/payments/payments.proto and schemas/lab/ledger/ledger.proto, built in code so
the lab needs no protoc. Keep them in step with the .proto files."""

import itertools
import time
from concurrent import futures

import grpc
from google.protobuf import any_pb2, descriptor_pb2, descriptor_pool, message_factory
from google.rpc import error_details_pb2, status_pb2
from grpc_reflection.v1alpha import reflection

from .protos import F, Money, _field

PORT = 8093
PAYMENTS = "lab.payments.v1.Payments"
LEDGER = "lab.ledger.v1.Ledger"


def _file(path, package, messages, service, methods):
    """`messages`: name -> [(field, kind or full type name)]; `methods`: (name, in, out, streams)."""
    file = descriptor_pb2.FileDescriptorProto(name=path, package=package, syntax="proto3")
    file.dependency.append("lab/common/money.proto")
    for name, fields in messages.items():
        message = file.message_type.add(name=name)
        for number, (field, kind) in enumerate(fields, 1):
            named = isinstance(kind, str)
            _field(message, field, number, F.TYPE_MESSAGE if named else kind, type_name=kind if named else None)
    out = file.service.add(name=service)
    for name, takes, gives, client, server in methods:
        method = out.method.add(name=name, input_type=f".{package}.{takes}", output_type=f".{package}.{gives}")
        if client:
            method.client_streaming = True
        if server:
            method.server_streaming = True
    descriptor_pool.Default().Add(file)


_file(
    "lab/payments/payments.proto",
    "lab.payments.v1",
    {
        "GetPaymentRequest": [("id", F.TYPE_STRING)],
        "WatchPaymentsRequest": [("count", F.TYPE_INT32), ("ms", F.TYPE_INT32)],
        "Payment": [("id", F.TYPE_STRING), ("amount", ".lab.common.Money")],
        "ImportSummary": [("count", F.TYPE_INT32)],
        "Note": [("text", F.TYPE_STRING)],
        "Refusal": [("field", F.TYPE_STRING), ("reason", F.TYPE_STRING)],
    },
    "Payments",
    [
        ("GetPayment", "GetPaymentRequest", "Payment", False, False),
        ("WatchPayments", "WatchPaymentsRequest", "Payment", False, True),
        ("ImportPayments", "Payment", "ImportSummary", True, False),
        ("Talk", "Note", "Note", True, True),
    ],
)
_file(
    "lab/ledger/ledger.proto",
    "lab.ledger.v1",
    {
        "GetBalanceRequest": [("account", F.TYPE_STRING)],
        "Balance": [("account", F.TYPE_STRING), ("amount", ".lab.common.Money")],
    },
    "Ledger",
    [("GetBalance", "GetBalanceRequest", "Balance", False, False)],
)


def _class(name):
    return message_factory.GetMessageClass(descriptor_pool.Default().FindMessageTypeByName(name))


Payment = _class("lab.payments.v1.Payment")
Summary = _class("lab.payments.v1.ImportSummary")
Refusal = _class("lab.payments.v1.Refusal")
Balance = _class("lab.ledger.v1.Balance")


def payment(id_):
    return Payment(id=id_, amount=Money(currency="EUR", units=250))


def refuse(context, code, message, details=()):
    packed = []
    for detail in details:
        packed.append(any_pb2.Any())
        packed[-1].Pack(detail)
    status = status_pb2.Status(code=code.value[0], message=message, details=packed)
    context.set_trailing_metadata((("x-lab-call", "refused"), ("grpc-status-details-bin", status.SerializeToString())))
    context.abort(code, message)


def get_payment(request, context):
    context.send_initial_metadata((("x-lab-server", "api-standin"),))
    if request.id == "none":
        refuse(context, grpc.StatusCode.NOT_FOUND, "no such payment: none")
    if request.id == "locked":
        details = [
            Refusal(field="id", reason="the period is closed"),
            error_details_pb2.ErrorInfo(reason="PERIOD_CLOSED", domain="payments.example"),
        ]
        refuse(context, grpc.StatusCode.FAILED_PRECONDITION, "the payment is locked", details)
    context.set_trailing_metadata((("x-lab-call", "done"), ("x-lab-raw-bin", b"\x00\x01")))
    return payment(request.id)


def watch_payments(request, context):
    pause = min(max(request.ms or 1000, 1), 60000) / 1000
    for n in range(1, request.count + 1) if request.count > 0 else itertools.count(1):
        if not context.is_active():
            return
        yield payment(f"p-{n}")
        time.sleep(pause)
    context.set_trailing_metadata((("x-lab-call", "done"),))


def import_payments(requests, context):
    return Summary(count=sum(1 for _ in requests))


def talk(requests, context):
    yield from requests


def get_balance(request, context):
    return Balance(account=request.account, amount=Money(currency="EUR", units=1000))


def _handlers(service, calls):
    kinds = {
        (False, False): grpc.unary_unary_rpc_method_handler,
        (False, True): grpc.unary_stream_rpc_method_handler,
        (True, False): grpc.stream_unary_rpc_method_handler,
        (True, True): grpc.stream_stream_rpc_method_handler,
    }
    out = {}
    for method in descriptor_pool.Default().FindServiceByName(service).methods:
        takes, gives = (message_factory.GetMessageClass(m) for m in (method.input_type, method.output_type))
        kind = kinds[method.client_streaming, method.server_streaming]
        out[method.name] = kind(calls[method.name], request_deserializer=takes.FromString, response_serializer=gives.SerializeToString)
    return grpc.method_handlers_generic_handler(service, out)


def start():
    """Serves in threads of its own; keep what it returns."""
    server = grpc.server(futures.ThreadPoolExecutor(max_workers=32))
    calls = {"GetPayment": get_payment, "WatchPayments": watch_payments, "ImportPayments": import_payments, "Talk": talk}
    server.add_generic_rpc_handlers((_handlers(PAYMENTS, calls), _handlers(LEDGER, {"GetBalance": get_balance})))
    # Not LEDGER: a server may leave a service out.
    reflection.enable_server_reflection((PAYMENTS, reflection.SERVICE_NAME), server)
    server.add_insecure_port(f"0.0.0.0:{PORT}")
    server.start()
    return server

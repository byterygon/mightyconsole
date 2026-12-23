"""Shared helpers of the lab tools."""

import json
import os
import sys
import time

GENERATED = os.environ.get("LAB_GENERATED", "/generated")


def credentials():
    with open(os.path.join(GENERATED, "credentials.json")) as f:
        return json.load(f)


def log(message):
    print(message, flush=True)


def wait_for(check, what, timeout=60):
    """Calls `check` until it returns true (exceptions count as false) or `timeout` seconds pass."""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            if check():
                return
        except Exception as e:  # noqa: BLE001 - the service is starting
            last = e
        time.sleep(1)
    sys.exit(f"timed out waiting for {what}: {last}")


# What `seed rabbitmq` makes in the virtual host `/` of both nodes, and `check rabbitmq` reads back:
# a classic queue whose rejected messages go to a dead-letter queue, a quorum queue, a stream, a
# policy on the `orders.` queues, and a shovel between two queues of its own.
RABBITMQ_QUEUES = {
    "billing.jobs": {"x-queue-type": "classic", "x-dead-letter-exchange": "", "x-dead-letter-routing-key": "billing.failed"},
    "billing.failed": {"x-queue-type": "quorum"},
    "orders.new": {"x-queue-type": "quorum"},
    "orders.audit": {"x-queue-type": "stream"},
    "shovel.in": {"x-queue-type": "classic"},
    "shovel.out": {"x-queue-type": "classic"},
}
# Messages a consumer rejected from `billing.jobs`: they lie in `billing.failed`.
RABBITMQ_DEAD_LETTERS = 20
# `amqp://` is the node itself, without a login.
RABBITMQ_SHOVEL = {"src-protocol": "amqp091", "src-uri": "amqp://", "src-queue": "shovel.in", "dest-protocol": "amqp091", "dest-uri": "amqp://", "dest-queue": "shovel.out"}
RABBITMQ_POLICY = {"pattern": "^orders\\.", "apply-to": "all", "priority": 1, "definition": {"max-length-bytes": 104857600}}


def rabbitmq_nodes():
    """(name, version, base URL, (administrator, password)) of the lab's two RabbitMQ nodes."""
    creds = credentials()["rabbitmq"]
    admin = creds["users"]["administrator"]
    login = (admin["user"], admin["password"])
    return [
        ("rabbitmq", "4.4", creds["internalManagementUrl"], login),
        ("rabbitmq-42", "4.2", creds["v42"]["internalManagementUrl"], login),
    ]

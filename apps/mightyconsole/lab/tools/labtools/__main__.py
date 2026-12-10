"""python -m labtools <generate|seed|check|nats-echo|kafka-member|temporal-worker|temporal-codec|api-standin> [args]"""

import asyncio
import os
import sys

from . import check, generate, seed


def main():
    command, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    if command == "generate":
        return generate.main(args)
    if command == "seed":
        return seed.main(args)
    if command == "check":
        return check.main(args)
    if command == "nats-echo":
        from . import nats_echo

        return asyncio.run(nats_echo.main())
    if command == "kafka-member":
        from . import kafka_member

        return kafka_member.main()
    if command == "temporal-worker":
        from . import temporal_worker

        return asyncio.run(temporal_worker.main())
    if command == "temporal-codec":
        from . import codec

        return codec.serve()
    if command == "api-standin":
        from . import api_standin

        return api_standin.main()
    print(__doc__, file=sys.stderr)
    return 2


code = main()
# No interpreter teardown: after temporalio it segfaulted (exit 139) with every check already
# passed (TSK-121, TSK-241). The verdict is known here; an exception or sys.exit() above is not this path.
sys.stdout.flush()
sys.stderr.flush()
os._exit(code or 0)

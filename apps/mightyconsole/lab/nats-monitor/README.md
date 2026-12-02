# NATS monitor lab checks (TSK-188, DOC-28)

A three-server JetStream cluster (NATS 2.12, pinned like the main lab) with a system account, and
`checks.py`, which answers DOC-28 OQ 4 (raise `max_deliver`), OQ 5 (retention past `max_deliver`)
and shows the `$SYS.REQ.SERVER.PING.JSZ` reply. It prints `FACT ...` lines; the findings are in DOC-28.
Own compose project, so it never touches the main lab. Needs the `mightyconsole-lab-tools:local` image (`lab up` builds it).

    docker compose up -d n1 n2 n3 && docker compose --profile checks run --rm checks
    docker stop mc-nats-monitor-checks-n1-1   # replica lag:
    docker compose --profile checks run --rm --no-deps checks lag
    docker compose --profile checks down -v

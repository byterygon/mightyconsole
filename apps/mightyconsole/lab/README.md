# Mightyconsole test lab

Every system Mightyconsole talks to, on this machine, seeded with sample data (TSK-79,
Mightyconsole spec section 14). Lab only: nothing here is shipped.

```sh
pnpm --filter @byterygon/mightyconsole lab up              # all tools; or: lab up nats kafka
pnpm --filter @byterygon/mightyconsole lab check           # every service up and seeded
pnpm --filter @byterygon/mightyconsole lab down            # remove it all, volumes included
```

`lab.mts` needs Node and Docker with compose, nothing else (Python runs in the lab's images).
Other commands: `lab seed [tool...]` (idempotent), `lab images check`, `lab images save FILE`,
`lab lock` (re-lock the Python packages), `lab langgraph-offline`.

| Tool | Service | Address (127.0.0.1) | Seeded with |
| --- | --- | --- | --- |
| nats | `nats` 2.14, JetStream; `nats-echo`; `nats-c1` to `nats-c3`, a cluster `edge` of three JetStream servers (user and password `lab`, TSK-259) | 4222 (plain or TLS from the lab CA), 8222 monitoring; 14222 to 14224 for `edge` | stream `ORDERS` (1,000 JSON on `orders.<region>.created`, 50 Protobuf on `orders.proto.<region>`), consumer `billing` with pending and ack-pending messages, work-queue stream `JOBS` (17 jobs on `jobs.resize`/`jobs.email`, 2 of them held by consumer `workers`, TSK-195), KV `config` (history, a deleted key), object store `files` (a 5 MiB blob), service `echo` (`lab.echo`, `lab.echo.upper`) |
| kafka | `kafka` 4.1 KRaft; `schema-registry` (Confluent, lab only); `kafka-member` | 9092 PLAINTEXT, 9093 SSL (lab CA), 9094 SASL SCRAM-SHA-512; registry 8081 | `orders` (6 partitions, JSON, headers), `orders-avro` (two schema versions, BACKWARD), `orders-proto` (a reference to `money.proto`), `payments` (compacted, tombstones), `compressed-{gzip,snappy,lz4,zstd}`; group `orders-batch` (Empty, lag) and `orders-live` (Stable, lag) |
| k8s | `k3s` 1.34, Traefik off | 6443, kubeconfig in `.generated/kubeconfig` | namespace `lab`: deployment (3), statefulset, daemonset, job, cronjob, services, ingress, config map, secret, CRD `widgets.lab.byterygon.dev` with two resources, a crash-looping pod, a pod logging ANSI colours |
| temporal | `temporal` dev server 1.10 (namespaces `default`, `lab`); `temporal-worker` with External Storage; `seaweedfs` 4.54, the S3 store of External Storage (MinIO no longer publishes images); `temporal-codec`, an AES-GCM payload codec server (Temporal's codec-server protocol, bearer token) | 7233, 8333, 8234 | in `lab`: a long-running workflow (signal `approve`, query `status`), a completed one, a failed one, a retrying activity, a parent with a child, a Protobuf payload, `big-payload-1` (300 KiB input and result, stored in bucket `temporal-payloads`), `encrypted-1` (task queue `lab-encrypted`, payloads encrypted by the lab codec; key and token in `credentials.json` under `temporal.codec`), schedule `every-minute`; the custom search attribute `OrderId` (Keyword) on `fulfilment-long-running`, `failed-1`, `retrying-1` and `parent-1` (TSK-94); S3 keys in `credentials.json` under `temporal.externalStorage` (read-write, and `readOnly`); long histories near Temporal's limits of a run (TSK-109, task queue `lab-long`, started by `temporal-worker` as it starts and by `lab seed temporal`, which waits for them, two to eight minutes on CI; seeding again keeps a run already built, TSK-242): `history-many-1` (about 48,000 events, payloads of 512 bytes), `history-heavy-1` (about 46 MiB in about 1,700 events, payloads of 40 KiB), `history-follow-1` (running: 20,000 events, then an activity every 2 s, continued as new at 30,000) |
| docker | `docker-host`: Docker in Docker with sshd; the Engine's TCP API (TSK-116) | 2222 (users `lab` with keys, `labpw` with a password, `nofwd` with the keys but no socket forwarding); 2376 TLS with client certificates (CA, client and a refused `stranger` certificate in `.generated/docker-tcp/`, names `localhost` and `127.0.0.1`), 2375 without TLS; a copy of the socket at `.generated/docker-socket/docker.sock` (Linux only: a Unix socket does not cross Docker Desktop's file sharing); `docker.routes.internal:2376` on `routes-internal` | Compose project `shop` (two services), container `stopped`, TTY container `tty`, volume `lab-cache`, network `lab-net` |
| langgraph | `langgraph`: `langgraph dev` (in-memory) with the sample graph | 2024 | graph `agent` (fake model, tool node, conditional edge, subgraph, interrupt, store, a context schema with `user_id` required: TSK-94), assistants `agent` and `agent-strict`, a thread with history |
| idp | `dex`: Dex v2.46.1 over TLS with its own CA (`.generated/idp/ca.pem`), in-memory storage (TSK-136) | 5556 | issuer `https://localhost:5556/dex`; client `mightyconsole` (secret in `.generated/idp/client-secret`; redirect URIs for `https://mc.test`, `https://localhost:17443` and `https://localhost:7443`); users alice (`mc-admins`, `ops`), bob and dan (`mc-viewers`), carol (no group), passwords in `credentials.json` |
| routes | `routes-squid` (squid: HTTP CONNECT, Basic auth, CONNECT to port 25 refused), `routes-socks` (Dante SOCKS5, user and password), `routes-jump1` and `routes-jump2` (OpenSSH jump hosts: users `lab` with the lab's keys and `nofwd` that may not forward; jump2 only on the internal network; host keys made at start), and on the network `routes-internal` (`internal: true`, nothing published) `routes-echo` and `routes-nats` (TSK-115, net-route), and `routes-registry`, the kafka profile's Schema Registry over TLS (TSK-298; it answers while that profile is up); `routes-api`, the API client's stand-in on both networks (TSK-264: the captured Swagger UI pages of `tools/labtools/api_pages`, a spec that moves between version 1 and 2 with `POST /_lab/version`) | 3128 plain, 3129 TLS (CA in `.generated/routes/ca.pem`, name `localhost`), 1080, 2223 (jump1), 8090 and 8091 (the stand-in; `api.routes.internal` from the jump hosts) | targets reached only through a proxy or a jump host: `echo.routes.internal:7` (says `HELLO routes-echo`, then echoes), `echo.routes.internal:8080` (an HTTP page), `nats.routes.internal:4222` (TLS for that name only, CA in `.generated/routes/nats-ca.pem`, TSK-118), `registry.routes.internal:8081` (the same, `registry-ca.pem`); logins in `credentials.json` under `routes`; the proxies reach each other as `routes-squid:3128` and `routes-socks:1080`, the jump hosts are `jump1.routes.internal:22` and `jump2.routes.internal:22` there (`credentials.json` under `routes.jumps`); `cargo test -p net-route --features lab-tests --test lab` and `cargo test -p mightyconsole-server --features lab-tests --test integration api_lab` run against it |
| db | `db`: PostgreSQL 17 with PostGIS 3.5 and `pg_stat_statements` (DOC-33, TSK-315); also on `routes-internal` as `db.routes.internal:5432`, behind the jump hosts | 15432 | database `lab`: schema `shop` (customers, products, orders, order items with primary and foreign keys, view `order_totals`), schema `analytics` (`events`, 1,000,000 rows), schema `geo` (`places`, points in SRID 4326; `parcels`, polygons in 3857); logins `lab_ro` (read only) and `lab_rw` (read and write), passwords in `credentials.json` under `db`; TLS from a CA of its own (`.generated/db/ca.pem`, names `localhost`, `127.0.0.1` and `db.routes.internal`), plain connections too |

Tests never write into the seeded data (no publish, delete or purge there): several assert its
exact counts, and the lab is not reseeded between runs. A test that writes creates its own stream,
topic or bucket and removes it.

Credentials, keys and certificates are generated at `lab up` into `.generated/` (git-ignored),
with an index in `.generated/credentials.json`; integration tests read them from there. Images
are pinned by digest in `compose.yaml` and listed in `images.lock`; the three built images pin
their base by digest and their Python packages by hash. `lab images save` writes them to one
tarball for an offline machine; the images k3s and the Docker host pull inside (busybox, k3s's
own system images) are not in it yet.

The Confluent Schema Registry (Confluent Community License) and `langgraph dev` (langgraph-api,
Elastic License 2.0) run here only, pulled or installed by the developer, never redistributed.
`lab langgraph-offline` shows the LangGraph server starts and serves a run on a network without
egress and with no licence key.

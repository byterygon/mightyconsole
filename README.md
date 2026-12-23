# Mightyconsole

**One web console for the systems engineers run: NATS, Kafka with Schema Registry, Kubernetes,
Temporal, Docker, LangGraph, PostgreSQL and HTTP APIs.** It is a single self-hosted server with the web UI built in, made
for air-gapped and self-hosted networks: it never downloads anything, sends no telemetry and
connects only to the systems you add.

![Kafka: the last 500 records of a topic, filtered, with one record open](docs/images/kafka-messages.webp)

Mightyconsole is for engineers and operators who look after these systems day to day, often on
networks with no internet access, and want one place with sign-in, roles and an audit log instead
of many different web UIs and CLIs.

This repository is the Byterygon platform: Mightyconsole, and the open-source libraries it is built
on.

## What works today

Version 0.2.0 has eight tools. Each one talks to your own servers directly; nothing in between.

| Tool | What you can do |
| --- | --- |
| **NATS** | Subscribe and publish (with request-reply); JetStream streams and consumers (create, edit, purge, browse messages, follow live); Key-Value with history; Object Store uploads and downloads; services; a Monitor of streams and consumers with dead letters |
| **Kafka** and **Schema Registry** | Brokers and configs; topics (create, delete, partitions, configs); read messages from an offset, a time or the last n, or follow live; produce; consumer groups with lag and a previewed offset reset; registry subjects, versions and compatibility checks |
| **Kubernetes** | Add a cluster from a kubeconfig; browse every kind, custom resources included, in live lists; YAML with a dry-run diff before apply; scale, restart, delete; pod logs and a terminal; Top from the Metrics API; a map of a namespace from Ingresses to Nodes |
| **Temporal** | Workflows with visibility queries; a workflow's Timeline, history, input and result, pending activities; signal, query, cancel, terminate, reset; schedules; task queues and workers; codec servers and payloads kept on S3 |
| **Docker** | A Docker host over a local socket, TCP (with or without TLS) or SSH, with no agent on the host; containers grouped by Compose project; logs, stats, a terminal and a read-only file browser; images, volumes, networks; Compose Down |
| **LangGraph** | Any LangGraph (Agent) Server: assistants and their graphs; threads; runs streamed beside the graph, stopped at interrupts and resumed; state and checkpoint history with time travel; the store |
| **Databases** (PostgreSQL) | The schema tree; query tabs with streamed results and a typed confirmation before a destructive statement; exports (Parquet and Arrow too); charts, column profiles and pivots; an ER diagram, EXPLAIN plans and a compare of two schemas; PostGIS results and whole tables on a map; a performance view with sessions, locks and top statements |
| **API client** | HTTP APIs from an OpenAPI file: requests, environments and secrets kept on the server, saved samples, and what changed when the file is read again |

Shared by every tool:

- **Messages, decoded**: JSON, Avro, Protobuf, JSON Schema, MessagePack and CBOR, from your own
  schema files or a Confluent-compatible schema registry; a filter bar with jq.
- **Everyone signs in**: built-in accounts with optional TOTP, or your identity provider (OIDC).
- **Roles** per tool and risk (read, write, destroy, and a tool's own extras such as a terminal);
  dangerous actions ask you to type the name of what you destroy.
- **Connection profiles on the server**, personal or shared; secrets encrypted with the server's
  key and never shown again once saved.
- **Audit**: every sign-in, write, destroy and sensitive read in a hash-chained log you can verify.
- **Routes**: reach a host through an HTTP or SOCKS5 proxy or a chain of SSH jump hosts; a
  Kafka or NATS connection's Schema Registry goes the same way.
- English and Vietnamese.

**Planned**: a desktop build.

<table>
  <tr>
    <td><img src="docs/images/k8s-map.webp" alt="Kubernetes: the map of a namespace, from Ingresses through Services and workloads to Nodes"></td>
    <td><img src="docs/images/docker-containers.webp" alt="Docker: containers grouped by Compose project"></td>
  </tr>
  <tr>
    <td><img src="docs/images/temporal-timeline.webp" alt="Temporal: a workflow's Timeline"></td>
    <td><img src="docs/images/langgraph-graph.webp" alt="LangGraph: an assistant's graph"></td>
  </tr>
</table>

The screenshots are of Mightyconsole 0.1.0 against this repository's test lab (sample data only).

## Quick start

### With Docker

```sh
docker run -d --name mightyconsole -p 127.0.0.1:7443:7443 \
  -v mightyconsole-data:/data ghcr.io/byterygon/mightyconsole:0.1.0
docker cp mightyconsole:/data/admin-password - | tar -xO   # the first administrator's password
```

Open **https://localhost:7443/** and sign in as `admin` with that password; you choose a new one
first. The server made a self-signed certificate on its first start, so the browser warns once:
`docker logs mightyconsole` prints the certificate's SHA-256 fingerprint to compare before you
accept it. The image is for `linux/amd64` and `linux/arm64`.

Keep the `127.0.0.1:` in `-p`: it keeps the server on your machine until you give it a real
certificate (see [Security](#security)).

### On a machine with no network

Move the image on a file:

```sh
docker save ghcr.io/byterygon/mightyconsole:0.1.0 | gzip > mightyconsole-image.tar.gz   # on a connected machine
docker load -i mightyconsole-image.tar.gz                                                  # on the offline one
```

then run it as above. Or use the single-file builds attached to each release on the
[Releases page](https://github.com/byterygon/mightyconsole/releases) (Linux x64 and arm64, macOS,
Windows; check them against `SHA256SUMS`). The server is one file with the UI built in:

```sh
./mightyconsole-server            # https://localhost:7443/
./mightyconsole-server --help     # every option
```

The builds are not code-signed: on macOS run `xattr -d com.apple.quarantine mightyconsole-server`
once; on Windows choose **More info**, then **Run anyway**. The data (accounts, profiles, the key
that encrypts their secrets, the audit log) is in the OS data directory, or `--data DIR`. The
release's own [README](apps/mightyconsole/release/README.md) covers it all: sign-in, where things
live, backups, key rotation.

## Security

- **Keep it on `127.0.0.1`** (the default) until you trust everyone who can reach the port, and
  give it a real certificate (`--tls-cert`, `--tls-key`) before you expose it.
- **Sign-up is open by default**: anyone who reaches the sign-in page can make an account, which
  starts as a `member` with personal profiles only. On a wider network set `signup = "off"` under
  `[auth]` in `DATA/config.toml`, or sign in through your identity provider.
- **The server refuses to start in an unsafe configuration** and lists every reason;
  `mightyconsole-server config check` runs the same checks without starting.
- **Outbound connections**: the server never connects to link-local or cloud metadata addresses;
  `[outbound] allow` and `deny` narrow what profiles may reach.
- **The data directory is the keys to the server**: whoever can write it can reset the
  administrator. Losing every copy of the secret key loses the stored secrets.
- **The audit log** is hash-chained; `mightyconsole-server audit verify` checks it.

Details: "Run it securely" in the [release README](apps/mightyconsole/release/README.md#run-it-securely).

## Build from source

You need Rust (the version in `rust-toolchain.toml`), Node.js 24 or later and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm --filter @byterygon/mightyconsole build                 # the UI, into apps/mightyconsole/ui/dist
cargo run -p mightyconsole-server -- --ui apps/mightyconsole/ui/dist
```

The test lab starts every system Mightyconsole talks to on your machine, with sample data (Docker
with Compose needed):

```sh
pnpm --filter @byterygon/mightyconsole lab up kafka          # or: lab up (every tool)
pnpm --filter @byterygon/mightyconsole lab down
```

See [`apps/mightyconsole/README.md`](apps/mightyconsole/README.md) for development, and
[`apps/mightyconsole/lab/README.md`](apps/mightyconsole/lab/README.md) for the lab.

## Repository layout

| Path | What | Licence |
| --- | --- | --- |
| `apps/mightyconsole` | Mightyconsole: the server (Rust), the web UI (React), the test lab, the release, the acceptance checks | AGPL-3.0-only |
| `crates/` | Rust libraries: the Ambidex RPC engine and its transports, security types, the hash-chained audit log, the message codecs, network routes through proxies and SSH, the plugin host and database drivers | MIT OR Apache-2.0 |
| `packages/` | TypeScript: the Ambidex client, design tokens, the UI components (on Base UI), the Arrow data grid, lint rules, an MCP server for the UI kit, the Theme Studio | MIT OR Apache-2.0 |
| `docs/` | Design mockups and notes for contributors | |

## Licences

- The products in `apps/` are licensed under the **GNU Affero General Public License v3.0 only**
  (each has its own `LICENSE`, for example [`apps/mightyconsole/LICENSE`](apps/mightyconsole/LICENSE)).
- The libraries in `crates/` and `packages/` are licensed under **MIT or Apache-2.0**, at your
  option ([`LICENSE-MIT`](LICENSE-MIT), [`LICENSE-APACHE`](LICENSE-APACHE)). They never depend on
  the AGPL code; CI checks it.
- Every `Cargo.toml` and `package.json` names its licence. A release lists the third-party code it
  contains in `THIRD-PARTY-NOTICES.txt`.
- The test lab runs the Confluent Schema Registry (Confluent Community License) and
  `langgraph dev` (Elastic License 2.0) on your machine only; they are pulled by you and never
  redistributed.

## Contributing

Issues and pull requests are welcome. Before you open a pull request:

```sh
node scripts/pre-pr.mjs          # what CI runs for your change: format, lint, tests, build, licences
```

- Keep a library in `crates/` or `packages/` free of any dependency on `apps/`.
- UI is built on [Base UI](https://base-ui.com/) and the design tokens in `packages/design-tokens`,
  never on raw colours or sizes; `packages/lint` checks it.
- Generated files (the RPC clients, the tokens, the UI kit's copies) are committed and checked for
  drift: regenerate them with the command the failing check prints.
- Mightyconsole must work with no internet: no runtime downloads, fonts or scripts from a CDN.

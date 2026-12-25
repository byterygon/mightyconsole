# The engine scripts run in

`engine.wasm` is QuickJS-NG 0.19.0 and `guest.c`, compiled to WebAssembly. The server's
`script-worker` process runs it with wasmi (`src/core/script.rs`; DOC-39 §3 says why).

| File | What |
| --- | --- |
| `vendor/quickjs-amalgam-0.19.0.zip` | the engine's source, as published on its [release page](https://github.com/quickjs-ng/quickjs/releases/tag/v0.19.0); sha256 `755a7a2f1c432402e31d7b7e903be09ce30d73a3be6ed4c9f219e1c0621946c7` |
| `guest.c` | runs one script; the four functions the module may call |
| `wasi_stubs.c` | answers the C library's system calls inside the module |
| `engine.wasm` | built by `build.sh`, committed |
| `licenses/` | for the third-party notices: QuickJS-NG, and the C library the module contains |

## Changing it

1. Unpack [wasi-sdk 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35) for your system.
2. `WASI_SDK=/path/to/wasi-sdk-35 sh build.sh`
3. `cargo build -p mightyconsole-server && cargo test -p mightyconsole-server --lib core::script`

Commit `engine.wasm` with the change. The CI job "Script engine" builds it again and fails when the
bytes differ. For a new QuickJS-NG, first read its
[security advisories](https://github.com/quickjs-ng/quickjs/security/advisories), then replace the
zip, its name in `build.sh`, the version in `scripts/third-party-notices.mjs` and the table above.

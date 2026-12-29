# Mockups

Design mockups, kept in git so they outlive the chat sessions and accounts that drew them (TSK-185).
Each mockup is a folder of plain parts that rebuild the page exactly as it was published or
approved; `build.mjs` puts them back together.

```sh
node docs/mockups/build.mjs           # writes docs/mockups/dist/ (git-ignored)
node docs/mockups/build.mjs --check   # rebuilds in memory, compares with the recorded sha256
```

Open `docs/mockups/dist/<product>/<id>/index.html` in a browser, or
`docs/mockups/dist/mightyconsole/index.html` for every Mightyconsole mockup on one page. Nothing
here is built or tested by CI (`docs/mockups/**` is in `NO_TARGETS` of
`scripts/affected-rules.mjs`); run `--check` yourself after a change.

## Mightyconsole

| Folder | What | Task, spec | Status | Frame links |
| --- | --- | --- | --- | --- |
| `mightyconsole/shell-and-tools` | Navigation, layout, Temporal, LangGraph, NATS, decoding, Docker, routing, connection routes and SSH hosts, Choices (sections 1 to 11) | TSK-91, TSK-114; DOC-21, DOC-23 §10 | Approved 2026-11-25 (artifact v20) | `?solo=<id>&theme=&density=&app=` |
| `mightyconsole/security` | Sign-in, account menu, refusals, destroy, Users and roles, audit log, secrets, profiles | TSK-135; DOC-25 | Approved 2026-11-23 (v2) | anchors `#h1s` … `#hq` |
| `mightyconsole/tab-groups` | Tabs grouped by tool, preview tabs, the tree that follows the tab | TSK-111; DOC-21 §3.2.1 | Approved 2026-11-23; superseded by `browser-tabs` (TSK-194) except the tree that follows the tab | anchors `#h-strip` … `#h-choices` |
| `mightyconsole/browser-tabs` | Browser-style tabs: one flat strip, Open in new tab everywhere, Duplicate, the New tab page, a tab set per browser window | TSK-194; DOC-21 §3.2.1, Open question 68 | Approved 2026-11-30 (artifact v4) | anchors `#f-strip` … `#choices` |
| `mightyconsole/workspaces` | Workspaces: sidebar sections and folders, workspace settings, access by assignment, Users and roles (Groups, Workspaces), moving owners | TSK-168; DOC-27 | Approved 2026-12-01 (PR #288, d8cf40f) | `?solo=<id>&theme=&density=` |
| `mightyconsole/workspaces-model` | The workspace model explained (Vietnamese): roles, assignments, who does what, why it is safe | TSK-168; DOC-27 | Approved 2026-12-01 with the mockup | anchors `#s-formula` … `#s-q` |
| `mightyconsole/nats-monitor` | The NATS monitor: Monitor tab (KPI strip, tree grid, sparklines), Health rules, Events, Dead letters, Deliver again, states; English and Vietnamese | TSK-187; DOC-28 §3.2, 3.5 to 3.8 | Approved 2026-12-02 (PR #302); `dl-create` redrawn by TSK-283 (DOC-28 Open question 28: the subjects an editable list); the KPI strip, the Consumer page's header, the dates and the dropped headers redrawn by TSK-284 (Open questions 25 and 27, TSK-226, TSK-282) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/connection-tree` | The connection tree that replaces routes: Settings → Network as the editor, Reached from in every form, the Docker unix socket, impact check, command confirmation, refusals, migration | TSK-210; DOC-29 | Approved 2026-12-04 (PR #332) | `?solo=<id>&theme=&density=` |
| `mightyconsole/kubernetes` | Kubernetes: the profile sheet with contexts, the tree, live resource lists, the object tab (Overview, YAML, Events), dry run, diff and apply, scale, restart, delete, logs, the terminal, secrets, roles and states; English and Vietnamese | TSK-82; DOC-21 §8, Open questions 70 to 88 | Approved 2026-12-06 (PR #333) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/docker-compose` | Docker: stats of every running container for the host and for one Compose project, Compose up, down and clean up, when Up is not offered, roles and states; English and Vietnamese | TSK-216, TSK-274; DOC-21 §10, Open questions 114 to 120, 154 | Approved 2026-12-09 (PR #375); Up's command amended by TSK-274 (Open question 154 (a), (b)) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/api-client` | API client: adding a Swagger link, the endpoint tree, the request editor with my values, the response viewer, what changed after a sync, samples and links, environment colours and protected sends, login requests, the secret detector, the set-up list, the drift report, the M1 essentials (folders, auth types, cookies, history, timeline, assertions, snippets, import and export), roles and states; English and Vietnamese | TSK-229; DOC-30 §3.14, §3.16, §3.17, Open questions 41 to 48 | Approved 2026-12-09 (PR #395) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/temporal-timeline-errors` | Temporal Timeline failures: marks on the bars, the summary line, the hover card, the Failures list in the pane, the count with previous and next, Only failures; every failure kind, a history partly loaded, many failures close together; English and Vietnamese | TSK-221; DOC-21 §9.3, Open questions 128 to 134 | Approved 2026-12-09 (PR #388) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/nats-consumer` | The NATS consumer's Info view and the stream's Consumers list: a one-line health from the Monitor's rules, one big bar of its messages with its numbers under it, one name per number with hints from a lab check, a bar correct for filtered consumers, the last hour; English and Vietnamese | TSK-226; DOC-21 §6.3, Open questions 135 to 139; DOC-28 §3.5 | Approved 2026-12-09 (PR #393) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/nats-operations` | NATS operations before they are built: pause and resume a consumer, edit it keeping its place, publish to a stream with its ack, delete one message, TTLs, the stream's hidden settings, priority groups, cluster stepdown and peer remove, KV and Object bucket edit, seal, links, metadata, watch; each with permission, refusal and result, from a lab check; English and Vietnamese | TSK-263 (for TSK-252 to 259, 261); DOC-21 §6.7, Open questions 140 to 145, 148 to 150 | Approved 2026-12-09 (PR #394) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/nats-2-12-2-14` | NATS 2.12 and 2.14 before they are built: the stream form's switches with the version each needs, a counter stream's totals, Add and Publish with an increment, start a subject again from 0, message schedules at a time (2.12) and repeating (2.14) with cancel, atomic batch publish, consumer reset and its refusal on older servers; from a lab check on 2.12.15 and 2.14.10; English and Vietnamese | TSK-260; DOC-21 §6.8, Open questions 156 to 163 | Approved 2026-12-10 (PR #415) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/landing` | The landing page: one console, offline; six tools, what every tool shares, for teams, offline, a build-from-source quick start, View on GitHub; desktop and phone widths, light and dark, English and Vietnamese | TSK-239 (follow-up TSK-271: domain, hosting, trademark) | Approved 2026-12-10 (PR #403) | `?solo=desktop\|phone&theme=&lang=en\|vi` |
| `mightyconsole/databases` | Databases (DBee v0.1 in Mightyconsole): the connection sheet with TLS and write-only secrets, the schema tree with auto refresh, the query tab with the statement's risk, the result as a snapshot, the cell viewer, export of Read statements, the typed confirmation, READ ONLY sessions, errors and states; English and Vietnamese | TSK-314; DOC-33 | In review (links the live default tokens until approval) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/databases-v02` | Databases v0.2: entries under an open connection, the ER diagram with its list, EXPLAIN plans as a tree, table and JSON, schema compare with snapshots on the server, charts, column profiles and pivots over the loaded rows, Parquet and Arrow exports and Open in a BI tool, results and whole tables on a map over an offline basemap, the map source as a profile, the performance view with cancel and terminate by typed PID, states and narrow frames; English and Vietnamese. Uses the v0.1 mockup's parts in place | TSK-65; DOC-19, DOC-33 §5.4, §7, §8, Open questions 39 to 55 | In review (links the live default tokens until approval) | `?solo=<id>&theme=&density=&lang=en\|vi` |
| `mightyconsole/nats-info-tables` | NATS within the guidelines' limits: a stream's Info as summary cards, meters and lists with its settings on a Configuration tab, Streams and buckets at 6 columns, the Monitor and a stream's Consumers wide and narrow, Watch as a tab in Key-Value and Object Store, empty states; English and Vietnamese | TSK-345; guidelines §4.3, §4.4, §4.10 to §4.12 | Approved 2026-12-22 (PR #522) | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |
| `mightyconsole/combined.json` | The all-in-one page: shell-and-tools with the other three as sections 12 to 14, each in its own iframe | TSK-185 | Artifact v21 with section 14 now the workspaces round (TSK-168, not republished) | |
| `mightyconsole/docker-guidelines` | Docker within the guidelines: Containers at five columns with bulk actions in the header, every container state in one cell, a page for an image, a volume and a network with a volume's driver options hidden until shown, subnets on one line, the Host with cards and tabs, a container's Overview with health and Terminal in one place each, lists of thousands of rows, colours in a project's merged logs; English and Vietnamese | TSK-371; guidelines §2.1, §4.3, §4.4, §4.10, §4.11; DOC-21 | Approved 2026-12-24 by an agent review that Uy Son delegated | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |
| `mightyconsole/api-request` | API client: the request screen in two rows with the environment in the URL, the response below or beside, params and headers as rows or text, forms with several files, request settings and docs, response formats, HTML preview, history and compare, the tree's menus, search, multi-select and trash, the API's page; English and Vietnamese. Uses the parts of `api-client` in place | TSK-385; DOC-30 | Approved 2026-12-24 (PR #566) | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |
| `mightyconsole/api-scripts` | API client: scripts before and after a request with the rules between them, on a request, a folder and the API; imported scripts that wait to be turned on; tests, the console, and what a script may not do; setting up a run with a data file, a run in progress, finished, ended early and one request of it; the runs of an API; the contract run and its coverage; English and Vietnamese. Uses the parts of `api-request` and `api-client` in place | TSK-403; DOC-39 | Approved 2026-12-25 (PR #581) | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |
| `mightyconsole/api-auth` | API client: the Auth tab with the API's methods and mine, adding one of fifteen kinds; OAuth 2 in the browser and on another device, the state of a token, login requests; variables in one table, types, an environment that builds on another, questions at send; vaults and references to them; certificates per host, PFX files, the HTTP version; `.env` and `netrc` imports; English and Vietnamese. Uses the parts of `api-scripts`, `api-request` and `api-client` in place | TSK-410; DOC-40 | Approved 2026-12-27 (PR #593) | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |
| `mightyconsole/api-protocols` | API client: the New menu with every kind of request; an event stream and its message list, reconnecting, the limit and the list of open connections; GraphQL with completion, builder, docs, schema versions and subscriptions; WSDL import and SOAP; WebSocket and Socket.IO with saved messages; gRPC methods, streams, metadata, reflection and `.proto` files; English and Vietnamese. Uses the parts of `api-auth`, `api-scripts`, `api-request`, `api-client`, `nats-monitor` and `kubernetes` in place | TSK-421; DOC-41 | Approved 2026-12-29 (PR #602) | `?solo=<id>&size=1280\|1920&theme=&density=&lang=en\|vi` |

## Byterygon UI

| Folder | What | Task, spec | Status | Frame links |
| --- | --- | --- | --- | --- |
| `byterygon-ui/theme-studio` | Theme Studio for a person who is not a designer: looks drawn as they are, a basic panel in everyday words, eight whole sample screens (light and dark, before and after), undo and reset, the design rules beside the controls and as marks on the samples, one readable check with its fix, Advanced with today's features, taking a theme away, a proposal for Mightyconsole; four Vietnamese frames. The frames run the real token engine, bundled as `script/00-engine.js` by `generate/generate.mjs`; `generate/check-rules.mjs` checks each rule against the guidelines | TSK-339; DOC-17 §5 | Approved 2026-12-22 (PR #527) | `?solo=<id>&theme=&density=` |
| `byterygon-ui/site` | The Byterygon UI site: one offline place with Components (all 86 in the list; whole pages for Button, Table, Dialog and SqlEditor, the first three with the real component live), Themes (the Theme Studio), Blocks (its eight sample screens) and Rules (the guidelines, with right and wrong drawn), one search and one chosen theme; two Vietnamese frames. Texts, code and components are generated by `generate/generate.mjs`; reads the parts of `theme-studio` in place | TSK-356 (for TSK-357, TSK-358); DOC-17 | Approved 2026-12-22 (PR #528); its `sha256` also follows `theme-studio` | `?solo=<id>&theme=&density=` |

Each folder's `mockup.json` holds the same facts, the artifact it was published as, and the order of
its parts.

## A mockup's folder

| File | Holds |
| --- | --- |
| `mockup.json` | id, title, tasks, specs, status, approval, artifact, frame-link scheme, `fonts`, `sha256`, `parts` |
| `head.html` | The document start and `<title>` |
| `fonts.css` | `@font-face` rules; `@@FONT:<name>@@` is filled with the base64 of `packages/design-tokens/fonts` when `fonts` is `inline` |
| `tokens.snapshot.css` | The design tokens the mockup was approved with (see below) |
| `page.css` | The review sheet and the frames' styles |
| `icons.svg.html` | The SVG sprite of Fluent icons and tool marks (one long line) |
| `body.html` | The sheet: intro, controls, sections, notes and decisions |
| `script/NN-*.js` | The script, one file per section of it; `*.json.js` are icon path data. They are pieces of one script, not modules |
| `tail.html` | The document end |

`fonts`: `inline` (base64 in the page), `files` (copied next to the page as `fonts/`), `none`
(installed fonts). No font is stored here; all come from `packages/design-tokens/fonts`.

## Rules

- **Approved mockups are records.** Change one only to fix it; the change shows up as a new
  `sha256`, which goes into its `mockup.json` in the same commit, with the reason in the PR.
- **Tokens.** An approved mockup keeps `tokens.snapshot.css`, the tokens it was approved with
  (shell-and-tools differs from today's `generated/default` in four table values). A new mockup
  links `packages/design-tokens/generated/default/tokens.css` instead of copying it. A part may be a
  path outside the folder, as `browser-tabs` does: `../../../../packages/design-tokens/generated/default/tokens.css`;
  its `sha256` then changes with the tokens until it is approved and the snapshot taken.
- **Example data only.** Hosts, people, keys and fingerprints are made up (`*.example`, `*.corp`,
  `•••`); nothing that a secret scanner would mistake for a real secret.
- **Publishing.** An artifact is a view of a build: publish `dist/<product>/<id>/index.html` (with
  its `fonts/` when there are any). A Notion task cites the folder here first, the artifact second.
- **A new mockup** gets its own folder with `mockup.json`; it may be a single part. Run the build
  once, then record the `sha256` it reports.

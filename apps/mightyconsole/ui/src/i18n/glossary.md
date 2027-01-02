# Mightyconsole glossary: English → Tiếng Việt

DOC-26 §3.13. Draft of TSK-171 batch 1, for Uy Son's review (OQ 6, OQ 7). Every area's conversion
uses it. A term that is not here is added in the same pull request.

Tone: short and neutral. No pronoun where the sentence works without one, "bạn" where it needs one.
Sentence case, as in English. Keyboard keys are written as printed (Ctrl, Shift, Enter, ⌘).

## Stay English inside Vietnamese sentences

These are the targets' own nouns, as their docs and CLIs use them.

- Kafka: record, topic, partition, offset, key, header, consumer, group, broker, controller, bootstrap server, leader, rack, cluster, host, API, SASL, consume, commit, consumer group, member, lag, coordinator, client id, member id, metadata, compatibility, mode, references
- NATS: message, subject, stream, consumer, bucket, entry, revision, sequence, core NATS, JetStream, KV, Key-Value,
  Object Store, object, chunk, digest, mirror, source, publish, request, reply, queue group, service, endpoint,
  ack, purge, put, watch, replay, pull, push, durable, dead letter, retention, discard, rollup, direct get, deny delete,
  deny purge, counter, counter stream, increment, republish, lame duck, NKey seed, domain, cluster, leader, metadata, backoff, TTL, RTT, schema registry, mapping
- Docker: container, image, volume, network, compose, project, service, repository, tag, driver, entrypoint, label, mount,
  Engine, dangling, Force, prune, pull, build, exec, cgroups, named pipe
- Kubernetes: context, namespace
- Temporal: workflow, activity, schedule, namespace, task queue, worker, history, event, run, signal, timer, marker, update,
  memo, search attribute, workflow task, codec server, External Storage, Parent close policy, backoff, replay, stack trace, poll, poller,
  heartbeat, backfill, cron, jitter, spec, identity, build, start to close, schedule to close, schedule to start, execution
- LangGraph: assistant, thread, run, checkpoint, state, interrupt, subgraph, Store, namespace, key,
  stream mode, multitask, xray, JSON Schema draft, API key
- Schemas: schema registry, wire format, descriptor set, magic byte, message index, compatibility, mode
- Data: payload, codec, schema, JSON, Avro, Protobuf, MessagePack, CBOR, Hex, Base64, jq
- Connections: token, secret, fingerprint, host key, route, hop, TLS, SSH, proxy, SSH host, host, passphrase, keepalive, ssh-agent
- Brands and tool names: Mightyconsole, Echo, Ping, NATS, Kafka, Docker, Temporal, LangGraph
- Databases (DOC-33 OQ 28): SQL, PostgreSQL, engine, schema, view, index, NULL, SQLSTATE, autocommit, commit, rollback, lock, PID, deadlock, vacuum, analyze, bloat, replica, replication, transaction, extension, the session states (active, idle, idle in transaction), CSV, TSV, JSON Lines, Hex, Base64
- The UI's own: tab
- API client (DOC-30 OQ 48): request, response, endpoint, spec, header, body, params, cookie, scheme, security scheme, definition, OpenAPI, Swagger UI, WSDL, binding, operation, XML schema, SOAPAction, GraphQL, gRPC, query, mutation, subscription, introspection, SDL, document, WebSocket, subprotocol, message, websocat; text from the spec and text people wrote stay as written
- Access (TSK-168): tenant, IdP (as in "quản trị viên tenant", "nhóm IdP")
- Support ids: correlation id

## Translated

| English | Tiếng Việt |
| --- | --- |
| account | tài khoản |
| apply | áp dụng |
| assert | kiểm tra |
| assigned (to a workspace) | được gán |
| assignment (who, role, where in a workspace) | phân quyền |
| auto | tự động |
| base URL | URL gốc |
| bytes | byte |
| cancel | huỷ |
| change log | nhật ký thay đổi |
| clean up | dọn dẹp |
| clear (a list) | xoá |
| close | đóng |
| Composer | Trình soạn |
| connect / disconnect | kết nối / ngắt kết nối |
| copy / copied | sao chép / đã sao chép |
| detail (pane) | chi tiết |
| drift report | báo cáo lệch spec |
| edit | sửa |
| environment (API client) | môi trường |
| export | xuất |
| favourites | yêu thích |
| folder (a person's, in the sidebar) | thư mục |
| field (of a record) | trường |
| filter | bộ lọc |
| greeting | lời chào |
| group (of people) | nhóm |
| identity provider | nhà cung cấp danh tính |
| language | ngôn ngữ |
| live | trực tiếp |
| loading | đang tải |
| local group / IdP group | nhóm cục bộ / nhóm IdP |
| mapping (a group to a role) | ánh xạ |
| member (of a group) | thành viên |
| metadata | siêu dữ liệu |
| owner (of a connection) | chủ sở hữu |
| personal / shared (owners) | cá nhân / dùng chung |
| pause / resume | tạm dừng / tiếp tục |
| port (network) | cổng |
| private key | khoá riêng |
| profile (connection) | hồ sơ |
| protected (environment) | được bảo vệ |
| Reached from (the connection tree) | Truy cập từ |
| sample (API client) | request mẫu |
| user name (to log in) | tên đăng nhập |
| variable (API client) | biến |
| shared (variable, value) | chung |
| login (to a vault) | đăng nhập |
| vault | vault |
| reference (to a vault's value) | tham chiếu |
| sealed (vault) | bị niêm phong |
| write-only (a secret) | chỉ ghi |
| query | truy vấn |
| refresh | làm mới |
| remove (someone from a list) | gỡ |
| reset | đặt lại |
| retry | thử lại |
| role | vai trò |
| run (a program) | chạy |
| send | gửi |
| server (Mightyconsole's) | máy chủ |
| settings | cài đặt |
| sign in / sign out | đăng nhập / đăng xuất |
| snippet | đoạn mẫu |
| start / restart / stop | bắt đầu / bắt đầu lại / dừng |
| target (the system a profile connects to) | hệ thống đích |
| template | mẫu |
| tenant administrator | quản trị viên tenant |
| text | văn bản |
| validate | kiểm tra |
| value | giá trị |
| workspace | không gian làm việc |
| workspace admin | quản trị viên không gian làm việc |
| browse | duyệt |
| breadcrumb | đường dẫn điều hướng |
| chart / graph (nodes and edges) / legend | biểu đồ / đồ thị / chú giải |
| command palette | bảng lệnh |
| dismiss (a message) | đóng |
| editor (code, jq, JSON) | trình chỉnh sửa (the Composer stays "Trình soạn") |
| encoding | mã hoá |
| file | tệp |
| log | nhật ký |
| node / edge (of a graph) | nút / cạnh |
| notification | thông báo |
| pagination | phân trang |
| sidebar | thanh bên |
| status: success / danger / warning / neutral | thành công / lỗi / cảnh báo / bình thường |
| terminal | cửa sổ dòng lệnh |
| zoom / fit | thu phóng / vừa khung |
| bookmark | đánh dấu |
| stats (of a container) | số liệu |
| processes | tiến trình |
| health check | kiểm tra sức khoẻ |
| healthy / unhealthy / starting (a container's health) | khoẻ / không khoẻ / đang kiểm tra |
| environment variable | biến môi trường |
| mountpoint | điểm gắn |
| layers (of an image) | số lớp (a count), lớp |
| scope (of a volume or a network) | phạm vi |
| attachable (network) | cho gắn thêm |
| driver options | tuỳ chọn driver |
| reclaimable (disk) | thu hồi được |
| unused | không dùng |
| follow (a stream) | theo dõi |
| stream (an API's events or lines; a NATS stream stays "stream") | luồng |
| replica | bản sao (a count in a sentence); Replica elsewhere |
| subscribe | đăng ký |
| upload / download | tải lên / tải xuống |
| Monitor (NATS, DOC-28) | Giám sát |
| health rules | quy tắc tình trạng |
| health status: OK / warning / critical | ổn / cảnh báo / nghiêm trọng |
| problems only | chỉ hiện vấn đề |
| inflow (messages per second) | lượng vào |
| time to drain | thời gian xử lý hết |
| deliver again | gửi lại |
| backup (a copy kept before a change) | sao lưu / bản sao lưu |
| diagnostics | chẩn đoán |
| discard (changes) | bỏ (thay đổi) |
| duplicate (a profile) | nhân bản |
| import (profiles) | nhập |
| keep both / replace / skip (an import's choice) | giữ cả hai / thay thế / bỏ qua |
| licence | giấy phép |
| trust (a host key) | tin cậy |
| built-in (account, role) | tích hợp |
| member / viewer / operator / admin (built-in roles) | thành viên / người xem / người vận hành / quản trị viên |
| audit log | nhật ký kiểm toán |
| risk: read / write / destroy | rủi ro: đọc / ghi / phá huỷ |
| outcome: allowed / refused / failed | kết quả: được phép / bị từ chối / thất bại |
| chain (of the audit log) | chuỗi băm |
| digest / hash | mã băm |
| checkpoint (of the audit log) | điểm kiểm |
| sensitive read | lượt đọc nhạy cảm |
| entry (of the audit log) | mục |
| setup link | liên kết thiết lập |
| turn on / turn off (an account) | bật / tắt |
| unlock | mở khoá |
| compile (a schema) | biên dịch |
| decode | giải mã |
| detection (of a codec) | tự nhận dạng |
| import root | gốc import |
| pattern (of a subject) | mẫu khớp |
| wildcard | ký tự đại diện |
| timeline | dòng thời gian |
| relations (between workflows) | quan hệ |
| parent / child workflow | workflow cha / workflow con |
| pending | đang chờ |
| attempt | lần (thử) |
| terminate | chấm dứt |
| fire (a timer) | kích hoạt |
| saved query | truy vấn đã lưu |
| result | kết quả |
| fold / unfold (rows) | gập / mở nhóm |
| completed / failed / canceled / timed out | hoàn thành / thất bại / đã huỷ / hết thời gian |
| continue as new | tiếp tục thành run mới |
| resume (a run, LangGraph) | tiếp tục |
| fork / branch (of a thread's history) | rẽ nhánh / nhánh |
| config / context (of an assistant or run) | cấu hình / ngữ cảnh |
| input / output | đầu vào / đầu ra |
| model (of a language model) | mô hình |
| standalone activity | activity độc lập |
| trigger (a schedule) | kích hoạt ngay |
| unpause | tiếp tục |
| overlap (policy) | chồng lấn (chính sách chồng lấn) |
| catch-up window | cửa sổ chạy bù |
| retry policy | chính sách thử lại |
| timeout | thời gian chờ |
| retention | thời gian lưu giữ |
| idle (a worker) | nhàn rỗi |
| database (DOC-33 OQ 28) | cơ sở dữ liệu |
| Databases (the tool) | Cơ sở dữ liệu |
| table | bảng |
| column | cột |
| row | hàng |
| statement | câu lệnh |
| snapshot | ảnh chụp |
| read only | chỉ đọc |
| Read / Write / Destructive (a statement's risk) | Đọc / Ghi / Phá huỷ |
| row limit | giới hạn hàng |
| diagram | sơ đồ |
| compare (two schemas) | so sánh |
| difference | khác biệt |
| constraint | ràng buộc |
| foreign key | khoá ngoại |
| relation (between tables) | quan hệ |
| performance | hiệu năng |
| session (of a database) | phiên |
| deprecated (GraphQL, OpenAPI) | không nên dùng nữa |
| builder (of a GraphQL query) | Trình dựng |
| binary (a message of bytes) | nhị phân |
| close code | mã đóng |
| connect again (a WebSocket) | kết nối lại |
| saved message | message đã lưu |

graphql's own validation messages stay in English in every language: the package has no translations.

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
  deny purge, republish, lame duck, NKey seed, domain, cluster, leader, metadata, backoff, TTL, RTT, schema registry, mapping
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
- The UI's own: tab
- API client (DOC-30 OQ 48): request, response, endpoint, spec, header, body, params, cookie, scheme, security scheme, definition, OpenAPI, Swagger UI; text from the spec and text people wrote stay as written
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
| attempt | lần (thử) |
| audit log | nhật ký kiểm toán |
| auto | tự động |
| backup (a copy kept before a change) | sao lưu / bản sao lưu |
| base URL | URL gốc |
| bookmark | đánh dấu |
| breadcrumb | đường dẫn điều hướng |
| browse | duyệt |
| built-in (account, role) | tích hợp |
| bytes | byte |
| cancel | huỷ |
| catch-up window | cửa sổ chạy bù |
| chain (of the audit log) | chuỗi băm |
| change log | nhật ký thay đổi |
| chart / graph (nodes and edges) / legend | biểu đồ / đồ thị / chú giải |
| checkpoint (of the audit log) | điểm kiểm |
| clean up | dọn dẹp |
| clear (a list) | xoá |
| close | đóng |
| command palette | bảng lệnh |
| compile (a schema) | biên dịch |
| completed / failed / canceled / timed out | hoàn thành / thất bại / đã huỷ / hết thời gian |
| Composer | Trình soạn |
| config / context (of an assistant or run) | cấu hình / ngữ cảnh |
| connect / disconnect | kết nối / ngắt kết nối |
| continue as new | tiếp tục thành run mới |
| copy / copied | sao chép / đã sao chép |
| decode | giải mã |
| deliver again | gửi lại |
| detail (pane) | chi tiết |
| detection (of a codec) | tự nhận dạng |
| diagnostics | chẩn đoán |
| digest / hash | mã băm |
| discard (changes) | bỏ (thay đổi) |
| dismiss (a message) | đóng |
| drift report | báo cáo lệch spec |
| duplicate (a profile) | nhân bản |
| edit | sửa |
| editor (code, jq, JSON) | trình chỉnh sửa (the Composer stays "Trình soạn") |
| encoding | mã hoá |
| entry (of the audit log) | mục |
| environment (API client) | môi trường |
| environment variable | biến môi trường |
| export | xuất |
| favourites | yêu thích |
| field (of a record) | trường |
| file | tệp |
| filter | bộ lọc |
| fire (a timer) | kích hoạt |
| fold / unfold (rows) | gập / mở nhóm |
| folder (a person's, in the sidebar) | thư mục |
| follow (a stream) | theo dõi |
| fork / branch (of a thread's history) | rẽ nhánh / nhánh |
| greeting | lời chào |
| group (of people) | nhóm |
| health check | kiểm tra sức khoẻ |
| health rules | quy tắc tình trạng |
| health status: OK / warning / critical | ổn / cảnh báo / nghiêm trọng |
| identity provider | nhà cung cấp danh tính |
| idle (a worker) | nhàn rỗi |
| import (profiles) | nhập |
| import root | gốc import |
| inflow (messages per second) | lượng vào |
| input / output | đầu vào / đầu ra |
| keep both / replace / skip (an import's choice) | giữ cả hai / thay thế / bỏ qua |
| language | ngôn ngữ |
| licence | giấy phép |
| live | trực tiếp |
| loading | đang tải |
| local group / IdP group | nhóm cục bộ / nhóm IdP |
| log | nhật ký |
| mapping (a group to a role) | ánh xạ |
| member (of a group) | thành viên |
| member / viewer / operator / admin (built-in roles) | thành viên / người xem / người vận hành / quản trị viên |
| metadata | siêu dữ liệu |
| model (of a language model) | mô hình |
| Monitor (NATS, DOC-28) | Giám sát |
| mountpoint | điểm gắn |
| node / edge (of a graph) | nút / cạnh |
| notification | thông báo |
| outcome: allowed / refused / failed | kết quả: được phép / bị từ chối / thất bại |
| overlap (policy) | chồng lấn (chính sách chồng lấn) |
| owner (of a connection) | chủ sở hữu |
| pagination | phân trang |
| parent / child workflow | workflow cha / workflow con |
| pattern (of a subject) | mẫu khớp |
| pause / resume | tạm dừng / tiếp tục |
| pending | đang chờ |
| personal / shared (owners) | cá nhân / dùng chung |
| port (network) | cổng |
| private key | khoá riêng |
| problems only | chỉ hiện vấn đề |
| processes | tiến trình |
| profile (connection) | hồ sơ |
| protected (environment) | được bảo vệ |
| query | truy vấn |
| Reached from (the connection tree) | Truy cập từ |
| reclaimable (disk) | thu hồi được |
| refresh | làm mới |
| relations (between workflows) | quan hệ |
| remove (someone from a list) | gỡ |
| replica | bản sao (a count in a sentence); Replica elsewhere |
| reset | đặt lại |
| result | kết quả |
| resume (a run, LangGraph) | tiếp tục |
| retention | thời gian lưu giữ |
| retry policy | chính sách thử lại |
| retry | thử lại |
| risk: read / write / destroy | rủi ro: đọc / ghi / phá huỷ |
| role | vai trò |
| run (a program) | chạy |
| sample (API client) | request mẫu |
| saved query | truy vấn đã lưu |
| send | gửi |
| sensitive read | lượt đọc nhạy cảm |
| server (Mightyconsole's) | máy chủ |
| settings | cài đặt |
| setup link | liên kết thiết lập |
| sidebar | thanh bên |
| sign in / sign out | đăng nhập / đăng xuất |
| snippet | đoạn mẫu |
| standalone activity | activity độc lập |
| start / restart / stop | bắt đầu / bắt đầu lại / dừng |
| stats (of a container) | số liệu |
| status: success / danger / warning / neutral | thành công / lỗi / cảnh báo / bình thường |
| subscribe | đăng ký |
| target (the system a profile connects to) | hệ thống đích |
| template | mẫu |
| tenant administrator | quản trị viên tenant |
| terminal | cửa sổ dòng lệnh |
| terminate | chấm dứt |
| text | văn bản |
| time to drain | thời gian xử lý hết |
| timeline | dòng thời gian |
| timeout | thời gian chờ |
| trigger (a schedule) | kích hoạt ngay |
| trust (a host key) | tin cậy |
| turn on / turn off (an account) | bật / tắt |
| unlock | mở khoá |
| unpause | tiếp tục |
| unused | không dùng |
| upload / download | tải lên / tải xuống |
| user name (to log in) | tên đăng nhập |
| validate | kiểm tra |
| value | giá trị |
| variable (API client) | biến |
| wildcard | ký tự đại diện |
| workspace admin | quản trị viên không gian làm việc |
| workspace | không gian làm việc |
| write-only (a secret) | chỉ ghi |
| zoom / fit | thu phóng / vừa khung |

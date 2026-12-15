  // ---------- Data (examples, not anyone's real systems) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 0 },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", n: 0 },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure", n: 0 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 0 },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((t) => t.id === id);
  // Alice: admin on edge-nats (read, write, destroy). Bob: operator (read, write). Dan: viewer (read). Finn: nothing on edge-nats.
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    dan: { n: "Dan Okafor", i: "DO", e: "dan.okafor@example.org" },
    finn: { n: "Finn Nolan", i: "FN", e: "finn.nolan@example.org" },
  };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => vars[k]) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);
  const size = (x, unit, d = 1) => `${nf(x, d)} ${unit}`;

  // Health: ok, warn, crit. A row's status is its worst rule; a stream also shows its worst consumer as a dot.
  const RANK = { crit: 0, warn: 1, ok: 2 };
  // Sparkline series: 24 samples of the last hour (one every 150 s on the drawn scale).
  const series = (base, slope, wobble, seed) => Array.from({ length: 24 }, (_, i) => Math.max(0, base + slope * i + wobble * Math.sin(i * 1.7 + seed) + (wobble / 2) * Math.cos(i * 0.6 + seed * 2)));
  const C = (name, o) => ({ name, ...o });
  const STREAMS = [
    { name: "ORDERS", pin: true, sev: "warn", open: true, msgs: 1284507, bytes: [812, "MiB"], inflow: 412.6, spark: series(380, 2, 40, 1), limit: [82, "bytes", "old"], last: "0 s", rep: "3", subj: "orders.>",
      rules: [["warn", "Near a limit", "bytes 812 MiB of 1 GiB: 82% (warning at 80%, discard old)"]],
      cons: [
        C("billing", { sev: "crit", pending: 4812, pspark: series(2600, 95, 60, 2), ack: [10, 10], redel: 5, wait: 2, rate: 0, drain: "never", active: "2 s",
          rules: [["crit", "Ack pending saturated", "10 of 10 ack pending (max ack pending 10): delivery has stopped"], ["warn", "Backlog grows", "pending rose over the last 6 samples: 4,120 → 4,812"]] }),
        C("fraud-check", { sev: "warn", pending: 38, pspark: series(40, 0, 18, 3), ack: [12, 1000], redel: 41, wait: 1, rate: 35.2, drain: "1 s", active: "0 s", dead: 7,
          rules: [["warn", "Dead letters", "7 in the last hour"], ["warn", "Redeliveries", "41 in the last 5 min"]] }),
        C("shipping", { sev: "warn", pending: 9214, pspark: series(6200, 130, 120, 4), ack: [210, 1000], redel: 0, wait: 4, rate: 38.4, drain: "4 min", active: "1 s",
          rules: [["warn", "Backlog grows", "pending rose over the last 6 samples: 8,430 → 9,214"]] }),
        C("analytics", { sev: "ok", pending: 120400, pspark: series(98000, 950, 200, 5), ack: [0, 1000], redel: 0, wait: 0, rate: 0, drain: "paused", active: "38 min", paused: true, rules: [] }),
      ] },
    { name: "PAYMENTS", pin: true, sev: "ok", msgs: 611004, bytes: [880, "MiB"], inflow: 96.3, spark: series(95, 0, 9, 6), limit: [44, "age", "old"], last: "0 s", rep: "3", subj: "pay.>", cons: [C("ledger", { sev: "ok" }), C("receipts", { sev: "ok" })] },
    { name: "INVENTORY", sev: "crit", worst: "warn", msgs: 4802113, bytes: [1.9, "GiB"], inflow: 58.1, spark: series(54, 0.3, 8, 7), limit: [96, "messages", "new"], last: "1 s", rep: "3", subj: "stock.>",
      rules: [["crit", "Near a limit", "messages 4,802,113 of 5,000,000: 96% (critical at 95%)"]], cons: [C("restock", { sev: "warn" }), C("search-index", { sev: "ok" }), C("reports", { sev: "ok" })] },
    { name: "AUDIT_MIRROR", sev: "warn", msgs: 2210380, bytes: [1.2, "GiB"], inflow: 121.9, spark: series(118, 0, 14, 8), limit: [24, "bytes", "old"], last: "0 s", rep: "3", mirror: true,
      rules: [["warn", "Mirror or source behind", "mirror of AUDIT is 4,210 messages behind (warning over 1,000)"]], cons: [] },
    { name: "NOTIFY", sev: "warn", msgs: 18220, bytes: [9.1, "MiB"], inflow: 0, spark: series(3, -0.13, 0.6, 9), limit: [4, "age", "old"], last: "22 min", rep: "1",
      rules: [["warn", "No new message for a while", "last message 22 min ago (quiet after 15 min)"]], cons: [C("mailer", { sev: "ok" })] },
    { name: "SHIPMENTS", sev: "warn", msgs: 425003, bytes: [212, "MiB"], inflow: 14.8, spark: series(14, 0.05, 3, 10), limit: [85, "messages", "new"], last: "0 s", rep: "3",
      rules: [["warn", "Near a limit", "messages 425,003 of 500,000: 85% with discard new (critical at 90%)"]], cons: [C("tracker", { sev: "ok" })] },
    { name: "DEAD_LETTERS", sev: "ok", capture: true, msgs: 64, bytes: [41, "KiB"], inflow: 0.1, spark: series(0.1, 0, 0.08, 11), limit: [1, "bytes", "old"], last: "3 min", rep: "3", cons: [] },
    { name: "EVENTS", sev: "ok", msgs: 9120044, bytes: [3.1, "GiB"], inflow: 1240.2, spark: series(1200, 0, 110, 12), limit: [61, "age", "old"], last: "0 s", rep: "3", cons: [C("ingest", { sev: "ok" }), C("archive", { sev: "ok" })] },
    { name: "SESSIONS_LOG", sev: "ok", msgs: 77310, bytes: [38, "MiB"], inflow: 6.2, spark: series(6, 0, 1.5, 13), limit: [12, "bytes", "old"], last: "0 s", rep: "1", cons: [C("cleanup", { sev: "ok" })] },
    { name: "TELEMETRY", sev: "ok", msgs: 330912, bytes: [120, "MiB"], inflow: 220.4, spark: series(210, 0, 30, 14), limit: [33, "age", "old"], last: "0 s", rep: "1", mem: true, cons: [] },
  ];
  // Backing streams, shown only with the switch (isBackingStream in the tree).
  const BACKING = [
    { name: "KV_config", sev: "ok", backing: "KV", msgs: 42, bytes: [12, "KiB"], inflow: 0, spark: series(0.02, 0, 0.02, 15), limit: [0, "", ""], last: "2 min", rep: "3", cons: [] },
    { name: "OBJ_reports", sev: "ok", backing: "Object Store", msgs: 2470, bytes: [308, "MiB"], inflow: 0, spark: series(0.01, 0, 0.01, 16), limit: [3, "bytes", "old"], last: "today", rep: "3", cons: [] },
  ];
  const sevOf = (s) => [s.sev, ...(s.cons ?? []).map((c) => c.sev)];
  const worstCons = (s) => (s.worst ?? (s.cons ?? []).map((c) => c.sev).sort((a, b) => RANK[a] - RANK[b])[0]) || "ok";
  const COUNT = { streams: STREAMS.length, consumers: STREAMS.reduce((n, s) => n + s.cons.length, 0), warn: STREAMS.flatMap(sevOf).filter((x) => x === "warn").length, crit: STREAMS.flatMap(sevOf).filter((x) => x === "crit").length };

  // Advisories, newest first (3.6).
  const EVENTS = [
    ["10:44:02", "maxdeliver", "ORDERS", "fraud-check", "seq 2,286,412 · 5 deliveries", "dead"],
    ["10:43:57", "nak", "ORDERS", "billing", "seq 2,286,377 · NAK, delivery 3", "msg"],
    ["10:43:41", "terminated", "ORDERS", "fraud-check", "seq 2,286,355 · -TERM: \"card country not allowed\"", "dead"],
    ["10:42:10", "maxdeliver", "ORDERS", "fraud-check", "seq 2,286,301 · 5 deliveries", "dead"],
    ["10:40:33", "leader", "INVENTORY", "", "leader nats-1 (was nats-3)", "stream"],
    ["10:38:05", "quorum", "AUDIT_MIRROR", "", "quorum lost: 1 of 3 replicas answered", "stream"],
    ["10:36:44", "ccreated", "ORDERS", "shipping-retry", "pull · durable · filter orders.shipped", "consumer"],
    ["10:31:12", "cupdated", "PAYMENTS", "ledger", "max ack pending 500 → 1,000", "consumer"],
    ["10:29:58", "cdeleted", "ORDERS", "tmp-7Hq2", "ephemeral, inactive for 5 min", ""],
    ["10:20:03", "snapshot", "EVENTS", "", "snapshot finished · 3.1 GiB", "stream"],
  ];
  const EV_KIND = {
    maxdeliver: ["error-circle", "bad", "Max deliveries"], terminated: ["dismiss-circle", "bad", "Terminated"], nak: ["arrow-reset", "warn", "NAK"],
    leader: ["star", "info", "Leader elected"], quorum: ["warning", "bad", "Quorum lost"], ccreated: ["add-circle", "info", "Consumer created"],
    cupdated: ["edit", "info", "Consumer updated"], cdeleted: ["delete", "neu", "Consumer deleted"], snapshot: ["save", "info", "Snapshot"],
  };

  // Dead letters of ORDERS > fraud-check (3.7): seq, subject, advisory time, deliveries, reason, state.
  const DEAD = [
    [2286412, "orders.paid", "2 Dec 2026, 10:44:02", 5, "max", "in", true],
    [2286355, "orders.paid", "2 Dec 2026, 10:43:41", 2, "term", "in", true],
    [2286301, "orders.created", "2 Dec 2026, 10:42:10", 5, "max", "in"],
    [2285990, "orders.paid", "2 Dec 2026, 10:31:47", 5, "max", "delivered", false, 2286903],
    [2285112, "orders.paid", "2 Dec 2026, 10:02:19", 5, "max", "in"],
    [2281774, "orders.created", "2 Dec 2026, 09:51:05", 5, "max", "gone"],
    [2280101, "orders.paid", "2 Dec 2026, 09:47:30", 5, "max", "gone"],
  ];

  // Vietnamese for the main frames (DOC-26; glossary: NATS nouns stay English). Missing keys fall back to English.
  const VI = {
    // shell
    "Search commands": "Tìm lệnh", "Collapse the tool list": "Thu gọn danh sách công cụ", "Expand the tool list": "Mở rộng danh sách công cụ", Settings: "Cài đặt", Help: "Trợ giúp",
    Connected: "Đã kết nối", Light: "Sáng", Dark: "Tối", Comfortable: "Thoải mái", Compact: "Gọn", "NATS connections": "Kết nối NATS", Filter: "Bộ lọc", Import: "Nhập", "Add connection": "Thêm kết nối",
    "{n} connections · {c} connected": "{n} kết nối · {c} đã kết nối", Monitor: "Giám sát", Server: "Server", Subjects: "Subject", Streams: "Stream", "Key-Value": "Key-Value", "Object Store": "Object Store", Services: "Service",
    // monitor head
    "Updated {t}": "Cập nhật {t}", "2 s": "2 giây", "Pause…": "Tạm dừng…", "Edit…": "Sửa…", "Reset position…": "Đặt lại vị trí…", "Delete…": "Xoá…", "Schema": "Schema",
    "Monitor · {c}": "Giám sát · {c}", "Live · every {s}": "Trực tiếp · mỗi {s}", "Paused": "Đã tạm dừng", "{c} · updated {time} · all consumers asked every 6th tick, next in {s}": "{c} · cập nhật lúc {time} · hỏi mọi consumer mỗi 6 lượt, lượt tới sau {s}",
    "Every {s}": "Mỗi {s}", "10 s": "10 giây", "5 s": "5 giây", "30 s": "30 giây", "1 min": "1 phút", Pause: "Tạm dừng", Resume: "Tiếp tục", "More": "Thêm",
    "Source": "Nguồn", "JetStream API": "JetStream API", "JSZ via system account": "JSZ qua tài khoản hệ thống",
    "Where the numbers come from. JetStream API: account info and stream and consumer lists, asked by Mightyconsole's server. JSZ: one request on $SYS when the profile has a system account.": "Số liệu lấy từ đâu. JetStream API: thông tin tài khoản và danh sách stream, consumer do máy chủ Mightyconsole hỏi. JSZ: một yêu cầu trên $SYS khi hồ sơ có tài khoản hệ thống.",
    "Slow server · {n} ticks skipped": "Server chậm · bỏ qua {n} lượt", "Refresh interval": "Chu kỳ làm mới", "Never under 5 s. A hidden tab stops asking.": "Không dưới 5 giây. Tab bị ẩn thì ngừng hỏi.",
    // KPI
    "Consumers": "Consumer", "Messages": "Message", "Storage": "Lưu trữ", "Memory": "Bộ nhớ", "Warnings": "Cảnh báo", "Critical": "Nghiêm trọng",
    "{n} hidden: KV and Object Store": "{n} ẩn: KV và Object Store", "in {n} streams": "trong {n} stream", "of {x}": "trên {x}", "Show only these": "Chỉ hiện các dòng này", "rows": "dòng",
    // view tabs and bar
    "Events": "Sự kiện", "Filter streams and consumers": "Lọc stream và consumer", "Problems only": "Chỉ hiện vấn đề", "Show KV and Object Store streams": "Hiện stream của KV và Object Store",
    // grid
    "Status": "Trạng thái", "Stream": "Stream", "Consumer": "Consumer", "Bytes": "Byte", "Inflow": "Lượng vào", "msg/s": "msg/s", "Highest limit": "Giới hạn cao nhất", "Last message": "Message cuối", "Replicas": "Replica",
    "Pending": "Đang chờ", "Ack pending": "Chờ ack", "Redelivered": "Giao lại", "Waiting pulls": "Pull đang chờ", "Ack rate": "Tốc độ ack", "Time to drain": "Thời gian xử lý hết", "Last active": "Hoạt động cuối",
    "OK": "Ổn", "Warning": "Cảnh báo", "worst consumer: {s}": "consumer tệ nhất: {s}", "never at this rate": "không hết với tốc độ này", "paused": "tạm dừng", "Paused until 12:00": "Tạm dừng đến 12:00",
    "{n} dead letters": "{n} dead letter", "dead-letter stream": "stream dead letter", "mirror": "mirror", "memory": "bộ nhớ", "no limit": "không giới hạn", "discard new": "discard new", "bytes": "byte", "messages": "message", "age": "tuổi",
    "{a} ago": "{a} trước", "today": "hôm nay", "Pinned": "Đã ghim", "Pin": "Ghim", "Unpin": "Bỏ ghim", "Health rules": "Quy tắc tình trạng", "Open stream": "Mở stream", "Open consumer": "Mở consumer",
    "+{n} hidden by the filter": "+{n} bị ẩn do bộ lọc", "Stopped": "Đã dừng", "Disconnected": "Đã ngắt kết nối", "Delivered 2 of 4 messages again": "Đã gửi lại 2 trên 4 message",
    "Pinned first, then by status, then by name": "Đã ghim trước, rồi theo trạng thái, rồi theo tên",
    "{n} streams · {c} consumers · {h} KV and Object Store streams hidden": "{n} stream · {c} consumer · ẩn {h} stream của KV và Object Store",
    "{n} streams": "{n} stream", "{n} streams · {c} consumers": "{n} stream · {c} consumer", "{n} of {m} rows have a problem": "{n} trên {m} dòng có vấn đề", "Consumers of {s}": "Consumer của {s}", "{n} consumers, all OK": "{n} consumer, đều ổn",
    // tooltip
    "Status: {s}": "Trạng thái: {s}", "Also": "Ngoài ra", "Thresholds: profile defaults": "Ngưỡng: mặc định của hồ sơ", "Thresholds: changed for {s}": "Ngưỡng: đã đổi cho {s}",
    "Ack pending saturated": "Chờ ack đã đầy", "Backlog grows": "Tồn đọng tăng", "Near a limit": "Gần giới hạn", "Dead letters": "Dead letter", "Redeliveries": "Giao lại",
    "No new message for a while": "Lâu không có message mới", "Mirror or source behind": "Mirror hoặc source bị chậm", "Replicas behind": "Replica bị chậm", "Idle with work": "Còn việc nhưng không hoạt động",
    "10 of 10 ack pending (max ack pending 10): delivery has stopped": "10 trên 10 chờ ack (max ack pending 10): đã ngừng giao",
    "pending rose over the last 6 samples: 4,120 → 4,812": "đang chờ tăng qua 6 mẫu gần nhất: 4.120 → 4.812",
    // health rules sheet
    "Health rules · {s}": "Quy tắc tình trạng · {s}", "Kept on the profile {p}, shared by everyone who uses it. An empty field uses the profile default.": "Lưu trong hồ sơ {p}, dùng chung cho mọi người dùng hồ sơ. Ô để trống thì dùng mặc định của hồ sơ.",
    "Rules for the stream": "Quy tắc cho stream", "Rules for its consumers": "Quy tắc cho consumer của stream", "Rule": "Quy tắc", "On": "Bật", "Critical at": "Nghiêm trọng khi", "Warning at": "Cảnh báo khi", "Default": "Mặc định",
    "changed": "đã đổi", "off": "tắt", "Reset to the default": "Đặt lại mặc định", "Reset {s} to the defaults": "Đặt lại {s} về mặc định", Cancel: "Huỷ", Save: "Lưu", Close: "Đóng",
    "a replica behind or not current": "một replica chậm hoặc chưa cập nhật", "a replica offline, or no leader": "một replica ngoại tuyến, hoặc không có leader",
    "quiet after": "im lặng sau", "lag over": "chậm hơn", "or active over": "hoặc hoạt động cách đây hơn", "pending rose over": "đang chờ tăng qua", "samples": "mẫu", "time to drain over": "thời gian xử lý hết hơn",
    "of max ack pending": "của max ack pending", "= max ack pending": "= max ack pending", "any in the last": "có trong", "rate rising over": "tốc độ tăng qua", "any in the last hour": "có trong một giờ qua",
    "pending above 0 and last active over": "đang chờ trên 0 và hoạt động cách đây hơn", "Warn when paused": "Cảnh báo khi tạm dừng", "shown, no warning": "hiện ra, không cảnh báo",
    "with discard new": "với discard new", "Kept for streams that no longer exist": "Giữ lại cho stream không còn tồn tại", "{n} changed rules": "{n} quy tắc đã đổi", Delete: "Xoá",
    "Saving changes the profile {p}, as editing it does.": "Lưu là thay đổi hồ sơ {p}, như khi sửa hồ sơ.",
    "Read only: changing thresholds needs the right to edit the profile {p}.": "Chỉ đọc: đổi ngưỡng cần quyền sửa hồ sơ {p}.",
    "Who may change thresholds is DOC-28 OQ 3. Drawn: whoever may edit the profile.": "Ai được đổi ngưỡng là DOC-28 OQ 3. Bản vẽ: người được sửa hồ sơ.",
    // events
    "All kinds": "Mọi loại", "All streams": "Mọi stream", "All consumers": "Mọi consumer", "Time": "Thời điểm", "Kind": "Loại", "Detail": "Chi tiết",
    "Max deliveries": "Quá số lần giao", "Terminated": "Bị kết thúc", "NAK": "NAK", "Leader elected": "Bầu leader", "Quorum lost": "Mất quorum", "Consumer created": "Tạo consumer", "Consumer updated": "Sửa consumer", "Consumer deleted": "Xoá consumer", "Snapshot": "Snapshot",
    "Open": "Mở", "Show dead letters": "Xem dead letter", "Show message": "Xem message",
    "{n} events in the last hour · kept one hour, at most 10,000 · from $JS.EVENT.ADVISORY.>": "{n} sự kiện trong một giờ qua · giữ một giờ, tối đa 10.000 · từ $JS.EVENT.ADVISORY.>",
    "Filter events": "Lọc sự kiện",
    "This account may not subscribe to advisories": "Tài khoản này không được đăng ký nhận advisory",
    "The NATS server refused the subscription to $JS.EVENT.ADVISORY.> for the profile's user. Streams and Dead letters from a dead-letter stream still work.": "Server NATS từ chối đăng ký $JS.EVENT.ADVISORY.> cho user của hồ sơ. Stream và dead letter từ stream dead letter vẫn dùng được.",
    "Copy the subject": "Sao chép subject",
    // consumer tab, dead letters
    "Info": "Thông tin", Refresh: "Làm mới", "Consumer of {s} · filter {f} · ack explicit · ack wait 30 s · max deliver 5": "Consumer của {s} · lọc {f} · ack explicit · ack wait 30 giây · max deliver 5",
    "Deliver again…": "Gửi lại…", "Dismiss": "Bỏ qua", "Create a dead-letter stream…": "Tạo stream dead letter…", "Sequence": "Sequence", "Subject": "Subject", "Advisory at": "Advisory lúc", "Deliveries": "Số lần giao", "Reason": "Lý do", "In the stream": "Trong stream",
    "max deliveries": "quá số lần giao", "terminated": "bị kết thúc", "still in the stream": "còn trong stream", "no longer in the stream": "không còn trong stream", "delivered again as {n}": "đã gửi lại thành {n}",
    "{n} selected": "đã chọn {n}", "From {s} (dead-letter stream) and the advisories the Monitor saw in the last hour": "Từ {s} (stream dead letter) và advisory mà Giám sát đã thấy trong một giờ qua",
    "Only advisories seen in the last hour": "Chỉ có advisory trong một giờ qua",
    "Without a dead-letter stream, the list holds only what the Monitor saw while it was open, for one hour. A dead-letter stream keeps them whether Mightyconsole is open or not.": "Không có stream dead letter thì danh sách chỉ có những gì Giám sát thấy lúc đang mở, trong một giờ. Stream dead letter giữ chúng dù Mightyconsole có mở hay không.",
    "No dead letters in the last hour": "Không có dead letter trong một giờ qua", "fraud-check gave up on no message that is known here.": "Không biết message nào mà fraud-check đã bỏ.",
    "Dismissing hides a row in this browser; the dead-letter stream is not changed.": "Bỏ qua chỉ ẩn dòng trong trình duyệt này; stream dead letter không đổi.",
    "Copy value": "Sao chép giá trị", "Value": "Giá trị", "Headers": "Header", "Raw": "Thô", "Metadata": "Siêu dữ liệu", "stored {t} · json": "lưu lúc {t} · json",
    // create stream
    "Create a dead-letter stream": "Tạo stream dead letter", "Keeps the advisories of messages that consumers gave up on, so the list lasts when nobody has the Monitor open.": "Giữ advisory của các message mà consumer đã bỏ, để danh sách còn khi không ai mở Giám sát.",
    "Name": "Tên", "Subjects": "Subject", "Each advisory names only a stream and a consumer. Prefilled for this stream; narrow it to one consumer or add others.": "Mỗi advisory chỉ nêu một stream và một consumer. Đã điền sẵn cho stream này; thu hẹp về một consumer hoặc thêm cái khác.", "Remove subject {n}": "Xoá subject {n}", "Only {c}": "Chỉ {c}", "Add a subject": "Thêm subject",
    "Max age": "Tuổi tối đa", "Max size": "Dung lượng tối đa", "File": "Tệp", "Limits": "Limits", "Retention": "Retention",
    "3: as ORDERS, the largest stream it serves": "3: như ORDERS, stream lớn nhất nó phục vụ", "Create stream": "Tạo stream",
    "A consumer's dead letters are read from every stream that takes its advisories, whatever its name.": "Dead letter của một consumer được đọc từ mọi stream nhận advisory của nó, dù tên là gì.",
    // deliver again
    "Deliver {n} messages again": "Gửi lại {n} message", "Mightyconsole publishes a copy of each message: NATS cannot deliver a given sequence again.": "Mightyconsole publish một bản sao của từng message: NATS không giao lại được một sequence cho trước.",
    "Original subject": "Subject gốc", "Another subject": "Subject khác", "e.g. a retry subject only the failing consumer reads": "ví dụ subject thử lại mà chỉ consumer bị lỗi đọc",
    "billing and analytics also match orders.paid: they will receive these messages too.": "billing và analytics cũng khớp orders.paid: chúng cũng sẽ nhận các message này.",
    "Keep Nats-Msg-Id": "Giữ Nats-Msg-Id", "Off: inside the 2 min duplicate window the copy would be ignored.": "Tắt: trong cửa sổ chống trùng 2 phút, bản sao sẽ bị bỏ qua.",
    "Added to each copy: Mightyconsole-Redelivered-From, Mightyconsole-Redelivered-At. Every other Nats-* header is dropped.": "Thêm vào mỗi bản sao: Mightyconsole-Redelivered-From, Mightyconsole-Redelivered-At. Bỏ mọi header Nats-* khác.",
    "Copies are published in sequence order and get new sequences at the end of ORDERS.": "Bản sao được publish theo thứ tự sequence và nhận sequence mới ở cuối ORDERS.",
    "Delete the originals after delivery": "Xoá bản gốc sau khi gửi", "Each original is deleted after its copy's ack. Asks you to confirm.": "Mỗi bản gốc bị xoá sau khi bản sao được ack. Sẽ hỏi bạn xác nhận.",
    "Deliver 2 messages": "Gửi 2 message", "Deliver and delete…": "Gửi và xoá…", "Recorded in the audit log: stream, sequences, subject; never the payloads.": "Ghi vào nhật ký kiểm toán: stream, sequence, subject; không bao giờ ghi payload.",
    "Needs nats.destroy on edge-nats. Your role there, operator, reads and writes but does not delete.": "Cần nats.destroy trên edge-nats. Vai trò của bạn ở đó, operator, đọc và ghi nhưng không xoá.",
    // confirm
    "Delete 2 original messages from ORDERS on edge-nats?": "Xoá 2 message gốc khỏi ORDERS trên edge-nats?", "What happens": "Điều sẽ xảy ra",
    "After each copy is acked, the original is deleted from ORDERS on all 3 replicas: sequences 2,286,412 and 2,286,355. A copy that fails keeps its original. This cannot be undone.": "Sau khi từng bản sao được ack, bản gốc bị xoá khỏi ORDERS trên cả 3 replica: sequence 2.286.412 và 2.286.355. Bản sao nào lỗi thì giữ bản gốc. Không hoàn tác được.",
    "Type {s} to confirm": "Gõ {s} để xác nhận", "Exactly as shown, capitals included. The server checks it too.": "Đúng như hiển thị, kể cả chữ hoa. Máy chủ cũng kiểm tra.",
    "Deliver and delete 2": "Gửi và xoá 2", "Recorded as {u} · expires at 10:46:30": "Ghi nhận là {u} · hết hạn lúc 10:46:30", "Tool": "Công cụ", "Profile": "Hồ sơ", "Account": "Tài khoản", "Deletes": "Xoá",
    // result
    "Delivered 3 of 4 messages again": "Đã gửi lại 3 trên 4 message", "delivered as {n}": "đã gửi thành {n}", "skipped: no longer in the stream": "bỏ qua: không còn trong stream", "failed": "thất bại",
    "no JetStream ack within 5 s; the original is kept": "không có ack của JetStream trong 5 giây; giữ bản gốc", "Try the failed one again": "Thử lại message thất bại",
    "Copies went to orders.paid on ORDERS. The Dead letters view marks the delivered rows.": "Bản sao đã tới orders.paid trên ORDERS. Màn hình Dead letter đánh dấu các dòng đã gửi.",
    // states
    "Collecting the first snapshot": "Đang lấy ảnh chụp đầu tiên", "Asking edge-nats for its streams and consumers. Rates and sparklines start after the second tick.": "Đang hỏi edge-nats danh sách stream và consumer. Tốc độ và biểu đồ nhỏ có từ lượt thứ hai.",
    "No streams on edge-nats yet": "edge-nats chưa có stream nào", "Streams and their consumers appear here as soon as one exists.": "Stream và consumer của nó hiện ở đây ngay khi có.", "New stream…": "Stream mới…",
    "The Monitor stopped": "Giám sát đã dừng", "edge-nats is disconnected: the connection to nats-2.edge.example:4222 was closed by the server.": "edge-nats đã ngắt kết nối: server nats-2.edge.example:4222 đóng kết nối.",
    "History restarts from nothing when the Monitor starts again.": "Lịch sử bắt đầu lại từ đầu khi Giám sát chạy lại.", "Retry": "Thử lại", "Copy details": "Sao chép chi tiết",
    "You may not read edge-nats": "Bạn không được đọc edge-nats", "The Monitor needs nats.read on this connection. Nobody gave you a role on it.": "Giám sát cần nats.read trên kết nối này. Chưa ai cấp vai trò cho bạn ở đó.", "Copy access request": "Sao chép yêu cầu quyền",
    "Needs nats.write on edge-nats. Your role there, viewer, only reads.": "Cần nats.write trên edge-nats. Vai trò của bạn ở đó, viewer, chỉ đọc.",
  };

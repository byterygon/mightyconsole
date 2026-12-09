  // ---------- Data (made-up examples: *.example hosts, no real API, person or key) ----------
  // The rail: the six tools, and the seventh, API client (DOC-30 OQ 18), in a new group (OQ 41).
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging" },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging" },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure" },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure" },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents" },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents" },
    { id: "api", label: "API client", fl: "send", cat: "APIs" },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents", "APIs"];
  const byId = (id) => TOOLS.find((x) => x.id === id);
  // Roles in workspace Payments (DOC-27): Alice admin there (edits the API), Carol operator (api.read, api.write), Bob viewer (api.read).
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    carol: { n: "Carol Diaz", i: "CD", e: "carol.diaz@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    finn: { n: "Finn Nolan", i: "FN", e: "finn.nolan@example.org" },
  };
  const ROLE = { alice: "admin", carol: "operator", bob: "viewer", finn: "no role" };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    // Durations given as values ("4 min") are translated too.
    const dur = (v) => (LANG === "vi" && typeof v === "string" ? v.replace(/^(\d+) (min|h|days|months)$/, (_, n, u) => `${n} ${{ min: "phút", h: "giờ", days: "ngày", months: "tháng" }[u]}`) : v);
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => dur(vars[k])) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);

  // The API: a profile of tool api in workspace Payments, from a springdoc Swagger UI page.
  const API = "payments-api";
  const WS = "Payments";
  const LINK = "https://payments.staging.example/swagger-ui/index.html";
  const SPEC_URL = "https://payments.staging.example/v3/api-docs";
  // Environments: id, name, base URL, colour (DOC-30 3.17.2), protected.
  const ENVS = [
    { id: "dev", name: "dev", base: "https://payments.dev.example/api", tone: "ok" },
    { id: "staging", name: "staging", base: "https://payments.staging.example/api", tone: "warn" },
    { id: "prod", name: "production", base: "https://payments.example.org/api", tone: "bad", prot: true },
  ];
  const env = (id) => ENVS.find((e) => e.id === id);

  // The spec's endpoints by tag: [method, path, summary, operationId, flags]. flags: d deprecated, n new in v8, m moved, g gone in v8, c changed in v8.
  const TAGS = [
    ["accounts", [["GET", "/accounts", "List accounts", "listAccounts"], ["POST", "/accounts", "Open an account", "createAccount"], ["GET", "/accounts/{accountId}", "Get an account", "getAccount"], ["PATCH", "/accounts/{accountId}", "Update an account", "updateAccount"], ["DELETE", "/accounts/{accountId}", "Close an account", "closeAccount", "g"]]],
    ["payments", [["GET", "/payments", "List payments", "listPayments", "c"], ["POST", "/payments", "Create a payment", "createPayment", "c"], ["GET", "/payments/{paymentId}", "Get a payment", "getPayment"], ["POST", "/payments/{paymentId}/capture", "Capture a payment", "capturePayment"], ["POST", "/payments/{paymentId}/cancel", "Cancel a payment", "cancelPayment", "d"], ["GET", "/payments/{paymentId}/events", "List a payment's events", "listPaymentEvents", "n"]]],
    ["refunds", [["POST", "/refunds", "Refund a payment", "createRefund"], ["GET", "/refunds/{refundId}", "Get a refund", "getRefund"]]],
    ["users", [["GET", "/users", "List users", "listUsers"], ["GET", "/users/{id}", "Get a user", "getUser", "m"], ["PUT", "/users/{id}", "Replace a user", "replaceUser"], ["DELETE", "/users/{id}", "Delete a user", "deleteUser"]]],
    ["payouts", [["GET", "/payouts", "List payouts", "listPayouts", "n"], ["POST", "/payouts", "Create a payout", "createPayout", "n"]]],
    ["auth", [["POST", "/auth/login", "Log in", "login"], ["POST", "/auth/refresh", "Refresh a token", "refreshToken"]]],
  ];
  // Carol's requests: [endpoint key or method+path, name, default].
  const MINE = {
    "POST /payments": ["Card payment, 10 EUR", "Bank transfer, 250 EUR"],
    "GET /payments/{}": ["Last payment"],
    "GET /users/{}": ["Bob's user"],
  };
  // Not in the spec: kept with method and path.
  const NOT_IN_SPEC = [["GET", "/internal/health", "Health check"], ["POST", "/v1/charges", "Old charge"]];

  // The request most frames show: POST /payments, "Card payment, 10 EUR".
  const BODY = [
    "{",
    '  "amount": "10.00",',
    '  "currency": "EUR",',
    '  "accountId": "{{accountId}}",',
    '  "method": {',
    '    "type": "card",',
    '    "token": "{{cardToken}}"',
    "  },",
    '  "reference": "{{$uuid}}"',
    "}",
  ];
  const RESP = [
    "{",
    '  "id": "pay_8Kd2mQ",',
    '  "status": "pending",',
    '  "amount": "10.00",',
    '  "currency": "EUR",',
    '  "accountId": "acc_31F9",',
    '  "reference": "5f0c2b1e-9a4d-4c6b-8e21-7d3a0f9b6c44",',
    '  "createdAt": "2026-12-09T10:42:07Z",',
    '  "_links": {',
    '    "self": "/payments/pay_8Kd2mQ",',
    '    "capture": "/payments/pay_8Kd2mQ/capture"',
    "  }",
    "}",
  ];

  // ---------- Data (examples, not anyone's real systems) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 1 },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", n: 0 },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure", n: 1 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 0 },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((t) => t.id === id);
  // People. Alice: tenant administrator. Bob: workspace admin of payments, viewer in support. Carol, Erin: group payments-dev.
  // Dan: viewer everywhere in the tenant (reaches Shared only). Eve: workspace admin of support. Hana: maintainer in payments.
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    carol: { n: "Carol Diaz", i: "CD", e: "carol.diaz@example.org" },
    dan: { n: "Dan Okafor", i: "DO", e: "dan.okafor@example.org" },
    erin: { n: "Erin Chu", i: "EC", e: "erin.chu@example.org" },
    eve: { n: "Eve Larsen", i: "EL", e: "eve.larsen@example.org" },
    hana: { n: "Hana Sato", i: "HS", e: "hana.sato@example.org" },
  };
  // Groups of people: lists only. Local ones are kept by tenant administrators, IdP ones by the identity provider.
  const GROUPS = [
    { k: "payments-dev", kind: "local", members: ["carol", "erin"], roles: [], ws: "payments: viewer" },
    { k: "sre-oncall", kind: "idp", members: ["dan", "bob"], roles: [["operator", "on Shared · nats-staging"]], ws: "—" },
    { k: "ops", kind: "local", members: null, roles: [["admin", "everywhere", true]], ws: "—" },
  ];
  const WS = {
    payments: {
      name: "payments", admins: ["bob"], by: "Alice Martin", created: "28 Nov 2026",
      desc: "Payment streams and the Kafka cluster of the payments team.",
      conns: [
        ["nats", "nats-prod", "nats.pay.example:4222", "via-bastion-pay", "2 set"],
        ["nats", "nats-replay", "replay.pay.example:4222", "Direct", "1 set"],
        ["kafka", "kafka-eu", "kafka-1.pay.example:9093", "via-bastion-pay", "2 set"],
        ["docker", "pay-host", "SSH host bastion-pay", "—", "—"],
      ],
      hosts: [["bastion-pay", "bastion.pay.example:22", "deploy", "Key", "ED25519 · SHA256:q3Hv…T9kc", "Route via-bastion-pay, Docker pay-host"]],
      routes: [["via-bastion-pay", ["SSH bastion-pay"], "nats-prod (NATS), kafka-eu (Kafka)"]],
      access: [
        { who: "group", name: "payments-dev", kind: "local", sub: "2 people", role: "viewer", where: "Whole workspace", by: "Bob Nguyen" },
        { who: "carol", role: "operator", where: "kafka-eu", tool: "kafka", by: "Bob Nguyen" },
        { who: "hana", role: "maintainer", where: "Whole workspace", by: "Alice Martin", custom: true },
      ],
    },
    support: { name: "support", admins: ["eve"], conns: [["nats", "support-nats", "nats.support.example:4222", "Direct", "1 set"]], hosts: [], routes: [], access: [{ who: "bob", role: "viewer", where: "Whole workspace", by: "Eve Larsen" }] },
  };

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
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    carol: { n: "Carol Diaz", i: "CD", e: "carol.diaz@example.org" },
    dan: { n: "Dan Okafor", i: "DO", e: "dan.okafor@example.org" },
    eve: { n: "Eve Larsen", i: "EL", e: "eve.larsen@example.org" },
  };
  const G = {
    support: {
      name: "support", kind: "local", role: "viewer", admins: ["bob"], members: ["bob", "carol"],
      desc: "Customer support on call: order streams, ticket queues and the support tools host.",
      maps: [["viewer", "orders-prod (Kafka)", false], ["operator", "tickets-dev (NATS)", false]],
      conns: [
        ["nats", "support-nats", "nats.support.internal:4222", "via-support-bastion", "bob", "2 set"],
        ["nats", "support-nats-dr", "nats-dr.support.internal:4222", "Direct", "bob", "2 set"],
        ["nats", "orders-replay", "replay.support.internal:4222", "Direct", "bob", "1 set"],
        ["kafka", "orders-support", "kafka-1.support.internal:9093", "via-support-bastion", "bob", "2 set"],
        ["docker", "support-tools", "SSH host support-bastion", "—", "bob", "—"],
      ],
      hosts: [["support-bastion", "bastion.support.internal:22", "support-ops", "Key"]],
      routes: [["via-support-bastion", "SSH · support-bastion"]],
    },
    ops: {
      name: "platform-ops", kind: "idp", role: "operator", admins: ["dan"], members: ["dan", "bob", "carol"],
      desc: "Platform on call. Members come from the identity provider.",
      maps: [["operator", "everywhere", false]],
      conns: [["nats", "edge-nats-ops", "edge-nats.ops.internal:4222", "Direct", "dan", "1 set"], ["docker", "build-host", "SSH host ops-jump", "—", "dan", "—"]],
      hosts: [["ops-jump", "jump.ops.internal:22", "deploy", "Key"]], routes: [],
    },
  };


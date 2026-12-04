  // ---------- Data (examples, not anyone's real systems) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 1 },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure", n: 1 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((t) => t.id === id);
  const P = { bob: { n: "Bob Nguyen", i: "BN" } };

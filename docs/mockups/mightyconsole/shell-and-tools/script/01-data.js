  // ---------- Data (examples, not anyone's real systems) ----------
  const TOOLS6 = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", conns: [["edge-nats", "connected"], ["lab-nats", "off"]] },
    { id: "kafka", label: "Kafka", slug: "apachekafka", fl: "stream", hex: "231F20", cat: "Messaging", conns: [["orders-dev", "connected"], ["analytics-prod", "off"]] },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", conns: [["k3s-lab", "connected"], ["staging", "off"]] },
    { id: "docker", label: "Docker", slug: "docker", fl: "box-multiple", hex: "2496ED", cat: "Infrastructure", conns: [["build-host", "connected"], ["edge-01", "failed"]] },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", conns: [["prod-cluster", "connected"], ["local-dev", "off"]] },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", conns: [["agents-dev", "connected"], ["staging-agents", "off"]] },
  ];
  const EXTRA = [
    ["rabbitmq", "RabbitMQ", "rabbitmq", "FF6600", "Messaging"], ["pulsar", "Pulsar", "apachepulsar", "188FFF", "Messaging"],
    ["redis", "Redis", "redis", "FF4438", "Data stores"], ["postgres", "PostgreSQL", "postgresql", "4169E1", "Data stores"], ["mongo", "MongoDB", "mongodb", "47A248", "Data stores"],
    ["mysql", "MySQL", "mysql", "4479A1", "Data stores"], ["clickhouse", "ClickHouse", "clickhouse", "FFCC01", "Data stores"], ["elastic", "Elasticsearch", "elasticsearch", "005571", "Data stores"], ["minio", "MinIO", "minio", "C72E49", "Data stores"],
    ["helm", "Helm", "helm", "0F1689", "Infrastructure"], ["argo", "Argo CD", "argo", "EF7B4D", "Infrastructure"], ["terraform", "Terraform", "terraform", "844FBA", "Infrastructure"], ["consul", "Consul", "consul", "F24C53", "Infrastructure"], ["vault", "Vault", "vault", "FFEC6E", "Infrastructure"],
    ["prometheus", "Prometheus", "prometheus", "E6522C", "Observability"], ["grafana", "Grafana", "grafana", "F46800", "Observability"],
  ].map(([id, label, slug, hex, cat]) => ({ id, label, slug, hex, cat, conns: [] }));
  const TOOLS22 = [...TOOLS6, ...EXTRA];
  const CATS6 = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS22.find((t) => t.id === id);
  const nConnected = (t) => t.conns.filter((c) => c[1] === "connected").length;
  const failed = (t) => t.conns.some((c) => c[1] === "failed");


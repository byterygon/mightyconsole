## Kafka and Schema Registry (TSK-86)

- Connect to a Kafka cluster over `PLAINTEXT`, `SSL`, `SASL_PLAINTEXT` or `SASL_SSL`, with SASL
  PLAIN or SCRAM-SHA-256/512, a pinned CA and an optional client certificate. An address map
  rewrites the brokers' advertised addresses when they can't be reached as advertised (Docker,
  port forwarding). Nothing but the brokers in your profile is contacted (and, if you add one,
  your schema registry). No librdkafka: the client is built in.
- **Cluster**: the brokers, the controller, and a broker's configs (sensitive values are never
  shown).
- **Topics**: list, find, show internal topics, create (partitions, replication factor, configs)
  and delete behind the typed name. A topic's **Partitions** (leader, replicas, ISR, watermarks),
  **Configs**, and **Consumers** (the groups with committed offsets on it, with lag).
- **Messages**: read a topic from the last n, the earliest, the latest, an offset, offsets per
  partition or a time, on all partitions or some, until the end or following live; read
  committed or not. Key and value codecs, the filter bar, and a large record's payload in full.
  Compressed batches (gzip, snappy, lz4, zstd) are read with a cap on their decompressed size.
- **Produce** through the Composer: topic, partition (by the key, as the Java client does, or
  chosen), key, headers, value, time and compression; a **Tombstone** switch sends a null value.
  With a registry, the value's schema comes from a subject and version, and the record is written
  in the Confluent wire format.
- **Consumer groups**: state, type (classic or the new consumer protocol), members, topics and
  total lag. A group's members and offsets with lag, refreshed every 5 seconds. **Reset offsets**
  to the earliest, the latest, an offset, a time or a shift by n, only after a **Preview** of
  every partition's new offset, only while the group has no active members, and behind the typed
  group name.
- **Schema Registry**: the subjects with their latest version, type and compatibility; the global
  level and mode. A subject's versions, schema, references, the topics its name points to and its
  level. **Register new version** turns on once **Check compatibility** answers compatible, and an
  incompatible change lists the registry's reasons.
- **Decoding**, shared with NATS: a Schemas tab per connection for Protobuf, Avro and JSON Schema,
  mappings by topic for the key or the value, tested on the topic's last records before saving,
  and "Decode as…" on a record that failed to decode.
- Every place has its own URL, for example `/kafka/<profile>/topics/orders/messages`.

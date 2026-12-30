//! What the server knows of each tool's profile (DOC-25 §3.4.1, §3.4.8): its schema version, its
//! secret fields, and its target fields grouped with the secrets they guard. A stored secret is
//! only ever sent to the target it was stored for: when an update changes a target field and
//! does not set the secrets of its group in the same call, those secrets are removed.
//!
//! Field paths are dotted paths into the record's `fields` (`tls.caPem`); a secret's path is its
//! name in the `secrets` table. Every profile also has `routeId` as a target field of every group
//! (DOC-23). Host-access fields (§3.4.2) reach the server's own machine and need
//! `profiles.hostAccess` to be saved: Docker's local socket (TSK-116) and the Kubernetes exec
//! plugin switch (TSK-82); command hops and the system proxy come with their tasks.

use serde_json::Value;

/// A group of target fields and the secrets sent to that target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TargetGroup {
    pub targets: &'static [&'static str],
    pub secrets: &'static [&'static str],
}

/// A tool's profile, as the server checks it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolSpec {
    pub tool: &'static str,
    /// The newest profile schema version (DOC-21 §4.4).
    pub version: u32,
    /// Every secret field (§3.4.1).
    pub secrets: &'static [&'static str],
    pub groups: &'static [TargetGroup],
    /// Fields that, with these values, reach the server's own machine.
    pub host_access: &'static [HostAccess],
}

/// A host-access field: `path` set to `value` (a string, or `"true"` for a switch), or to
/// anything at all when `value` is `None`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostAccess {
    pub path: &'static str,
    pub value: Option<&'static str>,
}

/// The target field of every profile (DOC-23).
pub const ROUTE_FIELD: &str = "routeId";

pub const SPECS: [ToolSpec; 10] = [
    ToolSpec {
        tool: "echo",
        version: 1,
        secrets: &["token"],
        groups: &[],
        host_access: &[],
    },
    // Version 2 (DOC-28 §3.5): `extras.monitor` holds the Monitor's thresholds. A version 1
    // record has none, which is the built-in table, so it needs no migration.
    ToolSpec {
        tool: "nats",
        version: 2,
        secrets: &[
            "password",
            "token",
            "nkeySeed",
            "creds",
            "tls.clientKeyPem",
            "schemaRegistry.password",
            "schemaRegistry.token",
            "schemaRegistry.tls.clientKeyPem",
        ],
        groups: &[
            TargetGroup {
                targets: &["servers", "tls.caPem", "tls.serverName"],
                secrets: &["password", "token", "nkeySeed", "creds", "tls.clientKeyPem"],
            },
            TargetGroup {
                targets: &[
                    "schemaRegistry.url",
                    "schemaRegistry.tls.caPem",
                    "schemaRegistry.tls.serverName",
                ],
                secrets: &[
                    "schemaRegistry.password",
                    "schemaRegistry.token",
                    "schemaRegistry.tls.clientKeyPem",
                ],
            },
        ],
        host_access: &[],
    },
    // The address map is a target field: it decides where the password is sent. So is
    // `security`: a change to a plaintext listener would send the password in the clear.
    // The Schema Registry is a target of its own, as for NATS (TSK-86 batch 2). A version 1
    // record without it has no registry, so the version stays.
    ToolSpec {
        tool: "kafka",
        version: 1,
        secrets: &[
            "saslPassword",
            "tls.clientKeyPem",
            "schemaRegistry.password",
            "schemaRegistry.token",
            "schemaRegistry.tls.clientKeyPem",
        ],
        groups: &[
            TargetGroup {
                targets: &[
                    "bootstrapServers",
                    "addressMap",
                    "security",
                    "tls.caPem",
                    "tls.serverName",
                ],
                secrets: &["saslPassword", "tls.clientKeyPem"],
            },
            TargetGroup {
                targets: &[
                    "schemaRegistry.url",
                    "schemaRegistry.tls.caPem",
                    "schemaRegistry.tls.serverName",
                ],
                secrets: &[
                    "schemaRegistry.password",
                    "schemaRegistry.token",
                    "schemaRegistry.tls.clientKeyPem",
                ],
            },
        ],
        host_access: &[],
    },
    ToolSpec {
        tool: "temporal",
        version: 1,
        secrets: &[
            "clientKeyPem",
            "apiKey",
            "s3AccessKeyId",
            "s3SecretAccessKey",
            "s3SessionToken",
            "codecAuthorization",
        ],
        groups: &[
            TargetGroup {
                targets: &["address", "tls.caPem", "tls.serverName"],
                secrets: &["clientKeyPem", "apiKey"],
            },
            TargetGroup {
                targets: &["codec.endpoint", "codec.namespaces", "codec.caPem"],
                secrets: &["codecAuthorization"],
            },
            TargetGroup {
                targets: &[
                    "externalStorage.endpoint",
                    "externalStorage.bucket",
                    "externalStorage.region",
                    "externalStorage.caPem",
                ],
                secrets: &["s3AccessKeyId", "s3SecretAccessKey", "s3SessionToken"],
            },
        ],
        host_access: &[],
    },
    // Version 2 (DOC-23 §6.4, (z)): an SSH profile names a saved SSH host (`sshHostId`) and the
    // socket on it; the login, its secrets and the trusted host key are the host's ([`SSH_HOST`]).
    // TSK-116 adds `transport` (absent is `ssh`, so version 2 records stayed as they were; since
    // TSK-214 `ssh` is no longer saved, the migration turns it into a socket): `socket`
    // (`socketPath` on this machine) and `tcp` (`host`, `port`, `tls`, see [`super::docker`]).
    ToolSpec {
        tool: "docker",
        version: 2,
        secrets: &["tls.clientKeyPem"],
        groups: &[TargetGroup {
            targets: &[
                "transport",
                "sshHostId",
                "host",
                "port",
                "socketPath",
                "tls.enabled",
                "tls.caPem",
                "tls.serverName",
            ],
            secrets: &["tls.clientKeyPem"],
        }],
        host_access: &[HostAccess {
            path: "transport",
            value: Some("socket"),
        }],
    },
    // TSK-82 (DOC-21 §8.1): the kubeconfig holds the API servers and the credentials together,
    // so it is its own target; Reached from (`routeId`) guards it as every profile's. An exec
    // plugin runs on the server's machine (§3.4.2).
    ToolSpec {
        tool: "k8s",
        version: 1,
        secrets: &["kubeconfig"],
        groups: &[TargetGroup {
            targets: &[],
            secrets: &["kubeconfig"],
        }],
        host_access: &[HostAccess {
            path: "allowExecPlugins",
            value: Some("true"),
        }],
    },
    ToolSpec {
        tool: "langgraph",
        version: 1,
        secrets: &["apiKey", "headerValues", "tls.clientKeyPem"],
        groups: &[TargetGroup {
            targets: &["url", "tls.caPem", "tls.serverName"],
            secrets: &["apiKey", "headerValues", "tls.clientKeyPem"],
        }],
        host_access: &[],
    },
    // DOC-30 §3.9.2. The secrets of its environments (`environments.<id>.schemes.<scheme>`) have
    // names of their own and are bound to their environment's base URL: [`super::api_tool`].
    // Here the two the table can say: the spec link's credential goes with the link and the way
    // it is fetched, and every secret with how the API is reached.
    ToolSpec {
        tool: "api",
        version: 1,
        secrets: &["spec.secret", "schema.secret", "tls.clientKeyPem"],
        groups: &[
            TargetGroup {
                targets: &["spec.link", "spec.credential"],
                secrets: &["spec.secret"],
            },
            TargetGroup {
                targets: &["schema.credential"],
                secrets: &["schema.secret"],
            },
            TargetGroup {
                targets: &["tls.caPem", "tls.serverName", "onServerHost"],
                secrets: &["spec.secret", "schema.secret", "tls.clientKeyPem"],
            },
        ],
        host_access: &[HostAccess {
            path: "onServerHost",
            value: Some("true"),
        }],
    },
    // DOC-33: the password and the client key go to the host and port they were stored for, with
    // TLS as it was: turning TLS off would send the password in the clear. The database and the
    // user are not targets: they are on the same server. A map source (`kind` `map`, DOC-33 §8)
    // sends its headers and client key to its address: any change of it is another target.
    ToolSpec {
        tool: "db",
        version: 1,
        secrets: &["password", "headerValues", "tls.clientKeyPem"],
        groups: &[
            TargetGroup {
                targets: &["host", "port", "tls.enabled", "tls.caPem", "tls.serverName"],
                secrets: &["password", "tls.clientKeyPem"],
            },
            TargetGroup {
                targets: &["kind", "url", "tls.caPem", "tls.serverName"],
                secrets: &["password", "headerValues", "tls.clientKeyPem"],
            },
        ],
        host_access: &[],
    },
    // DOC-36 §5.1, §8: the password and the client key go to both the HTTP API and AMQP. `amqp`
    // is a target as a whole: its addresses, their order and whether they use TLS. The user and
    // the virtual host are on the same server, so not targets.
    ToolSpec {
        tool: "rabbitmq",
        version: 1,
        secrets: &["password", "clientKeyPem"],
        groups: &[TargetGroup {
            targets: &["managementUrl", "amqp", "tls.caPem", "tls.serverName"],
            secrets: &["password", "clientKeyPem"],
        }],
        host_access: &[],
    },
];

/// A saved SSH host (DOC-23 §4.3, §8.1), checked as a profile is: its secrets are the login's,
/// bound to the address, port and user. The trusted host key is bound too, in its own way
/// ([`SSH_HOST_KEY`]).
pub const SSH_HOST: ToolSpec = ToolSpec {
    tool: "sshHost",
    version: 1,
    secrets: &["privateKey", "passphrase", "password"],
    groups: &[TargetGroup {
        targets: &["host", "port", "username"],
        secrets: &["privateKey", "passphrase", "password"],
    }],
    host_access: &[],
};

/// The trusted host key of an SSH host. Trusting the first key keeps the login's secrets (it is
/// how the first connection is made); replacing or forgetting a trusted key is a change of target
/// (DOC-25 §3.4.8) and removes them unless the same call sets them.
pub const SSH_HOST_KEY: &str = "hostKey";

/// The secrets of an SSH host whose target changed from `before` to `after`.
pub fn ssh_host_secrets_to_unbind(before: &Value, after: &Value) -> Vec<&'static str> {
    let mut out = SSH_HOST.secrets_to_unbind(before, after);
    let key = at(before, SSH_HOST_KEY);
    if !key.is_null() && key != at(after, SSH_HOST_KEY) {
        out = SSH_HOST.secrets.to_vec();
        out.sort_unstable();
    }
    out
}

/// The spec of `tool`, `None` for a tool without stored profiles.
pub fn spec(tool: &str) -> Option<&'static ToolSpec> {
    SPECS.iter().find(|s| s.tool == tool)
}

/// The value at a dotted path of `fields` (`Value::Null` when absent).
pub fn at<'a>(fields: &'a Value, path: &str) -> &'a Value {
    let mut here = fields;
    for part in path.split('.') {
        match here.get(part) {
            Some(next) => here = next,
            None => return &Value::Null,
        }
    }
    here
}

impl ToolSpec {
    pub fn is_secret(&self, field: &str) -> bool {
        self.secrets.contains(&field)
    }

    /// The secrets whose target changed from `before` to `after` (§3.4.8): every secret when the
    /// route changed, else those of each group with a changed target field.
    pub fn secrets_to_unbind(&self, before: &Value, after: &Value) -> Vec<&'static str> {
        if at(before, ROUTE_FIELD) != at(after, ROUTE_FIELD) {
            return self.secrets.to_vec();
        }
        let mut out = Vec::new();
        for group in self.groups {
            if group.targets.iter().any(|t| at(before, t) != at(after, t)) {
                out.extend(group.secrets.iter().copied());
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    /// Whether the fields set a host-access field.
    pub fn uses_host_access(&self, fields: &Value) -> bool {
        self.host_access.iter().any(|f| match f.value {
            None => !at(fields, f.path).is_null(),
            // A string field (`transport = "socket"`) or a switch (`allowExecPlugins = true`).
            Some(value) => match at(fields, f.path) {
                Value::String(s) => s == value,
                Value::Bool(b) => b.to_string() == value,
                _ => false,
            },
        })
    }

    /// The target fields, for an administrator's view of another user's personal profile
    /// (§3.4.2: name, tool, owner, target fields).
    pub fn target_view(&self, fields: &Value) -> Value {
        let mut out = serde_json::Map::new();
        let paths = self
            .groups
            .iter()
            .flat_map(|g| g.targets.iter())
            .chain(std::iter::once(&ROUTE_FIELD));
        for path in paths {
            let value = at(fields, path);
            if !value.is_null() {
                out.insert((*path).to_owned(), value.clone());
            }
        }
        if self.tool == super::api_tool::TOOL {
            out.insert(
                "environments".to_owned(),
                super::api_tool::environments_view(fields),
            );
        }
        Value::Object(out)
    }
}

/// Every secret path any tool names, `(tool, field)`: what the secret-field test checks the
/// connect procedures' `redact` lists against.
pub fn all_secret_fields() -> impl Iterator<Item = (&'static str, &'static str)> {
    SPECS
        .iter()
        .flat_map(|s| s.secrets.iter().map(move |f| (s.tool, *f)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_secret_of_a_group_is_a_secret_of_its_tool() {
        for spec in &SPECS {
            for group in spec.groups {
                for secret in group.secrets {
                    assert!(spec.is_secret(secret), "{} {secret}", spec.tool);
                }
            }
        }
    }

    #[test]
    fn a_changed_target_unbinds_the_secrets_of_its_group_only() {
        let nats = spec("nats").unwrap();
        let before =
            json!({ "servers": ["nats://a:4222"], "schemaRegistry": { "url": "https://r" } });
        let host =
            json!({ "servers": ["nats://evil:4222"], "schemaRegistry": { "url": "https://r" } });
        assert_eq!(
            nats.secrets_to_unbind(&before, &host),
            ["creds", "nkeySeed", "password", "tls.clientKeyPem", "token"]
        );
        let registry =
            json!({ "servers": ["nats://a:4222"], "schemaRegistry": { "url": "https://evil" } });
        assert_eq!(
            nats.secrets_to_unbind(&before, &registry),
            [
                "schemaRegistry.password",
                "schemaRegistry.tls.clientKeyPem",
                "schemaRegistry.token"
            ]
        );
        let same = json!({ "servers": ["nats://a:4222"], "schemaRegistry": { "url": "https://r" }, "name": "x" });
        assert!(nats.secrets_to_unbind(&before, &same).is_empty());
        let routed = json!({ "servers": ["nats://a:4222"], "schemaRegistry": { "url": "https://r" }, "routeId": "R1" });
        assert_eq!(
            nats.secrets_to_unbind(&before, &routed).len(),
            nats.secrets.len()
        );
    }

    #[test]
    fn host_access_fields_are_strings_or_switches() {
        let docker = spec("docker").unwrap();
        assert!(docker.uses_host_access(&json!({ "transport": "socket" })));
        assert!(!docker.uses_host_access(&json!({ "transport": "ssh" })));
        let k8s = spec("k8s").unwrap();
        assert!(k8s.uses_host_access(&json!({ "allowExecPlugins": true })));
        assert!(!k8s.uses_host_access(&json!({ "allowExecPlugins": false })));
        assert!(!k8s.uses_host_access(&json!({})));
    }

    #[test]
    fn the_target_view_holds_only_target_fields() {
        let docker = spec("docker").unwrap();
        let fields = json!({ "sshHostId": "H1", "socketPath": "/s", "keepaliveSec": 5 });
        assert_eq!(
            docker.target_view(&fields),
            json!({ "sshHostId": "H1", "socketPath": "/s" })
        );
    }

    #[test]
    fn a_host_s_first_key_keeps_its_secrets_and_a_new_key_removes_them() {
        let first = json!({ "host": "h", "port": 22, "username": "u", "hostKey": null });
        let trusted = json!({ "host": "h", "port": 22, "username": "u", "hostKey": { "algorithm": "ssh-ed25519", "fingerprintSha256": "A" } });
        let replaced = json!({ "host": "h", "port": 22, "username": "u", "hostKey": { "algorithm": "ssh-ed25519", "fingerprintSha256": "B" } });
        assert!(ssh_host_secrets_to_unbind(&first, &trusted).is_empty());
        assert_eq!(
            ssh_host_secrets_to_unbind(&trusted, &replaced),
            ["passphrase", "password", "privateKey"]
        );
        assert_eq!(ssh_host_secrets_to_unbind(&trusted, &first).len(), 3);
        let moved = json!({ "host": "evil", "port": 22, "username": "u", "hostKey": null });
        assert_eq!(ssh_host_secrets_to_unbind(&first, &moved).len(), 3);
    }

    /// A stored database password follows neither another server nor TLS turned off; another
    /// database or user on the same server keeps it.
    #[test]
    fn db_secrets_stay_with_their_server() {
        let db = spec("db").unwrap();
        let before = json!({ "engine": "postgresql", "host": "a", "port": 5432,
            "database": "shop", "user": "app", "tls": { "enabled": true, "caPem": "CA" } });
        let with = |path: &[&str], v: serde_json::Value| {
            let mut after = before.clone();
            let mut here = &mut after;
            for p in &path[..path.len() - 1] {
                here = &mut here[*p];
            }
            here[path[path.len() - 1]] = v;
            after
        };
        for after in [
            with(&["host"], json!("evil")),
            with(&["port"], json!(6432)),
            with(&["tls", "enabled"], json!(false)),
            with(&["tls", "caPem"], json!("OTHER")),
            with(&["tls", "serverName"], json!("evil")),
            with(&["routeId"], json!("R1")),
        ] {
            let unbound = db.secrets_to_unbind(&before, &after);
            for secret in ["password", "tls.clientKeyPem"] {
                assert!(unbound.contains(&secret), "{secret}: {after}");
            }
        }
        for after in [
            with(&["database"], json!("other")),
            with(&["user"], json!("other")),
            with(&["defaultRowLimit"], json!(10)),
        ] {
            assert!(db.secrets_to_unbind(&before, &after).is_empty(), "{after}");
        }

        // A map source's headers go to its address, and to no database.
        let source = json!({ "kind": "map", "address": "xyz", "url": "https://a/{z}/{x}/{y}",
            "origins": [], "tls": { "caPem": "CA" } });
        for (key, value, kept) in [
            ("url", json!("https://evil/{z}/{x}/{y}"), false),
            ("kind", Value::Null, false),
            ("tls", json!({}), false),
            ("routeId", json!("R1"), false),
            ("origins", json!(["https://fonts"]), true),
            ("maxZoom", json!(9), true),
        ] {
            let mut after = source.clone();
            after[key] = value;
            let unbound = db.secrets_to_unbind(&source, &after);
            assert_eq!(!unbound.contains(&"headerValues"), kept, "{after}");
        }
    }

    /// A stored RabbitMQ password follows neither another address of either protocol nor TLS
    /// turned off; another user or virtual host on the same server keeps it.
    #[test]
    fn rabbitmq_secrets_stay_with_their_server() {
        let rabbitmq = spec("rabbitmq").unwrap();
        let before = json!({ "managementUrl": "https://mq", "username": "app", "vhost": "/",
            "amqp": { "addresses": ["mq:5671"], "tls": true }, "tls": { "caPem": "CA" } });
        let with = |key: &str, value: serde_json::Value| {
            let mut after = before.clone();
            after[key] = value;
            after
        };
        for after in [
            with("managementUrl", json!("https://evil")),
            with("managementUrl", json!("http://mq")),
            with("amqp", json!({ "addresses": ["evil:5671"], "tls": true })),
            with(
                "amqp",
                json!({ "addresses": ["mq:5671", "evil:5671"], "tls": true }),
            ),
            with("amqp", json!({ "addresses": ["mq:5671"], "tls": false })),
            with("amqp", json!(null)),
            with("tls", json!({ "caPem": "OTHER" })),
            with("tls", json!({ "caPem": "CA", "serverName": "evil" })),
            with("routeId", json!("R1")),
        ] {
            let mut lost = rabbitmq.secrets_to_unbind(&before, &after);
            lost.sort_unstable();
            assert_eq!(lost, ["clientKeyPem", "password"], "{after}");
        }
        for after in [with("username", json!("b")), with("vhost", json!("shop"))] {
            assert!(
                rabbitmq.secrets_to_unbind(&before, &after).is_empty(),
                "{after}"
            );
        }
    }

    /// A stored Kafka password never follows a profile to another address, nor onto a
    /// listener that would send it in the clear.
    #[test]
    fn kafka_secrets_stay_with_their_brokers() {
        let kafka = spec("kafka").unwrap();
        let before = json!({ "bootstrapServers": ["a:9092"], "security": "SASL_SSL" });
        for after in [
            json!({ "bootstrapServers": ["evil:9092"], "security": "SASL_SSL" }),
            json!({ "bootstrapServers": ["a:9092"], "security": "SASL_PLAINTEXT" }),
            json!({ "bootstrapServers": ["a:9092"], "security": "SASL_SSL",
                "addressMap": { "a:9092": "evil:9092" } }),
        ] {
            assert_eq!(
                kafka.secrets_to_unbind(&before, &after),
                ["saslPassword", "tls.clientKeyPem"],
                "{after}"
            );
        }
        let mut same = before.clone();
        same["clientId"] = json!("x");
        assert!(kafka.secrets_to_unbind(&before, &same).is_empty());
        // The registry's secrets follow its URL, not the brokers.
        let mut registry = before.clone();
        registry["schemaRegistry"] = json!({ "url": "https://evil" });
        assert_eq!(
            kafka.secrets_to_unbind(&before, &registry),
            [
                "schemaRegistry.password",
                "schemaRegistry.tls.clientKeyPem",
                "schemaRegistry.token"
            ]
        );
    }
}

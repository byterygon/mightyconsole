use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

use super::*;

/// A vault over TLS: the token `good`, an AppRole `role`/`sid` whose tokens are `t1`, `t2`, … and
/// of which only the newest works, both versions of the key-value store, and a sealed path.
struct Fake {
    settings: VaultSettings,
    /// `METHOD path`, in order.
    seen: Arc<Mutex<Vec<String>>>,
    logins: Arc<AtomicUsize>,
}

fn answer(line: &str, head: &str, body: &str, logins: &AtomicUsize) -> (u16, Value) {
    let header = |name: &str| {
        let mut all = head.lines().filter_map(|l| l.split_once(": "));
        all.find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.to_owned())
    };
    assert_eq!(header("x-vault-namespace").as_deref(), Some("team-a"));
    if line == "POST /base/v1/auth/approle/login" {
        let ids: Value = serde_json::from_str(body).unwrap();
        if ids != json!({ "role_id": "role", "secret_id": "sid" }) {
            return (400, json!({ "errors": ["invalid role or secret ID"] }));
        }
        let n = logins.fetch_add(1, Ordering::SeqCst) + 1;
        let auth = json!({ "client_token": format!("t{n}"), "lease_duration": 3600 });
        return (200, json!({ "auth": auth }));
    }
    let token = header("x-vault-token").unwrap_or_default();
    let newest = format!("t{}", logins.load(Ordering::SeqCst));
    if token != "good" && token != newest {
        return (403, json!({ "errors": ["permission denied"] }));
    }
    match line {
        "GET /base/v1/secret/data/pay%20ments" => (
            200,
            json!({ "data": { "data": { "password": "p2", "n": 5, "gone": null }, "metadata": { "version": 3 } } }),
        ),
        "GET /base/v1/auth/token/lookup-self" => (200, json!({ "data": {} })),
        "GET /base/v1/kv/old" => (200, json!({ "data": { "password": "p1", "data": "d" } })),
        "GET /base/v1/kv/sealed" => (503, json!({ "errors": ["Vault is sealed"] })),
        "GET /base/v1/kv/large" => (200, json!({ "data": { "k": "x".repeat(MAX_ANSWER) } })),
        "GET /base/v1/kv/away" => (307, json!({})),
        "GET /base/v1/kv/list" => (200, json!({ "data": null })),
        _ => (404, json!({ "errors": [] })),
    }
}

async fn fake() -> Fake {
    let key = rcgen::KeyPair::generate().unwrap();
    let params = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    let cert = params.self_signed(&key).unwrap();
    let config = rustls::ServerConfig::builder_with_provider(crate::core::tls::provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
        )
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen, logins) = (
        Arc::<Mutex<Vec<String>>>::default(),
        Arc::<AtomicUsize>::default(),
    );
    let (all, count) = (Arc::clone(&seen), Arc::clone(&logins));
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let Ok(mut stream) = acceptor.accept(tcp).await else {
                continue;
            };
            let mut data = Vec::new();
            let (head, body) = loop {
                let text = String::from_utf8_lossy(&data).into_owned();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length = head.lines().find_map(|l| {
                        let l = l.to_lowercase();
                        l.strip_prefix("content-length: ")?.parse().ok()
                    });
                    if body.len() >= length.unwrap_or(0) {
                        break (head.to_owned(), body.to_owned());
                    }
                }
                if stream.read_buf(&mut data).await.unwrap_or(0) == 0 {
                    break Default::default();
                }
            };
            let line = head.lines().next().unwrap_or_default();
            let line = line.trim_end_matches(" HTTP/1.1").to_owned();
            all.lock().unwrap().push(line.clone());
            let (status, answer) = answer(&line, &head, &body, &count);
            let answer = answer.to_string();
            let head = format!(
                "HTTP/1.1 {status} X\r\nlocation: https://localhost:1/\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                answer.len()
            );
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(answer.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    Fake {
        settings: VaultSettings {
            name: "corp".into(),
            address: Url::parse(&format!("https://localhost:{port}/base")).unwrap(),
            ca_pem: Some(cert.pem()),
            namespace: Some("team-a".into()),
        },
        seen,
        logins,
    }
}

fn at(path: &str) -> Reference {
    Reference::parse(&format!("vault:corp/{path}")).unwrap()
}

fn token(text: &str) -> Login {
    Login::Token { token: text.into() }
}

#[test]
fn a_reference_names_a_vault_a_path_and_a_key() {
    let text = "vault:corp/secret/data/pay ments#pass word";
    let read = Reference::parse(text).unwrap();
    assert_eq!(
        (read.path.as_str(), read.key.as_str()),
        ("secret/data/pay ments", "pass word")
    );
    assert_eq!(read.to_string(), text);
    for bad in [
        "corp/secret/a#k",
        "vault:corp/secret/a",
        "vault:corp/secret#k",
        "vault:corp/secret/a#",
        "vault:corp//a#k",
        "vault:corp/secret/../sys/seal#k",
        "vault:corp/secret/%2e%2e/a#k",
        "vault:corp/secret/a?x=1#k",
        "vault:corp/sys/seal-status#k",
        "vault:corp/auth/token/lookup-self#k",
        "vault:corp/identity/entity#k",
        "vault:c.d/secret/a#k",
    ] {
        assert_eq!(Reference::parse(bad), None, "{bad}");
    }
}

#[tokio::test]
async fn both_versions_are_read_once_and_kept_for_their_reader() {
    let fake = fake().await;
    let vaults = Vaults::new(vec![fake.settings.clone()]);
    let ann = Reader::Person("ann".into());
    let good = token("good");
    let two = at("secret/data/pay ments#password");
    let read = |reader: Reader, login: Login, at: Reference| {
        let vaults = &vaults;
        async move {
            let got = vaults.read(&reader, &login, &at).await;
            got.map(|(v, asked)| (v.to_string(), asked))
        }
    };
    assert_eq!(
        read(ann.clone(), good.clone(), two.clone()).await,
        Ok(("p2".into(), true))
    );
    // Another key of the path needs no other request.
    let number = at("secret/data/pay ments#n");
    assert_eq!(
        read(ann.clone(), good.clone(), number).await,
        Ok(("5".into(), false))
    );
    for missing in ["gone", "no"] {
        let key = at(&format!("secret/data/pay ments#{missing}"));
        assert_eq!(
            read(ann.clone(), good.clone(), key).await,
            Err(VaultError::NoKey)
        );
    }
    let one = at("kv/old#password");
    assert_eq!(
        read(ann.clone(), good.clone(), one).await,
        Ok(("p1".into(), true))
    );
    assert_eq!(fake.seen.lock().unwrap().len(), 2);

    // What one read is nothing to another, nor to the same person with another login.
    let bob = Reader::Person("bob".into());
    assert_eq!(
        read(bob, token("bad"), two.clone()).await,
        Err(VaultError::Refused)
    );
    assert_eq!(
        read(ann.clone(), token("bad"), two.clone()).await,
        Err(VaultError::Refused)
    );
    assert_eq!(
        read(Reader::Api("ann".into()), good.clone(), two.clone()).await,
        Ok(("p2".into(), true))
    );
    vaults.forget(&ann);
    assert_eq!(read(ann, good, two).await, Ok(("p2".into(), true)));
}

#[tokio::test]
async fn an_app_role_signs_in_again_once_when_its_token_ended() {
    let fake = fake().await;
    let vaults = Vaults::new(vec![fake.settings.clone()]);
    let ann = Reader::Person("ann".into());
    let role = |secret: &str| Login::AppRole {
        role_id: "role".into(),
        secret_id: secret.into(),
    };
    let read =
        async |login: Login, path: &str| vaults.read(&ann, &login, &at(path)).await.map(|v| v.1);
    assert_eq!(read(role("sid"), "kv/old#password").await, Ok(true));
    assert_eq!(read(role("sid"), "secret/data/pay ments#n").await, Ok(true));
    assert_eq!(fake.logins.load(Ordering::SeqCst), 1, "one login for both");
    // Revoked at the vault: the next read logs in again.
    fake.logins.fetch_add(1, Ordering::SeqCst);
    assert_eq!(
        read(role("sid"), "kv/none#k").await,
        Err(VaultError::NoPath)
    );
    assert_eq!(fake.logins.load(Ordering::SeqCst), 3);
    assert_eq!(
        read(role("other"), "kv/old#password").await,
        Err(VaultError::Login)
    );
}

#[tokio::test]
async fn a_login_is_tried_and_an_app_roles_token_is_kept() {
    let fake = fake().await;
    let vaults = Vaults::new(vec![fake.settings.clone()]);
    let ann = Reader::Person("ann".into());
    let tried = async |login: &Login| vaults.try_login(&ann, &fake.settings, login).await;
    assert_eq!(tried(&token("good")).await, Ok(()));
    assert_eq!(tried(&token("bad")).await, Err(VaultError::Login));
    let role = |secret: &str| Login::AppRole {
        role_id: "role".into(),
        secret_id: secret.into(),
    };
    assert_eq!(tried(&role("other")).await, Err(VaultError::Login));
    assert_eq!(tried(&role("sid")).await, Ok(()));
    // A secret id may be good for one login: the first read uses the token it gave.
    let read = vaults
        .read(&ann, &role("sid"), &at("kv/old#password"))
        .await;
    assert!(read.is_ok());
    assert_eq!(fake.logins.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn what_a_vault_refuses_is_named_without_a_value() {
    let fake = fake().await;
    let vaults = Vaults::new(vec![fake.settings.clone()]);
    let ann = Reader::Person("ann".into());
    let read = async |path: &str| {
        vaults
            .read(&ann, &token("good"), &at(path))
            .await
            .unwrap_err()
    };
    assert_eq!(read("kv/sealed#k").await, VaultError::Sealed);
    assert_eq!(read("kv/none#k").await, VaultError::NoPath);
    assert!(matches!(
        read("kv/large#k").await,
        VaultError::Unexpected(_)
    ));
    assert!(matches!(read("kv/list#k").await, VaultError::Unexpected(_)));
    // A redirect is not followed: the token would go with it.
    assert_eq!(
        read("kv/away#k").await,
        VaultError::Unexpected("HTTP 307".into())
    );

    let mut other = fake.settings.clone();
    other.ca_pem = Some(
        String::from_utf8(include_bytes!("../core/client_cert/testdata/client.pem").to_vec())
            .unwrap(),
    );
    let e = Vaults::new(vec![other])
        .read(&ann, &token("good"), &at("kv/old#k"))
        .await
        .unwrap_err();
    assert!(matches!(e, VaultError::Unreachable(_)), "another CA: {e:?}");
    let e = VaultError::Refused.message(&at("kv/old#k"));
    assert_eq!(e, "the vault corp refuses kv/old to this login");
    assert_eq!(format!("{:?}", token("good")), "Token");
}

#[test]
fn a_login_is_kept_for_its_address_and_goes_with_its_person() {
    use crate::secrets::{Owner, OwnerKind, Secret};
    use crate::store::Store;

    let settings = |address: &str| VaultSettings {
        name: "corp".into(),
        address: Url::parse(address).unwrap(),
        ca_pem: None,
        namespace: None,
    };
    let here = Vaults::new(vec![settings("https://one.example:8200")]);
    let given = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
        let pairs = pairs.iter();
        pairs
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    };
    let mut secrets = given(&[("vaults.corp.roleId", "r"), ("vaults.corp.secretId", "s")]);
    login::open(&here, &mut secrets).unwrap();
    assert_eq!(secrets.keys().collect::<Vec<_>>(), ["vaults.corp"]);
    let kept = secrets["vaults.corp"].clone();
    for wrong in [
        given(&[("vaults.corp.roleId", "r")]),
        given(&[
            ("vaults.corp.token", "t"),
            ("vaults.corp.roleId", "r"),
            ("vaults.corp.secretId", "s"),
        ]),
        given(&[("vaults.other.token", "t")]),
        given(&[("vaults.corp.token", "a\nb")]),
    ] {
        assert!(login::open(&here, &mut wrong.clone()).is_err(), "{wrong:?}");
    }

    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_for_tests(dir.path());
    let user = "human:account:ann";
    let (person, api) = (
        Owner::new(OwnerKind::VaultPerson, user),
        Owner::profile("p"),
    );
    let set = |owner: &Owner, field: &str| {
        let secret = Secret::new(kept.clone().into_bytes());
        let vault = store.vault().map_err(|e| e.0).unwrap();
        vault.set(&store, owner, field, &secret, user, 1).unwrap();
    };
    let role = Login::AppRole {
        role_id: "r".into(),
        secret_id: "s".into(),
    };
    set(&person, "corp");
    set(&person, "gone");
    set(&api, "vaults.corp");
    let one = &settings("https://one.example:8200");
    for reader in [Reader::Person(user.into()), Reader::Api("p".into())] {
        assert!(login::stored(&store, one, &reader).unwrap() == Some(role.clone()));
        let two = &settings("https://two.example:8200");
        assert!(login::stored(&store, two, &reader).unwrap().is_none());
    }
    assert_eq!(login::remove_moved(&store, &here).unwrap(), 0);
    let moved = Vaults::new(vec![settings("https://two.example:8200")]);
    assert_eq!(login::remove_moved(&store, &moved).unwrap(), 2);
    // One of a vault that is not configured any more stays.
    let left = store.secret_entries(Some(&person)).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].field, "gone");

    let write = store.db().begin_write().unwrap();
    crate::profiles::forget::forget_person_in(&write, user, 2)
        .map_err(|_| "not removed")
        .unwrap();
    write.commit().unwrap();
    assert!(store.secret_entries(Some(&person)).unwrap().is_empty());
}

/// Against a real server, by hand (TSK-417: OpenBao 2.7.4). `VAULT_TEST_DIR` holds `vault-ca.pem`,
/// `role` and `sid`; the server has `password` at `secret/data/team` (version 2) and at `kv/old`
/// (version 1), and the role may read these and `kv/none`.
#[tokio::test]
#[ignore = "needs a Vault or OpenBao: VAULT_TEST_ADDR, VAULT_TEST_TOKEN, VAULT_TEST_DIR"]
async fn a_real_server_answers_as_the_stand_in_does() {
    let var = |name: &str| std::env::var(name).unwrap();
    let file = |name: &str| {
        let text = std::fs::read_to_string(format!("{}/{name}", var("VAULT_TEST_DIR"))).unwrap();
        text.trim().to_owned()
    };
    let settings = VaultSettings {
        name: "corp".into(),
        address: Url::parse(&var("VAULT_TEST_ADDR")).unwrap(),
        ca_pem: Some(file("vault-ca.pem")),
        namespace: None,
    };
    let root = token(&var("VAULT_TEST_TOKEN"));
    let role = Login::AppRole {
        role_id: file("role"),
        secret_id: file("sid"),
    };
    let vaults = Vaults::new(vec![settings.clone()]);
    let ann = Reader::Person("ann".into());
    let read = async |login: &Login, path: &str| {
        let got = vaults.read(&ann, login, &at(path)).await;
        got.map(|(value, _)| value.to_string())
    };
    for login in [&root, &role] {
        assert_eq!(
            read(login, "secret/data/team#password").await,
            Ok("two".into())
        );
        assert_eq!(read(login, "kv/old#password").await, Ok("one".into()));
        assert_eq!(read(login, "kv/old#none").await, Err(VaultError::NoKey));
        assert_eq!(read(login, "kv/none#k").await, Err(VaultError::NoPath));
    }
    let other = "secret/data/other#k";
    assert_eq!(read(&role, other).await, Err(VaultError::Refused));
    assert_eq!(
        read(&token("nope"), "kv/old#password").await,
        Err(VaultError::Refused)
    );
    let wrong = Login::AppRole {
        role_id: "x".into(),
        secret_id: "y".into(),
    };
    assert_eq!(
        read(&wrong, "kv/old#password").await,
        Err(VaultError::Login)
    );

    // The role's token is revoked at the server: the next read signs in again.
    let held = vaults
        .memory()
        .sessions
        .values()
        .next()
        .unwrap()
        .token
        .clone();
    let revoke = call(
        &settings,
        Method::POST,
        "auth/token/revoke-self",
        Some(&held),
        None,
    );
    assert_eq!(revoke.await.unwrap().status, 204);
    vaults.memory().kept.clear();
    assert_eq!(read(&role, "kv/old#password").await, Ok("one".into()));

    // Sealed last: the server stays so.
    let Login::Token { token: root_token } = &root else {
        unreachable!()
    };
    let seal = call(&settings, Method::POST, "sys/seal", Some(root_token), None);
    assert_eq!(seal.await.unwrap().status, 204);
    vaults.memory().kept.clear();
    assert_eq!(
        read(&root, "kv/old#password").await,
        Err(VaultError::Sealed)
    );
}

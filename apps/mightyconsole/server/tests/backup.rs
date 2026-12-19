//! Backup and restore (DOC-25 §3.4.6, §6 "Secrets"): `admin.backup.snapshot` and
//! `admin.secrets.status` for an administrator only; the backup holds the store, the audit log
//! and its checkpoint, and a passphrase's salt and check value, never a key file; `restore` into
//! a new directory checks it, and with the key file or the passphrase the restored server starts
//! (with `server.restore`) and every secret decrypts, without them it refuses to start. The
//! offline copy (the data directory without `keys/kek-*.key`) restores the same way.

use std::path::Path;

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::secrets::keys::{KeySource, SecretsSettings};
use mightyconsole_server::secrets::{Owner, Secret};
use mightyconsole_server::{Server, StartError, StartOptions};
use serde_json::json;

const BIN: &str = env!("CARGO_BIN_EXE_mightyconsole-server");

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

async fn restore(args: &[&str]) -> (bool, String) {
    let out = tokio::process::Command::new(BIN)
        .arg("restore")
        .args(args)
        .env_remove("MIGHTYCONSOLE_CONFIG")
        .env_remove("MIGHTYCONSOLE_DATA")
        .output()
        .await
        .unwrap();
    (
        out.status.success(),
        format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        ),
    )
}

/// The offline backup the guide describes: the data directory, without the key files.
fn copy_without_key_files(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        if name.starts_with("kek-") && name.ends_with(".key") {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            copy_without_key_files(&entry.path(), &to.join(&name));
        } else {
            std::fs::copy(entry.path(), to.join(&name)).unwrap();
        }
    }
}

fn private(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
}

fn read_secret(server: &Server, owner: &Owner) -> Option<String> {
    server
        .vault()
        .get(server.store(), owner, "password")
        .unwrap()
        .and_then(|v| v.as_str().map(str::to_owned))
}

/// Starts a server on `data` with `keys`, reads the secret, stops it.
async fn start_and_read(data: &Path, keys: &SecretsSettings, owner: &Owner) -> String {
    let mut config = config(data, None);
    config.secrets = keys.clone();
    let server = Server::start_with(config, StartOptions::default())
        .await
        .expect("the restored server starts with its key");
    let value = read_secret(&server, owner).expect("the secret");
    server.shutdown().await.unwrap();
    value
}

async fn snapshot_as_admin(t: &TestServer) -> (std::path::PathBuf, serde_json::Value) {
    let admin = t.browser_as(&admin_id(t), &[]).await;
    let mut a = t.tab(&admin).await;
    a.call(1, "admin.backup.snapshot", json!({})).await;
    let made = a.result(1).await;
    let archive = t._dir.path().join(made["file"].as_str().unwrap());
    (archive, made)
}

fn set_secret(t: &TestServer, owner: &Owner, value: &str) {
    t.server
        .vault()
        .set(
            t.server.store(),
            owner,
            "password",
            &Secret::new(value),
            "test",
            security_types::unix_now_ms(),
        )
        .unwrap();
}

#[tokio::test]
async fn a_backup_restores_with_its_keys_and_refuses_to_start_without_them() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let data = t._dir.path().to_path_buf();
    let owner = Owner::profile("p1");
    let at = security_types::unix_now_ms();
    t.server
        .vault()
        .set(
            t.server.store(),
            &owner,
            "password",
            &Secret::new("s3cret-value-77"),
            "test",
            at,
        )
        .unwrap();

    // Not for a member.
    let member = t.browser().await;
    let mut m = t.tab(&member).await;
    m.call(1, "admin.backup.snapshot", json!({})).await;
    m.error(1, Code::PermissionDenied).await;
    m.call(2, "admin.secrets.status", json!({})).await;
    m.error(2, Code::PermissionDenied).await;

    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    a.call(1, "admin.secrets.status", json!({})).await;
    let status = a.result(1).await;
    assert_eq!(status["entries"], 1, "{status}");
    assert_eq!(status["keys"][0]["source"], "generated", "{status}");
    assert_eq!(status["keys"][0]["active"], true, "{status}");
    assert_eq!(status["keys"][0]["entries"], 1, "{status}");
    assert_eq!(status["rewrap"]["running"], false, "{status}");
    assert_eq!(status["lastBackup"], serde_json::Value::Null, "{status}");

    a.call(2, "admin.backup.snapshot", json!({})).await;
    let made = a.result(2).await;
    let file = made["file"].as_str().unwrap().to_owned();
    assert!(
        file.starts_with("backups/backup-") && file.ends_with(".tar"),
        "{made}"
    );
    let archive = data.join(&file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(&archive).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    let bytes = std::fs::read(&archive).unwrap();
    assert_eq!(made["bytes"], bytes.len() as u64);
    // The status names it as the last backup (the Backups tab, TSK-294).
    a.call(3, "admin.secrets.status", json!({})).await;
    let status = a.result(3).await;
    assert_eq!(status["lastBackup"]["file"], file.as_str(), "{status}");
    assert_eq!(
        status["lastBackup"]["bytes"],
        bytes.len() as u64,
        "{status}"
    );
    // Never the keys, never a value in clear.
    let key = std::fs::read_dir(data.join("keys"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    let key_text = std::fs::read_to_string(key.path()).unwrap();
    let contains = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    assert!(
        !contains(key_text.trim().as_bytes()),
        "the key is in the backup"
    );
    assert!(!contains(b"kek-"), "a key file is in the backup");
    assert!(
        !contains(b"s3cret-value-77"),
        "a value is in the backup in clear"
    );
    t.server.shutdown().await.unwrap();

    // Without the keys: the restore checks the store and the chain, the secrets cannot be.
    let base = tempfile::tempdir().unwrap();
    let bare = base.path().join("bare");
    let (ok, text) = restore(&["--data", bare.to_str().unwrap(), archive.to_str().unwrap()]).await;
    assert!(ok, "{text}");
    assert!(text.contains("the audit log is intact"), "{text}");
    let Err(err) = Server::start_with(config(&bare, None), StartOptions::default()).await else {
        panic!("a restore without its keys must not start");
    };
    assert!(matches!(err, StartError::Secrets(_)), "{err}");
    assert!(
        err.to_string().contains("the store has 1 secret entry"),
        "{err}"
    );

    // A non-empty directory is refused.
    let (ok, text) = restore(&["--data", bare.to_str().unwrap(), archive.to_str().unwrap()]).await;
    assert!(!ok);
    assert!(text.contains("is not empty"), "{text}");

    // --check-secrets without a key is refused before the directory is filled...
    let restored = base.path().join("restored");
    let (ok, text) = restore(&[
        "--data",
        restored.to_str().unwrap(),
        "--check-secrets",
        archive.to_str().unwrap(),
    ])
    .await;
    assert!(!ok);
    assert!(text.contains("provide the keys first"), "{text}");
    assert!(!restored.exists(), "{text}");
    // ...so the second try, with the key kept apart as the guide says, uses the same directory.
    std::fs::create_dir_all(base.path().join("keys")).unwrap();
    let key_file = base.path().join("keys").join(key.file_name());
    std::fs::copy(key.path(), &key_file).unwrap();
    let config_file = base.path().join("config.toml");
    private(
        &config_file,
        &format!(
            "[[secrets.keys]]\nfile = {:?}\n",
            key_file.display().to_string()
        ),
    );
    let (ok, text) = restore(&[
        "--data",
        restored.to_str().unwrap(),
        "--config",
        config_file.to_str().unwrap(),
        "--check-secrets",
        archive.to_str().unwrap(),
    ])
    .await;
    assert!(ok, "{text}");
    assert!(text.contains("every stored secret decrypts"), "{text}");

    // With the key the restored server starts, records server.restore, and the secret is there.
    let keys = SecretsSettings {
        keys: vec![KeySource::File(key_file)],
    };
    assert_eq!(
        start_and_read(&restored, &keys, &owner).await,
        "s3cret-value-77"
    );
    let audit: String =
        audit_jsonl::segment_files(&mightyconsole_server::audit::audit_dir(&restored))
            .unwrap()
            .iter()
            .map(|p| std::fs::read_to_string(p).unwrap())
            .collect();
    assert!(audit.contains("server.restore"), "{audit}");
    assert!(
        audit.contains(&format!("\"backup_seq\":\"{}\"", made["auditSeq"])),
        "{audit}"
    );
    assert!(!restored.join("restore.json").exists());
}

#[tokio::test]
async fn the_offline_copy_without_the_key_file_restores_with_it() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let data = t._dir.path().to_path_buf();
    let owner = Owner::profile("p1");
    set_secret(&t, &owner, "offline-file-value");
    t.server.shutdown().await.unwrap();
    let key = std::fs::read_dir(data.join("keys"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();

    let base = tempfile::tempdir().unwrap();
    let copy = base.path().join("copy");
    copy_without_key_files(&data, &copy);
    assert!(!copy.join("keys").join(key.file_name().unwrap()).exists());
    let Err(err) = Server::start_with(config(&copy, None), StartOptions::default()).await else {
        panic!("a copy without its key must not start");
    };
    assert!(matches!(err, StartError::Secrets(_)), "{err}");
    // The key file kept apart, named in the configuration.
    let kept = base.path().join("kek.key");
    std::fs::copy(&key, &kept).unwrap();
    let keys = SecretsSettings {
        keys: vec![KeySource::File(kept)],
    };
    assert_eq!(
        start_and_read(&copy, &keys, &owner).await,
        "offline-file-value"
    );
}

/// TSK-290 (DOC-31 question 1): a passphrase opens its key only with the salt and check value in
/// `keys/`, so both backups keep them, and the passphrase alone restores the server.
#[tokio::test]
async fn a_passphrase_server_restores_from_both_backups_with_only_the_passphrase() {
    let outside = tempfile::tempdir().unwrap();
    let passphrase = outside.path().join("passphrase");
    private(&passphrase, "correct horse battery staple, kept apart\n");
    let keys = SecretsSettings {
        keys: vec![KeySource::Passphrase {
            file: Some(passphrase.clone()),
        }],
    };
    let settings = keys.clone();
    let t = start_durable_configured(StartOptions::default(), move |c| c.secrets = settings).await;
    let data = t._dir.path().to_path_buf();
    let owner = Owner::profile("p1");
    set_secret(&t, &owner, "passphrase-value-42");
    let id = t.server.vault().keyring().ids()[0].clone();

    // Online: the backup holds the salt and the check value, never a key file.
    let (archive, _) = snapshot_as_admin(&t).await;
    t.server.shutdown().await.unwrap();
    let bytes = std::fs::read(&archive).unwrap();
    let contains = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    assert!(contains(format!("keys/{id}.salt").as_bytes()));
    assert!(contains(format!("keys/{id}.check").as_bytes()));
    assert!(!contains(b"kek-"), "a key file is in the backup");
    assert!(!contains(b"passphrase-value-42"));

    let base = tempfile::tempdir().unwrap();
    let config_file = base.path().join("config.toml");
    private(
        &config_file,
        &format!(
            "[[secrets.keys]]\nsource = \"passphrase\"\npassphrase_file = {:?}\n",
            passphrase.display().to_string()
        ),
    );
    let online = base.path().join("online");
    let (ok, text) = restore(&[
        "--data",
        online.to_str().unwrap(),
        "--config",
        config_file.to_str().unwrap(),
        "--check-secrets",
        archive.to_str().unwrap(),
    ])
    .await;
    assert!(ok, "{text}");
    assert!(text.contains("every stored secret decrypts"), "{text}");
    assert_eq!(
        start_and_read(&online, &keys, &owner).await,
        "passphrase-value-42"
    );

    // Offline: the copy without key files keeps the salt and check, and opens.
    let offline = base.path().join("offline");
    copy_without_key_files(&data, &offline);
    assert_eq!(
        start_and_read(&offline, &keys, &owner).await,
        "passphrase-value-42"
    );

    // A copy without keys/ at all (the old instructions): refused, and no new salt is written.
    let bare = base.path().join("bare");
    copy_without_key_files(&data, &bare);
    std::fs::remove_dir_all(bare.join("keys")).unwrap();
    let mut bare_config = config(&bare, None);
    bare_config.secrets = keys.clone();
    let Err(err) = Server::start_with(bare_config, StartOptions::default()).await else {
        panic!("a passphrase without its salt must not start");
    };
    assert!(matches!(err, StartError::Secrets(_)), "{err}");
    assert!(err.to_string().contains(&format!("{id}.salt")), "{err}");
    assert!(err.to_string().contains(&id), "{err}");
    let salts = std::fs::read_dir(bare.join("keys"))
        .map(|d| d.count())
        .unwrap_or(0);
    assert_eq!(salts, 0, "a failed start wrote a salt");
}

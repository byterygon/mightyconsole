//! The `k8s` tool without a cluster (Mightyconsole spec §8, TSK-82): what the server refuses
//! before it connects. The lab's k3s is `tests/k8s_lab.rs` (feature `lab-tests`). Runs in CI's
//! network namespace: loopback only.

use crate::support::*;
use ambidex::Code;
use serde_json::json;

/// A kubeconfig whose user runs `program` as an exec plugin.
fn exec_kubeconfig(program: &str, args: &[&str]) -> String {
    format!(
        "apiVersion: v1\nkind: Config\ncurrent-context: c\nclusters:\n- name: c\n  cluster:\n    \
         server: https://127.0.0.1:1\nusers:\n- name: u\n  user:\n    exec:\n      apiVersion: \
         client.authentication.k8s.io/v1\n      command: {program}\n      args: {}\ncontexts:\n- \
         name: c\n  context:\n    cluster: c\n    user: u\n",
        serde_json::to_string(args).unwrap()
    )
}

/// DOC-21 Open question 89: the program is in the kubeconfig, which a later change of the
/// secret could set without `profiles.hostAccess`, so no exec plugin runs in v0.1, even with the
/// switch on (the unit tests of `tools/k8s/kubeconfig.rs`). Here: a draft never runs one.
#[tokio::test]
async fn an_exec_plugin_never_runs_from_a_draft() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let marker = std::env::temp_dir().join(format!("mc-k8s-exec-{}", std::process::id()));
    let _ = std::fs::remove_file(&marker);
    let script = format!("touch {}", marker.display());
    let draft = |allow: bool| {
        json!({ "draft": {
            "fields": { "allowExecPlugins": allow },
            "secrets": { "kubeconfig": exec_kubeconfig("/bin/sh", &["-c", &script]) },
        } })
    };
    // The switch on: a host-access field, refused to a user without profiles.hostAccess before
    // anything is read (the kubeconfig itself would be refused next, see the unit tests).
    tab.call(1, "k8s.test", draft(true)).await;
    let err = tab.error(1, Code::PermissionDenied).await;
    assert!(err.message.contains("profiles.hostAccess"), "{err:?}");
    // The switch off: the kubeconfig is refused, naming the program, not its arguments.
    tab.call(2, "k8s.test", draft(false)).await;
    let err = tab.error(2, Code::InvalidArgument).await;
    let message = err.details.as_ref().unwrap()["message"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(message.contains("exec plugin /bin/sh"), "{message}");
    assert!(
        !message.contains("touch"),
        "the arguments are not echoed: {message}"
    );
    assert!(!marker.exists(), "the exec plugin ran");
    // The form's contexts list says the same, and connects to nothing.
    tab.call_answered(
        3,
        "k8s.kubeconfig.inspect",
        json!({ "draft": { "fields": {},
                           "secrets": { "kubeconfig": exec_kubeconfig("aws", &["eks", "get-token"]) } } }),
    )
    .await;
    let out = tab.result(3).await;
    let context = &out["contexts"][0];
    assert_eq!(context["authKind"], json!("exec"));
    assert_eq!(context["execCommand"], json!("aws"));
    assert!(
        context["refused"]
            .as_str()
            .unwrap()
            .contains("off for this profile"),
        "{out}"
    );
}

#[tokio::test]
async fn a_kubeconfig_that_reads_the_servers_files_is_refused() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let kubeconfig = "apiVersion: v1\nkind: Config\ncurrent-context: c\nclusters:\n- name: c\n  \
                      cluster:\n    server: https://127.0.0.1:1\n    certificate-authority: \
                      /etc/mightyconsole/tls/ca.pem\nusers:\n- name: u\n  user:\n    tokenFile: \
                      /var/run/secrets/kubernetes.io/serviceaccount/token\ncontexts:\n- name: c\n  \
                      context:\n    cluster: c\n    user: u\n";
    tab.call(
        1,
        "k8s.test",
        json!({ "draft": { "fields": {}, "secrets": { "kubeconfig": kubeconfig } } }),
    )
    .await;
    let err = tab.error(1, Code::InvalidArgument).await;
    let details = err.details.as_ref().unwrap();
    assert_eq!(details["field"], json!("kubeconfig"));
    let message = details["message"].as_str().unwrap();
    assert!(
        message.contains("certificate-authority is a file path"),
        "{message}"
    );
    assert!(
        !message.contains("/etc/mightyconsole"),
        "the path is not echoed: {message}"
    );
}

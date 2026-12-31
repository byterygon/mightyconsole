use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use super::*;

const OF: &str = r#"{"data":{"__schema":{"queryType":{"name":"Query"},"types":[{"kind":"OBJECT",
    "name":"Query","fields":[{"name":"a","type":{"kind":"SCALAR","name":"Int"}}]}]}}}"#;

fn free(key: &str) -> bool {
    lock_of(key).try_lock().is_ok()
}

/// A caller that leaves while its answer is written keeps the turn until it is: the next one would
/// read the row of before, where the environment an editor chose is not in yet.
#[tokio::test]
async fn a_caller_that_leaves_keeps_the_turn_until_its_answer_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_for_tests(dir.path()));
    let site = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", site.local_addr().unwrap());
    let profile: ConnectApiProfile = serde_json::from_value(serde_json::json!({
        "name": "shop", "onServerHost": true, "environments": [
            { "id": "a", "name": "a", "baseUrl": url, "graphqlUrl": format!("{url}/a") },
            { "id": "b", "name": "b", "baseUrl": url, "graphqlUrl": format!("{url}/b") }] }))
    .unwrap();
    let profile = Arc::new(profile);
    let (kept, turn) = ("left\0graphql", "left\0graphql\0asking");
    let before = SpecRow {
        current: Some(1),
        link: Some("a".into()),
        definition: Some(INTROSPECTION.into()),
        ..SpecRow::default()
    };
    for (status, link, outcome) in [
        ("200 OK", "b", "new"),
        // The copy keeps its source.
        ("401 Unauthorized", "a", "failed"),
    ] {
        loop {
            store.put_api_schema("left", "graphql", &before).unwrap();
            // Nothing else is written while this change is open.
            let (opened, is_open) = tokio::sync::oneshot::channel();
            let (close, closed) = std::sync::mpsc::channel::<()>();
            let writes = Arc::clone(&store);
            let writes = std::thread::spawn(move || {
                let change = |_: &mut _| {
                    opened.send(()).unwrap();
                    let _ = closed.recv();
                    Ok(())
                };
                writes.change_api_items("left", "someone", change).unwrap();
            });
            is_open.await.unwrap();

            let (own, of) = (Arc::clone(&store), Arc::clone(&profile));
            let caller = tokio::spawn(async move {
                let asker = Asker {
                    by: "editor",
                    environment: Some("b"),
                    force: true,
                    editor: true,
                };
                sync(ApiSchemaKind::Graphql, own, "left", &of, Via::Direct, asker).await
            });
            let (mut asked, _) = site.accept().await.unwrap();
            let mut head = [0; 4096];
            assert!(asked.read(&mut head).await.unwrap() > 0);
            let length = OF.len();
            let answer = format!("HTTP/1.1 {status}\r\ncontent-length: {length}\r\n\r\n{OF}");
            asked.write_all(answer.as_bytes()).await.unwrap();
            let writing = async {
                while free(kept) {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
            };
            let limit = Duration::from_secs(30);
            tokio::time::timeout(limit, writing).await.unwrap();
            caller.abort();
            assert!(caller.await.unwrap_err().is_cancelled());
            // Else it still waited for its thread, and nothing is written: once more.
            let writes_on = !free(kept);
            let held = !free(turn);
            close.send(()).unwrap();
            writes.join().unwrap();
            if !writes_on {
                continue;
            }
            assert!(held, "{status}: the next caller may ask too early");
            let _turn = lock_of(turn).lock_owned().await;
            let row = store.api_schema("left", "graphql").unwrap().unwrap();
            assert_eq!(row.link.as_deref(), Some(link));
            assert_eq!(row.last_attempt.unwrap().outcome, outcome);
            break;
        }
    }
}

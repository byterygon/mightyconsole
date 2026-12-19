//! Whether the server can write (TSK-291, DOC-25 Open question 37 (g), (h)).
//!
//! Two things refuse writes: the audit log (full, or a write it could not cut back) and the store.
//! After a failed write (a full disk), redb refuses every later call on `store.redb` until the file
//! is opened again, so only a restart helps. Administrators see why in the Audit log dialog
//! (`audit.status`). A watcher reads the state every few seconds: `GET <base>/healthz` answers from
//! what it last found (503 `writes refused`, without a reason, and no I/O or lock per request), and
//! a change is said once on stderr. The watcher also lets the audit log try again after a failed
//! write when no call comes in to do it ([`SegmentedSink::probe_space`]).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use audit_jsonl::SegmentedSink;
use tokio::task::JoinHandle;

use crate::audit::LineWriter;
use crate::store::Store;

/// Why the store refuses writes after a failed one.
pub const STORE_REFUSES: &str = "A write to store.redb failed, for example on a full disk. \
     Free space, then restart the server.";

/// How often the watcher reads the state.
const WATCH_EVERY: Duration = Duration::from_secs(5);

/// Why the store refuses writes, when it does. Takes redb's writer slot without waiting: a write
/// in progress means the store still writes.
pub fn store_refuses(store: &Store) -> Option<String> {
    db_refuses(store.db())
}

fn db_refuses(db: &redb::Database) -> Option<String> {
    match db.try_begin_write() {
        Ok(_) | Err(redb::TransactionError::WouldBlock) => None,
        Err(redb::TransactionError::Storage(redb::StorageError::PreviousIo)) => {
            Some(STORE_REFUSES.to_owned())
        }
        Err(e) => Some(format!("The store refuses writes: {e}")),
    }
}

/// The store and the audit log, for the health check and the stderr line.
pub struct Health {
    store: Arc<Store>,
    audit: Option<Arc<SegmentedSink>>,
    /// What the watcher last found.
    refused: AtomicBool,
}

impl Health {
    pub fn new(store: Arc<Store>, audit: Option<Arc<SegmentedSink>>) -> Health {
        Health {
            store,
            audit,
            refused: AtomicBool::new(false),
        }
    }

    /// Whether writes were refused when the watcher last looked (for `healthz`).
    pub fn refused(&self) -> bool {
        self.refused.load(Ordering::Relaxed)
    }

    /// Why writes are refused, store first; `None` when both write. Blocking: after a failed
    /// audit write it first tries the disk again.
    pub fn refusing(&self) -> Option<String> {
        if let Some(audit) = &self.audit {
            audit.probe_space();
        }
        store_refuses(&self.store).or_else(|| self.audit.as_ref()?.status().refusing)
    }

    /// Reads the state every few seconds, and says on stderr when writes start being refused and
    /// when they work again.
    pub fn watch(self: Arc<Self>, log: Arc<dyn LineWriter>) -> JoinHandle<()> {
        tokio::spawn(async move {
            let mut last: Option<String> = None;
            let mut tick = tokio::time::interval(WATCH_EVERY);
            loop {
                tick.tick().await;
                let health = Arc::clone(&self);
                let Ok(now) = tokio::task::spawn_blocking(move || health.refusing()).await else {
                    continue;
                };
                match (&last, &now) {
                    (_, Some(why)) if last.as_ref() != Some(why) => log.line(&format!(
                        "mightyconsole-server: WARNING: writes are refused: {why}"
                    )),
                    (Some(_), None) => log.line("mightyconsole-server: writes work again"),
                    _ => {}
                }
                self.refused.store(now.is_some(), Ordering::Relaxed);
                last = now;
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use redb::backends::InMemoryBackend;
    use redb::{BackendError, StorageBackend, TableDefinition};
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Memory that answers "no space left" to writes while `full` is set.
    #[derive(Debug)]
    struct Disk {
        memory: InMemoryBackend,
        full: Arc<AtomicBool>,
    }

    impl Disk {
        fn check(&self) -> Result<(), BackendError> {
            if self.full.load(Ordering::SeqCst) {
                return Err(BackendError::Io(std::io::ErrorKind::StorageFull.into()));
            }
            Ok(())
        }
    }

    impl StorageBackend for Disk {
        fn len(&self) -> Result<u64, BackendError> {
            self.memory.len()
        }
        fn read(&self, offset: u64, out: &mut [u8]) -> Result<(), BackendError> {
            self.memory.read(offset, out)
        }
        fn set_len(&self, len: u64) -> Result<(), BackendError> {
            self.check()?;
            self.memory.set_len(len)
        }
        fn sync_data(&self) -> Result<(), BackendError> {
            self.check()?;
            self.memory.sync_data()
        }
        fn write(&self, offset: u64, data: &[u8]) -> Result<(), BackendError> {
            self.check()?;
            self.memory.write(offset, data)
        }
    }

    /// DOC-25 OQ 37 (g): after a write that a full disk failed, the store refuses every later
    /// write even once there is space again, and the health check says so.
    #[test]
    fn a_store_write_failed_by_a_full_disk_is_reported_until_a_restart() {
        const T: TableDefinition<&str, &str> = TableDefinition::new("t");
        let full = Arc::new(AtomicBool::new(false));
        let db = redb::Builder::new()
            .create_with_backend(Disk {
                memory: InMemoryBackend::new(),
                full: Arc::clone(&full),
            })
            .unwrap();
        assert_eq!(db_refuses(&db), None);

        full.store(true, Ordering::SeqCst);
        let txn = db.begin_write().unwrap();
        txn.open_table(T).unwrap().insert("k", "v").unwrap();
        assert!(txn.commit().is_err());
        full.store(false, Ordering::SeqCst);

        assert_eq!(db_refuses(&db).as_deref(), Some(STORE_REFUSES));
        assert!(
            db.begin_write().is_err(),
            "redb refuses until the file is opened again"
        );
    }
}

//! The NATS Monitor (DOC-28): every stream and consumer of a connection on one screen, with one
//! hour of history and health rules.
//!
//! - [`history`]: the samples kept per stream and consumer, and the rates taken from them.
//! - [`rules`]: the health rules of §3.5 and their thresholds, kept on the profile's
//!   `extras.monitor` and checked by the profile store on every write.
//! - [`poller`]: one poller per connection handle while a watch is open, its ticks, rows and
//!   advisories.
//! - [`watch`]: `nats.monitor.watch` (the `jsonl` updates) and `nats.monitor.control`.

pub mod history;
pub mod poller;
pub mod rules;
pub mod watch;

pub use poller::{Limits, Shared, set_limits};

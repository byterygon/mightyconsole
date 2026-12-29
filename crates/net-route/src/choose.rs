//! A way chosen for each address when it is dialled (DOC-23 4.7: a PAC file): the caller answers
//! with the proxies to try, in order, and the dialer takes the first it can reach.

use std::future::Future;
use std::pin::Pin;

use crate::error::RouteError;
use crate::route::Hop;

/// The future a [`ChooseHop`] returns.
pub type ChooseHopFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Vec<Option<Hop>>, RouteError>> + Send + 'a>>;

/// Chooses how `host:port` is reached, asked at each dial. `None` in the answer is Direct. An
/// empty answer is refused, never Direct.
pub trait ChooseHop: Send + Sync {
    fn choose<'a>(&'a self, host: &'a str, port: u16) -> ChooseHopFuture<'a>;
}

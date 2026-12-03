//! One hour of samples per stream and consumer, and the rates taken from them (DOC-28 §3.4).
//!
//! Rates come from each row's own sample times, not from ticks: consumers of a stream nobody
//! expanded are sampled once a minute (the full pass), the others every tick.

use std::collections::VecDeque;

/// How long samples are kept.
pub const HISTORY_MS: i64 = 3_600_000;
/// At most this many samples per ring: one hour at the 5 s minimum interval, and the newest.
pub const MAX_SAMPLES: usize = 721;

/// A sample of a ring.
pub trait Sample: Copy {
    /// Unix milliseconds it was taken at.
    fn t_ms(&self) -> i64;
    /// Whether a counter fell since `prev`: the stream or consumer was recreated (or purged
    /// to a lower sequence), so the history restarts.
    fn fell_from(&self, prev: &Self) -> bool;
}

/// A stream's numbers at one tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StreamSample {
    pub t_ms: i64,
    pub last_seq: u64,
    pub messages: u64,
    pub bytes: u64,
}

impl Sample for StreamSample {
    fn t_ms(&self) -> i64 {
        self.t_ms
    }
    fn fell_from(&self, prev: &Self) -> bool {
        self.last_seq < prev.last_seq
    }
}

/// A consumer's numbers at one sample.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ConsumerSample {
    pub t_ms: i64,
    pub pending: u64,
    /// `ack_floor.stream_seq`.
    pub ack_floor: u64,
    /// `num_redelivered`.
    pub redelivered: u64,
    /// `delivered.stream_seq`.
    pub delivered: u64,
}

impl Sample for ConsumerSample {
    fn t_ms(&self) -> i64 {
        self.t_ms
    }
    fn fell_from(&self, prev: &Self) -> bool {
        self.ack_floor < prev.ack_floor
            || self.delivered < prev.delivered
            || self.redelivered < prev.redelivered
    }
}

/// The samples of one stream or consumer, oldest first.
#[derive(Debug, Clone)]
pub struct Ring<S> {
    samples: VecDeque<S>,
    /// The `created` time of what is sampled, in Unix milliseconds.
    created_ms: i64,
}

impl<S> Default for Ring<S> {
    fn default() -> Self {
        Ring {
            samples: VecDeque::new(),
            created_ms: 0,
        }
    }
}

impl<S: Sample> Ring<S> {
    /// Adds a sample of what was created at `created_ms`. Returns `true` when the history
    /// restarted: a new `created` time or a counter that fell means it was recreated.
    pub fn push(&mut self, created_ms: i64, sample: S) -> bool {
        let restarted = !self.samples.is_empty()
            && (created_ms != self.created_ms
                || self.samples.back().is_some_and(|p| sample.fell_from(p)));
        if restarted {
            self.samples.clear();
        }
        self.created_ms = created_ms;
        let oldest = sample.t_ms() - HISTORY_MS;
        self.samples.push_back(sample);
        while self.samples.len() > MAX_SAMPLES
            || self.samples.front().is_some_and(|s| s.t_ms() < oldest)
        {
            self.samples.pop_front();
        }
        restarted
    }

    pub fn len(&self) -> usize {
        self.samples.len()
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    pub fn newest(&self) -> Option<&S> {
        self.samples.back()
    }

    pub fn iter(&self) -> impl Iterator<Item = &S> {
        self.samples.iter()
    }

    /// The newest `n` samples, oldest first (fewer when the ring has fewer).
    pub fn last_n(&self, n: usize) -> Vec<S> {
        let skip = self.samples.len().saturating_sub(n);
        self.samples.iter().skip(skip).copied().collect()
    }

    /// The sample a window of `window_ms` before the newest starts from: the newest one at or
    /// before the window's start, or the oldest when the history is shorter.
    fn base(&self, window_ms: i64) -> Option<(&S, &S)> {
        let newest = self.samples.back()?;
        let start = newest.t_ms() - window_ms;
        let base = self
            .samples
            .iter()
            .rev()
            .find(|s| s.t_ms() <= start)
            .or(self.samples.front())?;
        Some((base, newest))
    }

    /// How much `f` rose over the last `window_ms`.
    pub fn rise_over(&self, window_ms: i64, f: impl Fn(&S) -> u64) -> Option<u64> {
        let (base, newest) = self.base(window_ms)?;
        Some(f(newest).saturating_sub(f(base)))
    }

    /// The rise of `f` per second over the last `window_ms`; `None` with fewer than two
    /// samples.
    pub fn rate_over(&self, window_ms: i64, f: impl Fn(&S) -> u64) -> Option<f64> {
        let (base, newest) = self.base(window_ms)?;
        per_second(base, newest, &f)
    }

    /// The rise of `f` per second between the two newest samples.
    pub fn rate(&self, f: impl Fn(&S) -> u64) -> Option<f64> {
        let n = self.samples.len();
        if n < 2 {
            return None;
        }
        per_second(&self.samples[n - 2], &self.samples[n - 1], &f)
    }

    /// The rates of `f` per second over the newest `n` steps, oldest first.
    pub fn step_rates(&self, n: usize, f: impl Fn(&S) -> u64) -> Vec<f64> {
        let last = self.last_n(n + 1);
        last.windows(2)
            .filter_map(|w| per_second(&w[0], &w[1], &f))
            .collect()
    }
}

fn per_second<S: Sample>(from: &S, to: &S, f: &impl Fn(&S) -> u64) -> Option<f64> {
    let dt = to.t_ms() - from.t_ms();
    (dt > 0).then(|| f(to).saturating_sub(f(from)) as f64 * 1000.0 / dt as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(t_ms: i64, last_seq: u64) -> StreamSample {
        StreamSample {
            t_ms,
            last_seq,
            ..StreamSample::default()
        }
    }

    #[test]
    fn inflow_is_the_rise_of_last_seq() {
        let mut r = Ring::default();
        assert!(!r.push(7, s(0, 100)));
        assert_eq!(r.rate(|x| x.last_seq), None, "one sample has no rate");
        r.push(7, s(10_000, 150));
        assert_eq!(r.rate(|x| x.last_seq), Some(5.0));
        // A purge lowers the message count, not last_seq: the rate stays positive.
        r.push(
            7,
            StreamSample {
                messages: 0,
                ..s(20_000, 160)
            },
        );
        assert_eq!(r.rate(|x| x.last_seq), Some(1.0));
    }

    #[test]
    fn a_recreated_stream_restarts_its_history() {
        let mut r = Ring::default();
        r.push(7, s(0, 100));
        r.push(7, s(10_000, 150));
        assert!(r.push(7, s(20_000, 3)), "last_seq fell");
        assert_eq!(r.len(), 1);
        assert_eq!(r.rate(|x| x.last_seq), None, "no rate for that sample");
        r.push(7, s(30_000, 13));
        assert!(r.push(8, s(40_000, 20)), "a new created time");
        assert_eq!(r.len(), 1);
    }

    #[test]
    fn a_consumer_restarts_when_a_counter_falls() {
        let c = |t_ms, ack_floor, delivered| ConsumerSample {
            t_ms,
            ack_floor,
            delivered,
            ..ConsumerSample::default()
        };
        let mut r = Ring::default();
        r.push(1, c(0, 10, 12));
        assert!(!r.push(1, c(1, 11, 12)));
        assert!(r.push(1, c(2, 0, 0)));
    }

    #[test]
    fn one_hour_is_kept() {
        let mut r = Ring::default();
        for i in 0..=1_000 {
            r.push(0, s(i * 5_000, i as u64));
        }
        assert_eq!(r.len(), 721);
        assert_eq!(r.iter().next().unwrap().t_ms, 1_000 * 5_000 - HISTORY_MS);
        let mut sparse = Ring::default();
        sparse.push(0, s(0, 0));
        sparse.push(0, s(HISTORY_MS + 1, 1));
        assert_eq!(sparse.len(), 1);
    }

    #[test]
    fn windows_use_sample_times() {
        let mut r = Ring::default();
        // Sampled once a minute (a stream nobody expanded).
        for i in 0..10 {
            r.push(0, s(i * 60_000, (i * 60) as u64));
        }
        // Five minutes back from 9 min is the 4 min sample.
        assert_eq!(r.rise_over(300_000, |x| x.last_seq), Some(300));
        assert_eq!(r.rate_over(300_000, |x| x.last_seq), Some(1.0));
        assert_eq!(r.step_rates(3, |x| x.last_seq), [1.0, 1.0, 1.0]);
        assert_eq!(r.last_n(2).len(), 2);
        assert_eq!(
            Ring::<StreamSample>::default().rise_over(1, |x| x.last_seq),
            None
        );
    }
}

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(super) const CHANNEL_CAPACITY: usize = 64;
pub(super) const MAX_CHANGED_PATHS: usize = 64;
const MAX_LATENCY: Duration = Duration::from_millis(200);

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Changes {
    Paths(BTreeSet<String>),
    Unknown,
}

impl Changes {
    fn merge(&mut self, changes: Self) {
        let (Self::Paths(current), Self::Paths(paths)) = (&mut *self, changes) else {
            *self = Self::Unknown;
            return;
        };
        for path in paths {
            current.insert(path);
            if current.len() > MAX_CHANGED_PATHS {
                *self = Self::Unknown;
                break;
            }
        }
    }
}

pub(super) fn process_events(
    events: Receiver<Changes>,
    stop: Receiver<()>,
    overflow: Arc<AtomicBool>,
    mut emit: impl FnMut(Option<Vec<String>>),
) {
    let empty = || Changes::Paths(BTreeSet::new());
    let mut changes = empty();
    let mut last_flush = Instant::now();
    loop {
        match stop.try_recv() {
            Ok(()) | Err(TryRecvError::Disconnected) => break,
            Err(TryRecvError::Empty) => {}
        }
        let remaining = MAX_LATENCY.saturating_sub(last_flush.elapsed());
        match events.recv_timeout(remaining) {
            Ok(event) => changes.merge(event),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if overflow.swap(false, Ordering::AcqRel) {
            changes = Changes::Unknown;
        }
        if last_flush.elapsed() >= MAX_LATENCY {
            match std::mem::replace(&mut changes, empty()) {
                Changes::Unknown => emit(None),
                Changes::Paths(paths) if !paths.is_empty() => {
                    emit(Some(paths.into_iter().collect()))
                }
                Changes::Paths(_) => {}
            }
            last_flush = Instant::now();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn paths(paths: &[&str]) -> Changes {
        Changes::Paths(paths.iter().copied().map(str::to_owned).collect())
    }

    #[test]
    fn coalesces_distinct_paths_and_discards_partial_evidence() {
        let mut batch = paths(&["scenes/b.zerith", "scenes/a.zerith"]);
        batch.merge(paths(&["scenes/a.zerith", "scenes/c.zerith"]));
        assert_eq!(
            batch,
            paths(&["scenes/a.zerith", "scenes/b.zerith", "scenes/c.zerith"])
        );
        batch.merge(Changes::Unknown);
        batch.merge(paths(&["scenes/a.zerith"]));
        assert_eq!(batch, Changes::Unknown);
    }

    #[test]
    fn distinct_path_limit_falls_back_to_full_invalidation() {
        let mut batch = Changes::Paths(
            (0..MAX_CHANGED_PATHS)
                .map(|i| format!("scene{i}"))
                .collect(),
        );
        batch.merge(paths(&["scene0"]));
        assert!(matches!(batch, Changes::Paths(_)));
        batch.merge(paths(&["extra"]));
        assert_eq!(batch, Changes::Unknown);
    }

    #[test]
    fn sustained_events_flush_before_the_producer_finishes() {
        let (tx, rx) = mpsc::sync_channel(CHANNEL_CAPACITY);
        let (stop_tx, stop_rx) = mpsc::channel();
        let (emitted_tx, emitted_rx) = mpsc::channel();
        let overflow = Arc::new(AtomicBool::new(false));
        let worker_overflow = Arc::clone(&overflow);
        let worker = std::thread::spawn(move || {
            process_events(rx, stop_rx, worker_overflow, |paths| {
                emitted_tx.send(paths).unwrap();
            });
        });
        let producer = std::thread::spawn(move || {
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(700) {
                if tx.try_send(paths(&["scene.zerith"])).is_err() {
                    overflow.store(true, Ordering::Release);
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            tx
        });
        emitted_rx.recv_timeout(Duration::from_millis(600)).unwrap();
        assert!(!producer.is_finished());
        emitted_rx.recv_timeout(Duration::from_millis(600)).unwrap();
        stop_tx.send(()).unwrap();
        worker.join().unwrap();
        producer.join().unwrap();
    }

    #[test]
    fn full_queue_coalesces_and_overflow_still_invalidates() {
        let (tx, rx) = mpsc::sync_channel(CHANNEL_CAPACITY);
        for _ in 0..CHANNEL_CAPACITY {
            tx.try_send(paths(&["scene.zerith"])).unwrap();
        }
        assert!(tx.try_send(paths(&["other.zerith"])).is_err());
        let (stop_tx, stop_rx) = mpsc::channel();
        let (emitted_tx, emitted_rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            process_events(rx, stop_rx, Arc::new(AtomicBool::new(true)), |paths| {
                emitted_tx.send(paths).unwrap();
            });
        });
        assert_eq!(
            emitted_rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            None
        );
        assert!(emitted_rx.try_recv().is_err());
        stop_tx.send(()).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn stopping_discards_pending_old_project_events() {
        let (tx, rx) = mpsc::sync_channel(CHANNEL_CAPACITY);
        let (stop_tx, stop_rx) = mpsc::channel();
        tx.send(paths(&["scene.zerith"])).unwrap();
        stop_tx.send(()).unwrap();
        let mut emitted = false;
        process_events(rx, stop_rx, Arc::new(AtomicBool::new(true)), |_| {
            emitted = true;
        });
        assert!(!emitted);
    }
}

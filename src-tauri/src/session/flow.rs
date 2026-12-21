//! Output flow control between the backend and the terminal view.
//!
//! The backend counts bytes it has sent to the view; the view acknowledges
//! bytes once xterm.js has rendered them. When too much is unacknowledged the
//! session pump waits, which stops it draining the transport, which in turn
//! stops the transport reading (see `transport::local::EVENT_QUEUE`).

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use tokio::sync::Notify;

/// Above this many unacknowledged bytes the pump pauses...
pub const HIGH_WATER: usize = 512 * 1024;
/// ...and resumes once the view has caught up to this.
pub const LOW_WATER: usize = 128 * 1024;

#[derive(Default)]
pub struct Flow {
    unacked: AtomicUsize,
    released: AtomicBool,
    notify: Notify,
}

impl Flow {
    pub fn unacked(&self) -> usize {
        self.unacked.load(Ordering::Acquire)
    }

    pub fn sent(&self, bytes: usize) {
        self.unacked.fetch_add(bytes, Ordering::AcqRel);
    }

    pub fn ack(&self, bytes: usize) {
        let mut cur = self.unacked.load(Ordering::Acquire);
        let new = loop {
            let new = cur.saturating_sub(bytes);
            match self
                .unacked
                .compare_exchange_weak(cur, new, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => break new,
                Err(actual) => cur = actual,
            }
        };
        if new <= LOW_WATER {
            self.notify.notify_waiters();
        }
    }

    /// Stops all waiting for good, e.g. when the session closes.
    pub fn release(&self) {
        self.released.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }

    fn may_continue(&self, limit: usize) -> bool {
        self.released.load(Ordering::Acquire) || self.unacked() <= limit
    }

    /// Returns at once below [`HIGH_WATER`]; otherwise waits until the view
    /// has acknowledged down to [`LOW_WATER`] or the flow is released.
    pub async fn throttle(&self) {
        if self.may_continue(HIGH_WATER) {
            return;
        }
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            // Register before checking, so an ack between the check and the
            // await is not missed.
            notified.as_mut().enable();
            if self.may_continue(LOW_WATER) {
                return;
            }
            notified.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn below_high_water_does_not_wait() {
        let flow = Flow::default();
        flow.sent(HIGH_WATER);
        tokio::time::timeout(Duration::from_millis(50), flow.throttle())
            .await
            .expect("should not wait");
    }

    #[tokio::test]
    async fn waits_until_low_water() {
        let flow = Arc::new(Flow::default());
        flow.sent(HIGH_WATER + 1);
        let waiter = tokio::spawn({
            let flow = flow.clone();
            async move { flow.throttle().await }
        });

        // Let the waiter park above high water first.
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished());

        // Below high water but still above low water: keeps waiting.
        flow.ack(HIGH_WATER - LOW_WATER);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished());

        flow.ack(2);
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("should resume")
            .unwrap();
        assert_eq!(flow.unacked(), LOW_WATER - 1);
    }

    #[tokio::test]
    async fn release_wakes_waiter() {
        let flow = Arc::new(Flow::default());
        flow.sent(HIGH_WATER * 4);
        let waiter = tokio::spawn({
            let flow = flow.clone();
            async move { flow.throttle().await }
        });
        tokio::time::sleep(Duration::from_millis(10)).await;
        flow.release();
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("should resume")
            .unwrap();
    }

    #[test]
    fn ack_never_underflows() {
        let flow = Flow::default();
        flow.sent(10);
        flow.ack(100);
        assert_eq!(flow.unacked(), 0);
    }
}

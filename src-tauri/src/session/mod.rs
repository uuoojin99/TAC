//! Sessions: the running terminal sessions now; saved sessions in stage 5.

pub mod flow;
pub mod manager;

pub use manager::{SessionEvent, SessionManager, SessionSink};

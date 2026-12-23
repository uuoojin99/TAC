//! Sessions: running terminal sessions (`manager`, `flow`) and saved
//! sessions (`store`, `import`).

pub mod codec;
pub mod flow;
pub mod history;
pub mod import;
pub mod log;
pub mod manager;
pub mod snippets;
pub mod store;

pub use manager::{SessionEvent, SessionManager, SessionSink};

//! The app's log: a small `tracing` subscriber that keeps recent lines in
//! memory and in `logs/tac.log` (rotated at 1 MiB), and the export of a
//! diagnostic file with anything that looks secret masked.
//!
//! Nothing secret is logged on purpose; masking is a second line of defence.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Level, Metadata, Subscriber};

const MEMORY_LINES: usize = 5000;
const MAX_FILE: u64 = 1024 * 1024;
const MAX_LINE: usize = 2000;

struct Log {
    lines: VecDeque<String>,
    file: Option<PathBuf>,
}

fn log() -> &'static Mutex<Log> {
    static LOG: OnceLock<Mutex<Log>> = OnceLock::new();
    LOG.get_or_init(|| {
        Mutex::new(Log {
            lines: VecDeque::new(),
            file: None,
        })
    })
}

/// Our own messages from info up; other crates only warnings and errors
/// (their debug output can include protocol data).
fn wanted(meta: &Metadata<'_>) -> bool {
    let ours = meta.target().starts_with("tac");
    let level = *meta.level();
    level <= Level::WARN || (ours && level <= Level::INFO)
}

struct Collector;

struct Fields(String);

impl Visit for Fields {
    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            let _ = write!(self.0, " {value}");
        } else {
            let _ = write!(self.0, " {}={value}", field.name());
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            let _ = write!(self.0, " {value:?}");
        } else {
            let _ = write!(self.0, " {}={value:?}", field.name());
        }
    }
}

impl Subscriber for Collector {
    fn enabled(&self, meta: &Metadata<'_>) -> bool {
        wanted(meta)
    }

    fn new_span(&self, _: &Attributes<'_>) -> Id {
        // Spans are not used; every one gets the same id.
        Id::from_u64(1)
    }

    fn record(&self, _: &Id, _: &Record<'_>) {}

    fn record_follows_from(&self, _: &Id, _: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let meta = event.metadata();
        let mut fields = Fields(String::new());
        event.record(&mut fields);
        let mut line = format!(
            "{} {:<5} {}:{}",
            timestamp(SystemTime::now()),
            meta.level(),
            meta.target(),
            fields.0
        );
        if line.len() > MAX_LINE {
            let mut cut = MAX_LINE;
            while !line.is_char_boundary(cut) {
                cut -= 1;
            }
            line.truncate(cut);
        }
        write_line(line);
    }

    fn enter(&self, _: &Id) {}

    fn exit(&self, _: &Id) {}
}

fn write_line(line: String) {
    let mut log = log().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = &log.file {
        if std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_FILE) {
            let _ = std::fs::rename(path, path.with_extension("log.1"));
        }
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = writeln!(f, "{line}");
        }
    }
    if log.lines.len() >= MEMORY_LINES {
        log.lines.pop_front();
    }
    log.lines.push_back(line);
}

/// Installs the collector. Later calls do nothing.
pub fn init() {
    let _ = tracing::subscriber::set_global_default(Collector);
}

/// Starts writing to `dir/tac.log` as well.
pub fn log_to(dir: &Path) {
    if std::fs::create_dir_all(dir).is_ok() {
        log().lock().unwrap_or_else(|e| e.into_inner()).file = Some(dir.join("tac.log"));
    }
}

/// Adds a line from the web view (an unexpected error there).
pub fn note_from_view(level: &str, message: &str) {
    let level = match level {
        "error" => "ERROR",
        "warn" => "WARN",
        _ => "INFO",
    };
    let message: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_LINE)
        .collect();
    write_line(format!(
        "{} {level:<5} view: {message}",
        timestamp(SystemTime::now())
    ));
}

/// The log as it is now: older file, file, or memory when there is no file.
pub fn collect() -> String {
    let log = log().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = &log.file {
        let older = std::fs::read_to_string(path.with_extension("log.1")).unwrap_or_default();
        let now = std::fs::read_to_string(path).unwrap_or_default();
        if !now.is_empty() || !older.is_empty() {
            return older + &now;
        }
    }
    log.lines.iter().fold(String::new(), |mut out, l| {
        out.push_str(l);
        out.push('\n');
        out
    })
}

/// `YYYY-MM-DD HH:MM:SS` in UTC.
pub fn timestamp(t: SystemTime) -> String {
    let secs = t
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

const SECRET_WORDS: [&str; 9] = [
    "password",
    "passwd",
    "passphrase",
    "secret",
    "token",
    "apikey",
    "api_key",
    "authorization",
    "pwd",
];

/// Masks what could be secret or personal in `text`:
/// `password=…`-style values, private key blocks, long key-like strings and
/// the Windows user name in paths.
pub fn mask(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_key = false;
    for line in text.lines() {
        if line.contains("PRIVATE KEY-----") {
            if line.contains("BEGIN") {
                in_key = true;
                out.push_str("[private key removed]\n");
            }
            if line.contains("END") {
                in_key = false;
            }
            continue;
        }
        if in_key || line.starts_with("PuTTY-User-Key-File") || line.starts_with("Private-Lines") {
            continue;
        }
        out.push_str(&mask_line(line));
        out.push('\n');
    }
    out
}

/// `…\Users\<name>\…` → `…\Users\<user>\…`, names with spaces too.
fn mask_user_paths(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let mut out = String::with_capacity(line.len());
    let mut last = 0;
    let mut from = 0;
    while let Some(found) = lower[from..].find(r"\users\") {
        let start = from + found + r"\users\".len();
        let end = line[start..]
            .find(['\\', '"', '\'', ',', ')'])
            .map_or(line.len(), |e| start + e);
        out.push_str(&line[last..start]);
        out.push_str("<user>");
        last = end;
        from = end.max(start);
        if from >= line.len() {
            break;
        }
    }
    out.push_str(&line[last..]);
    out
}

fn mask_line(line: &str) -> String {
    let line = mask_user_paths(line);
    let mut words: Vec<String> = Vec::new();
    let mut hide_next = false;
    for word in line.split(' ') {
        let lower = word.to_ascii_lowercase();
        let scheme = lower == "bearer" || lower == "basic";
        if hide_next && !word.is_empty() {
            words.push("***".into());
            // "Authorization: Bearer xyz" hides the token after the scheme too.
            hide_next = scheme;
            continue;
        }
        if SECRET_WORDS.iter().any(|s| lower.contains(s)) {
            if let Some(at) = word.find(['=', ':']) {
                if at + 1 < word.len() {
                    words.push(format!("{}***", &word[..=at]));
                    continue;
                }
                hide_next = true;
            }
        }
        if scheme {
            hide_next = true;
        }
        words.push(mask_word(word));
    }
    words.join(" ")
}

fn mask_word(word: &str) -> String {
    // Long runs of base64 look like keys or tokens.
    let b64 = word
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '='))
        .count();
    if b64 >= 40 && b64 * 10 >= word.len() * 9 && word.chars().any(|c| c.is_ascii_digit()) {
        return "[long value removed]".into();
    }
    word.to_owned()
}

/// The diagnostic file: a header about this PC and app, then the masked log.
pub fn report(app_version: &str, settings: &str) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "TAC diagnostic log");
    let _ = writeln!(out, "created: {} UTC", timestamp(SystemTime::now()));
    let _ = writeln!(out, "version: {app_version}");
    let _ = writeln!(
        out,
        "os: {} {}",
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    if let Some(build) = crate::commands::system::windows_build() {
        let _ = writeln!(out, "windows build: {build}");
    }
    if !settings.is_empty() {
        let _ = writeln!(out, "settings: {}", mask_line(settings));
    }
    let _ = writeln!(out, "---");
    out.push_str(&mask(&collect()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn formats_utc_times() {
        let t = UNIX_EPOCH + Duration::from_secs(1_766_400_000);
        assert_eq!(timestamp(t), "2025-12-22 10:40:00");
        assert_eq!(timestamp(UNIX_EPOCH), "1970-01-01 00:00:00");
    }

    #[test]
    fn masks_secrets_and_user_names() {
        let text = "INFO tac: login password=hunter2 user=kim\n\
                    -----BEGIN OPENSSH PRIVATE KEY-----\n\
                    b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n\
                    -----END OPENSSH PRIVATE KEY-----\n\
                    WARN key=C:\\Users\\Kim Lee\\.ssh\\id_ed25519 Token: abc\n\
                    Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.x\n\
                    blob AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
        let masked = mask(text);
        assert!(!masked.contains("hunter2"), "{masked}");
        assert!(masked.contains("password=***"));
        assert!(masked.contains("user=kim"));
        assert!(masked.contains("[private key removed]"));
        assert!(!masked.contains("b3BlbnNzaC1rZXkt"));
        assert!(!masked.contains("abc"), "{masked}");
        assert!(!masked.contains("eyJhbGci"), "{masked}");
        assert!(masked.contains("[long value removed]"));
        assert!(masked.contains(r"C:\Users\<user>"), "{masked}");
    }

    #[test]
    fn keeps_recent_lines() {
        note_from_view("error", "boom\nsecond line");
        assert!(collect().contains("view: boom second line"));
    }
}

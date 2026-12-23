//! Saving a session's output to a text file ("session log"). Escape
//! sequences (colors, cursor moves, titles) are left out so the file reads
//! as plain text. The file is not encrypted; the screen says so.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

/// Longest file name stem kept from what the view sends.
const MAX_STEM: usize = 80;

/// A file name stem made safe for Windows: letters (any script), digits,
/// `-`, `_`, `.` and spaces; anything else becomes `_`.
pub fn safe_stem(stem: &str) -> String {
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ' | '@') {
                c
            } else {
                '_'
            }
        })
        .take(MAX_STEM)
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c == ' ');
    if trimmed.is_empty() {
        "session".to_owned()
    } else {
        trimmed.to_owned()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Text,
    Escape,
    /// One more byte follows (character set choice such as `ESC ( B`).
    EscapeOne,
    Csi,
    /// OSC, DCS and the like: until BEL or `ESC \`.
    Str,
    StrEscape,
}

/// Removes terminal control sequences from output, across reads.
#[derive(Clone, Copy)]
pub struct Plain(Mode);

impl Default for Plain {
    fn default() -> Self {
        Self(Mode::Text)
    }
}

impl Plain {
    pub fn push(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        for &b in bytes {
            self.0 = match self.0 {
                Mode::Text => match b {
                    0x1b => Mode::Escape,
                    b'\n' | b'\t' => {
                        out.push(b);
                        Mode::Text
                    }
                    // CR, bell, backspace and other controls.
                    0..=0x1f | 0x7f => Mode::Text,
                    _ => {
                        out.push(b);
                        Mode::Text
                    }
                },
                Mode::Escape => match b {
                    b'[' => Mode::Csi,
                    b']' | b'P' | b'_' | b'^' | b'X' => Mode::Str,
                    b'(' | b')' | b'*' | b'+' | b'#' | b'%' => Mode::EscapeOne,
                    _ => Mode::Text,
                },
                Mode::EscapeOne => Mode::Text,
                Mode::Csi => {
                    if (0x40..=0x7e).contains(&b) {
                        Mode::Text
                    } else {
                        Mode::Csi
                    }
                }
                Mode::Str => match b {
                    0x07 => Mode::Text,
                    0x1b => Mode::StrEscape,
                    _ => Mode::Str,
                },
                Mode::StrEscape => {
                    if b == b'\\' {
                        Mode::Text
                    } else {
                        Mode::Str
                    }
                }
            };
        }
    }
}

/// An open session log.
pub struct OutputLog {
    file: BufWriter<File>,
    path: PathBuf,
    plain: Plain,
    buf: Vec<u8>,
}

impl OutputLog {
    /// Creates `<dir>/<stem>.log`, adding ` (2)`, ` (3)` ... rather than
    /// replacing a file that is there.
    pub fn create(dir: &Path, stem: &str) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let stem = safe_stem(stem);
        for n in 1..1000 {
            let name = if n == 1 {
                format!("{stem}.log")
            } else {
                format!("{stem} ({n}).log")
            };
            let path = dir.join(name);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        file: BufWriter::new(file),
                        path,
                        plain: Plain::default(),
                        buf: Vec::new(),
                    })
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "too many logs",
        ))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Adds output (UTF-8). Returns `false` if the file can no longer be written.
    pub fn write(&mut self, bytes: &[u8]) -> bool {
        self.buf.clear();
        self.plain.push(bytes, &mut self.buf);
        self.file.write_all(&self.buf).is_ok() && self.file.flush().is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(chunks: &[&[u8]]) -> String {
        let mut p = Plain::default();
        let mut out = Vec::new();
        for c in chunks {
            p.push(c, &mut out);
        }
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn strips_escapes_across_reads() {
        assert_eq!(
            plain(&[
                b"\x1b[1;32muser@host\x1b[0m:~$ ls\r\n",
                b"\x1b]0;title\x07a.txt  \x1b[",
                b"34mdir\x1b[0m\r\n\x1b(B\x1b]7;file://h/x\x1b\\ok\x07\n",
            ]),
            "user@host:~$ ls\na.txt  dir\nok\n"
        );
        assert_eq!(plain(&["한글\r\n".as_bytes()]), "한글\n");
    }

    #[test]
    fn safe_names_and_no_overwrite() {
        assert_eq!(safe_stem("root@web:22/../x"), "root@web_22_.._x");
        assert_eq!(safe_stem("..."), "session");
        assert_eq!(safe_stem("운영 서버_20261223"), "운영 서버_20261223");

        let dir = std::env::temp_dir().join(format!("tac-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut a = OutputLog::create(&dir, "s").unwrap();
        assert!(a.write(b"\x1b[31mhi\x1b[0m\r\n"));
        let b = OutputLog::create(&dir, "s").unwrap();
        assert_eq!(b.path().file_name().unwrap(), "s (2).log");
        drop(a);
        assert_eq!(fs::read_to_string(dir.join("s.log")).unwrap(), "hi\n");
        let _ = fs::remove_dir_all(&dir);
    }
}

//! Diagnostics (Spec: DIA-1): a small log the owner reads in Skipan →
//! Diagnostics and passes on: syncs and reads that failed, model replies
//! that could not be read, startup time, uncaught errors, panics. Adapted
//! from madsbuch/learn-polish. Kept in a file beside the database (one JSON
//! object per line), so anything can write to it without the database,
//! including when the database will not open, and it survives restarts.
//! Only the newest entries are kept.
//!
//! On Android, stderr goes nowhere; this is where such notes belong.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

static PATH: OnceLock<PathBuf> = OnceLock::new();
static WRITING: Mutex<()> = Mutex::new(());
static STARTED: OnceLock<std::time::Instant> = OnceLock::new();

/// Entries kept. Spec: diagnostics.keep
pub const KEEP: usize = 300;
/// The longest message kept, in characters.
pub const MESSAGE: usize = 2400;
pub const FILE: &str = "diagnostics.jsonl";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    /// Unix seconds.
    pub at: i64,
    /// What it is about: "garmin", "mimir", "documents", "store", "timing", "uncaught", "panic"…
    pub kind: String,
    pub message: String,
}

/// Marks the app's start (the first thing it does).
pub fn started() {
    let _ = STARTED.set(std::time::Instant::now());
}

/// Milliseconds since the app started.
pub fn since_start() -> u128 {
    STARTED.get().map_or(0, |t| t.elapsed().as_millis())
}

/// Where the log lives: beside the database. Called once, when the app knows its folder.
pub fn init(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    let _ = PATH.set(dir.join(FILE));
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// Notes something. Never fails: a note that cannot be written is printed instead.
pub fn note(kind: &str, message: impl Into<String>) {
    let kind: String = kind.chars().take(40).collect();
    let message: String = message.into().chars().take(MESSAGE).collect();
    let entry = Entry { at: now(), kind: if kind.is_empty() { "error".into() } else { kind }, message };
    eprintln!("{}: {}", entry.kind, entry.message);
    let Some(path) = PATH.get() else { return };
    write(path, &entry);
}

fn write(path: &Path, entry: &Entry) {
    let _lock = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let Ok(line) = serde_json::to_string(entry) else { return };
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
    trim(path);
}

/// Keeps the file to the newest entries, once it has grown well past them.
fn trim(path: &Path) {
    let Ok(text) = std::fs::read_to_string(path) else { return };
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= KEEP * 2 {
        return;
    }
    let kept = lines[lines.len() - KEEP..].join("\n") + "\n";
    let _ = std::fs::write(path, kept);
}

fn read(path: &Path) -> Vec<Entry> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut list: Vec<Entry> = text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect();
    list.reverse();
    list.truncate(KEEP);
    list
}

/// The entries, newest first.
pub fn entries() -> Vec<Entry> {
    PATH.get().map(|p| read(p)).unwrap_or_default()
}

/// Empties the log.
pub fn clear() {
    if let Some(path) = PATH.get() {
        let _lock = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let _ = std::fs::remove_file(path);
    }
}

/// Every panic goes in the log too (with where it happened), then on to the default handler.
pub fn note_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let place = info.location().map(|l| format!(" at {}:{}", l.file(), l.line())).unwrap_or_default();
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "a panic".into());
        note("panic", format!("{message}{place}"));
        default(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_kept_newest_first_trimmed_and_cleared() {
        let dir = std::env::temp_dir().join(format!("varg-diagnostics-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join(FILE);
        write(&path, &Entry { at: 1, kind: "garmin".into(), message: "first".into() });
        write(&path, &Entry { at: 2, kind: "mimir".into(), message: "second".into() });
        let list = read(&path);
        assert_eq!(list.iter().map(|e| e.message.as_str()).collect::<Vec<_>>(), ["second", "first"]);
        for n in 0..(KEEP * 2 + 5) {
            write(&path, &Entry { at: 3, kind: "timing".into(), message: format!("n{n}") });
        }
        let list = read(&path);
        assert_eq!(list.len(), KEEP);
        assert_eq!(list[0].message, format!("n{}", KEEP * 2 + 4));
        assert!(!list.iter().any(|e| e.message == "first"), "the oldest went");
        // A line that is not an entry is skipped, not fatal.
        std::fs::write(&path, "not json\n{\"at\":5,\"kind\":\"x\",\"message\":\"ok\"}\n").expect("write");
        assert_eq!(read(&path).len(), 1);
    }
}

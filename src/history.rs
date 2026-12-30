//! Saved sessions: listing, loading, searching and token totals.
use chrono::{DateTime, Local, NaiveTime, TimeZone};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub fn config_dir() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| crate::home().join(".claude"))
}
fn projects_dir() -> PathBuf { config_dir().join("projects") }

pub fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// Text the CLI injects on the user's behalf, which should not be shown.
fn is_injected(text: &str) -> bool {
    let t = text.trim_start();
    ["<command-", "<local-command", "<system-reminder"].iter().any(|p| t.starts_with(p))
}

/// Call `f` for each entry until it returns false.
fn each_entry(file: &Path, f: impl FnMut(Value) -> bool) { each_matching(file, |_| true, f) }

/// The same, parsing only the lines `wanted` accepts.
fn each_matching(file: &Path, wanted: impl Fn(&[u8]) -> bool, mut f: impl FnMut(Value) -> bool) {
    let Ok(handle) = File::open(file) else { return };
    for line in BufReader::new(handle).split(b'\n').map_while(Result::ok) {
        if !wanted(&line) { continue; }
        if let Ok(v) = serde_json::from_slice(&line) {
            if !f(v) { break; }
        }
    }
}

#[derive(Clone)]
pub struct Summary {
    pub id: String,
    pub file: PathBuf,
    pub cwd: String,
    pub title: String,
    pub updated: u64,
}

impl Summary {
    pub fn json(&self) -> Value {
        json!({ "id": self.id, "file": self.file, "cwd": self.cwd, "title": self.title, "updated": self.updated })
    }
}

static CACHE: Mutex<Option<HashMap<PathBuf, (u64, Option<Summary>)>>> = Mutex::new(None);

fn summarize(file: &Path, updated: u64) -> Option<Summary> {
    if let Some((t, hit)) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(file) {
        if *t == updated { return hit.clone(); }
    }
    let (mut cwd, mut title, mut first) = (String::new(), String::new(), String::new());
    // Long histories are mostly replies: once the folder and first message are
    // known, only lines that can carry a title are worth parsing.
    let known = std::cell::Cell::new(false);
    let has = |line: &[u8], what: &[u8]| line.windows(what.len()).any(|w| w == what);
    each_matching(file, |line| !known.get() || has(line, b"-title") || has(line, b"\"summary\""), |e| {
        if cwd.is_empty() { cwd = e["cwd"].as_str().unwrap_or("").to_string(); }
        match e["type"].as_str() {
            Some("custom-title") => if let Some(t) = e["customTitle"].as_str() { title = t.to_string() },
            Some("ai-title") => if title.is_empty() { title = e["aiTitle"].as_str().unwrap_or("").to_string() },
            Some("summary") => if title.is_empty() { title = e["summary"].as_str().unwrap_or("").to_string() },
            Some("user") if first.is_empty() && e["isMeta"] != true && e["isSidechain"] != true => {
                let t = text_of(&e["message"]["content"]).trim().to_string();
                if !t.is_empty() && !is_injected(&t) { first = t; }
            }
            _ => {}
        }
        known.set(!cwd.is_empty() && !first.is_empty());
        true
    });
    let label: String = if title.is_empty() { &first } else { &title }.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    let info = (!label.is_empty()).then(|| Summary {
        id: file.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string(),
        file: file.to_path_buf(),
        cwd,
        title: label,
        updated,
    });
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(file.to_path_buf(), (updated, info.clone()));
    info
}

fn transcripts() -> Vec<(u64, PathBuf)> {
    let mut out = Vec::new();
    for dir in fs::read_dir(projects_dir()).into_iter().flatten().flatten() {
        for f in fs::read_dir(dir.path()).into_iter().flatten().flatten() {
            let path = f.path();
            let name = f.file_name().to_string_lossy().to_string();
            if !name.ends_with(".jsonl") || name.starts_with("agent-") { continue; }
            let Ok(modified) = f.metadata().and_then(|m| m.modified()) else { continue };
            out.push((modified.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0), path));
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out
}

pub fn list(limit: usize) -> Vec<Summary> {
    transcripts().into_iter().take(limit).filter_map(|(t, f)| summarize(&f, t)).collect()
}

/// Resolve a transcript path, refusing anything outside the projects folder.
pub fn check_transcript(file: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(file);
    let plain = p.components().all(|c| !matches!(c, Component::ParentDir | Component::CurDir));
    if plain && p.starts_with(projects_dir()) && file.ends_with(".jsonl") { Ok(p) } else { Err("not a transcript".into()) }
}

pub fn load(file: &str) -> Result<Vec<Value>, String> {
    let mut messages = Vec::new();
    each_entry(&check_transcript(file)?, |e| {
        let kind = e["type"].as_str().unwrap_or("");
        // A message sent while a task was running is saved as a queued command.
        let queued = &e["attachment"];
        if kind == "attachment" && queued["type"] == "queued_command" && queued["commandMode"] == "prompt" {
            let content = match &queued["prompt"] { Value::String(t) => json!([{ "type": "text", "text": t }]), other => other.clone() };
            if !is_injected(&text_of(&content)) {
                messages.push(json!({ "type": "user", "message": { "role": "user", "content": content }, "uuid": Value::Null }));
            }
            return true;
        }
        if (kind != "user" && kind != "assistant") || e["isMeta"] == true || e["isSidechain"] == true || e["message"].is_null() { return true; }
        if kind == "user" && is_injected(&text_of(&e["message"]["content"])) { return true; }
        messages.push(json!({ "type": kind, "message": e["message"], "uuid": e["uuid"] }));
        true
    });
    Ok(messages)
}

/// Sessions whose messages contain the text, newest first, with a snippet.
pub fn search(query: &str) -> Vec<(Summary, String)> {
    let q = query.trim().to_lowercase();
    let mut out = Vec::new();
    if q.chars().count() < 3 { return out; }
    for s in list(300) {
        let mut found = None;
        each_entry(&s.file, |e| {
            if (e["type"] != "user" && e["type"] != "assistant") || e["isMeta"] == true { return true; }
            let text = text_of(&e["message"]["content"]);
            let lower = text.to_lowercase();
            let Some(at) = lower.find(&q) else { return true };
            if is_injected(&text) { return true; }
            let start = lower[..at].chars().count().saturating_sub(40);
            found = Some(text.chars().skip(start).take(q.chars().count() + 100).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "));
            false
        });
        if let Some(snippet) = found { out.push((s, snippet)); }
        if out.len() >= 30 { break; }
    }
    out
}

fn midnight(d: DateTime<Local>) -> i64 {
    Local.from_local_datetime(&d.date_naive().and_time(NaiveTime::MIN)).earliest().map(|x| x.timestamp_millis()).unwrap_or(0)
}

/// Tokens per local day across all saved sessions, oldest first.
pub fn usage_stats(days: i64) -> Vec<Value> {
    let since = midnight(Local::now()) - (days - 1) * 86_400_000;
    let mut seen = HashSet::new();
    let mut by_day: BTreeMap<i64, [u64; 3]> = BTreeMap::new();
    for (modified, file) in transcripts() {
        if (modified as i64) < since { continue; }
        each_entry(&file, |e| {
            let u = &e["message"]["usage"];
            if e["type"] != "assistant" || u.is_null() { return true; }
            let Some(at) = e["timestamp"].as_str().and_then(|t| DateTime::parse_from_rfc3339(t).ok()) else { return true };
            // One reply is written as several entries sharing an id.
            if at.timestamp_millis() < since || !seen.insert(e["message"]["id"].to_string()) { return true; }
            let n = |k: &str| u[k].as_u64().unwrap_or(0);
            let row = by_day.entry(midnight(at.with_timezone(&Local))).or_default();
            row[0] += n("input_tokens") + n("cache_creation_input_tokens");
            row[1] += n("output_tokens");
            row[2] += n("cache_read_input_tokens");
            true
        });
    }
    by_day.into_iter().map(|(day, r)| json!({ "day": day, "input": r[0], "output": r[1], "cached": r[2] })).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_loads_and_searches() {
        let tmp = std::env::temp_dir().join(format!("xenon-history-{}", std::process::id()));
        let dir = tmp.join("projects/p");
        fs::create_dir_all(&dir).unwrap();
        std::env::set_var("CLAUDE_CONFIG_DIR", &tmp);
        let file = dir.join("abc.jsonl");
        let lines = [
            json!({ "type": "user", "cwd": "/w", "message": { "content": "<command-name>/x</command-name>" } }),
            json!({ "type": "user", "cwd": "/w", "message": { "content": "fix the bug" } }),
            json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": "ok" }] } }),
        ];
        fs::write(&file, lines.map(|l| l.to_string()).join("\n") + "\nnot json\n").unwrap();
        let s = &list(10)[0];
        assert_eq!((s.id.as_str(), s.cwd.as_str(), s.title.as_str()), ("abc", "/w", "fix the bug"));
        assert_eq!(load(file.to_str().unwrap()).unwrap().len(), 2);
        assert_eq!(search("the bug")[0].0.id, "abc");
        assert!(check_transcript("/etc/passwd").is_err());
        assert!(check_transcript(&format!("{}/projects/p/../../x.jsonl", tmp.display())).is_err());
        fs::remove_dir_all(tmp).unwrap();
    }
}

//! What the code panels need: git history, keeping or undoing hunks, tests.
use crate::project::{git, run};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn done(ok: bool, out: String, err: String) -> Result<String, String> {
    if ok { Ok(out) } else { Err(err.trim().chars().take(400).collect()) }
}

fn read(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let r = git(cwd, args, &[]);
    done(r.ok, r.out.chars().take(600_000).collect(), r.err)
}

/// Changed files, for the marks in the file tree: path -> M, A, D or ?.
pub fn status(cwd: &Path) -> Value {
    let top = git(cwd, &["rev-parse", "--show-prefix"], &[]).out.trim().to_string();
    let r = git(cwd, &["status", "--porcelain", "-z", "--untracked-files=all"], &[]);
    let mut map = serde_json::Map::new();
    let mut parts = r.out.split('\0');
    while let Some(entry) = parts.next() {
        if entry.len() < 4 { continue; }
        let (code, path) = entry.split_at(3);
        if code.starts_with('R') || code.starts_with('C') { parts.next(); } // the old name
        let Some(path) = path.strip_prefix(top.as_str()) else { continue };
        let letter = code.trim().chars().next().unwrap_or('M').to_string();
        map.insert(path.to_string(), json!(letter));
    }
    Value::Object(map)
}

/// Changes not yet accepted: the working tree against the index.
pub fn unaccepted(cwd: &Path) -> Result<Value, String> {
    let diff = read(cwd, &["diff", "--no-ext-diff", "--no-textconv", "--no-color"])?;
    let new = read(cwd, &["ls-files", "--others", "--exclude-standard"])?;
    Ok(json!({ "diff": diff, "new": new.lines().take(200).collect::<Vec<_>>() }))
}

/// Accept a hunk (stage it) or reject it (take it back out of the file).
pub fn hunk(cwd: &Path, patch: &str, accept: bool) -> Result<(), String> {
    let top = read(cwd, &["rev-parse", "--show-toplevel"])?;
    let args: &[&str] = if accept { &["apply", "--cached", "--whitespace=nowarn", "-"] } else { &["apply", "--reverse", "--whitespace=nowarn", "-"] };
    let r = run("git", args, Path::new(top.trim()), &[], Some(patch));
    done(r.ok, r.out, r.err).map(|_| ())
}

pub fn accept_file(cwd: &Path, file: &str) -> Result<(), String> {
    read(cwd, &["add", "--", file]).map(|_| ())
}

pub fn history(cwd: &Path) -> Result<Value, String> {
    let out = read(cwd, &["log", "-n", "300", "--date=relative", "--format=%h%x09%an%x09%ad%x09%s"])?;
    Ok(json!(out.lines().filter_map(|l| {
        let mut p = l.splitn(4, '\t');
        Some(json!({ "hash": p.next()?, "author": p.next()?, "when": p.next()?, "subject": p.next().unwrap_or("") }))
    }).collect::<Vec<_>>()))
}

pub fn show(cwd: &Path, hash: &str) -> Result<String, String> {
    if hash.is_empty() || !hash.chars().all(|c| c.is_ascii_hexdigit()) { return Err("not a commit".into()); }
    read(cwd, &["show", "--no-ext-diff", "--no-textconv", "--no-color", "--stat", "--patch", hash, "--"])
}

pub fn graph(cwd: &Path) -> Result<String, String> {
    read(cwd, &["log", "--graph", "--all", "--oneline", "--decorate", "--no-color", "-n", "300"])
}

/// The commands that test and build this project, judged by what is in it.
pub fn commands(cwd: &Path) -> Value {
    let has = |f: &str| cwd.join(f).is_file();
    let text = |f: &str| fs::read_to_string(cwd.join(f)).unwrap_or_default();
    let (test, check) = if has("Cargo.toml") {
        ("cargo test", "cargo build")
    } else if has("package.json") {
        let scripts = serde_json::from_str::<Value>(&text("package.json")).unwrap_or(Value::Null);
        let script = |n: &str| scripts["scripts"][n].is_string();
        (if script("test") { "npm test" } else { "" }, if script("build") { "npm run build" } else if script("lint") { "npm run lint" } else { "" })
    } else if has("go.mod") {
        ("go test ./...", "go vet ./...")
    } else if has("pyproject.toml") || has("pytest.ini") || has("setup.py") || cwd.join("tests").is_dir() {
        ("pytest -q", "python -m compileall -q .")
    } else if text("Makefile").lines().any(|l| l.starts_with("test:")) {
        ("make test", "make")
    } else {
        ("", if has("Makefile") { "make" } else { "" })
    };
    json!({ "test": test, "check": check })
}

/// Run the test or build command and return what it printed.
pub fn execute(cwd: &Path, command: &str) -> Value {
    let r = run("timeout", &["900", "sh", "-c", &format!("({command}) 2>&1")], cwd, &[("NO_COLOR", Path::new("1"))], None);
    let skip = r.out.chars().count().saturating_sub(200_000);
    json!({ "ok": r.ok, "out": r.out.chars().skip(skip).collect::<String>() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hunks_can_be_accepted_and_rejected() {
        let t = std::env::temp_dir().join(format!("xenon-code-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        fs::create_dir_all(&t).unwrap();
        for args in [&["init", "-q"][..], &["config", "user.email", "t@t"], &["config", "user.name", "t"]] { read(&t, args).unwrap(); }
        fs::write(t.join("a.txt"), "one\n").unwrap();
        read(&t, &["add", "a.txt"]).unwrap();
        read(&t, &["commit", "-qm", "first"]).unwrap();
        fs::write(t.join("a.txt"), "two\n").unwrap();
        assert_eq!(status(&t)["a.txt"], "M");
        let patch = unaccepted(&t).unwrap()["diff"].as_str().unwrap().to_string();
        hunk(&t, &patch, false).unwrap();
        assert_eq!(fs::read_to_string(t.join("a.txt")).unwrap(), "one\n");
        fs::write(t.join("a.txt"), "three\n").unwrap();
        let patch = unaccepted(&t).unwrap()["diff"].as_str().unwrap().to_string();
        hunk(&t, &patch, true).unwrap();
        assert_eq!(unaccepted(&t).unwrap()["diff"], "");
        assert_eq!(history(&t).unwrap()[0]["subject"], "first");
        assert!(show(&t, "--all").is_err());
        let _ = fs::remove_dir_all(t);
    }
}

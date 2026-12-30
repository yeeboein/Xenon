//! Running programs, and git work on the project folder.
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

pub struct Output {
    pub ok: bool,
    pub out: String,
    pub err: String,
}

impl Output {
    pub fn json(&self) -> Value { json!({ "ok": self.ok, "out": self.out, "err": self.err }) }
}

/// Run a program without a shell, with a three minute limit.
pub fn run(cmd: &str, args: &[&str], cwd: &Path, env: &[(&str, &Path)], input: Option<&str>) -> Output {
    let fail = |e: String| Output { ok: false, out: String::new(), err: e };
    let mut c = Command::new(cmd);
    c.args(args).current_dir(cwd).stdout(Stdio::piped()).stderr(Stdio::piped())
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    for (k, v) in env { c.env(k, v); }
    let mut child = match c.spawn() { Ok(c) => c, Err(e) => return fail(format!("{cmd}: {e}")) };
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let text = text.to_string();
        thread::spawn(move || { let _ = stdin.write_all(text.as_bytes()); });
    }
    let drain = |mut r: Box<dyn Read + Send>| thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = r.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    let out = drain(Box::new(child.stdout.take().unwrap()));
    let err = drain(Box::new(child.stderr.take().unwrap()));
    let deadline = Instant::now() + Duration::from_secs(180);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
            _ => { let _ = child.kill(); let _ = child.wait(); return fail(format!("{cmd} took too long")); }
        }
    };
    Output { ok: status.success(), out: out.join().unwrap_or_default(), err: err.join().unwrap_or_default() }
}

pub fn git(cwd: &Path, args: &[&str], env: &[(&str, &Path)]) -> Output {
    let mut all = vec!["-c", "core.fsmonitor=false"];
    all.extend_from_slice(args);
    run("git", &all, cwd, env, None)
}

fn must(o: Output) -> Result<String, String> {
    if o.ok { Ok(o.out) } else { Err(if o.err.trim().is_empty() { "git failed".into() } else { o.err.trim().to_string() }) }
}

/// A private index file, removed afterwards.
fn with_index<T>(f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!("xenon-index-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = f(&dir.join("index"));
    let _ = fs::remove_dir_all(dir);
    result
}

/// Where snapshots of folders that are not git repositories are kept.
pub static SHADOW: OnceLock<PathBuf> = OnceLock::new();

fn shadow_dir(root: &Path) -> Option<PathBuf> {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    root.hash(&mut hasher);
    Some(SHADOW.get()?.join(format!("{:016x}", hasher.finish())))
}

/// git in `root`, using the hidden snapshot repository when it has no own one.
fn within(root: &Path, args: &[&str], index: Option<&Path>) -> Output {
    let shadow = shadow_dir(root).filter(|d| d.is_dir() && !git(root, &["rev-parse", "--show-toplevel"], &[]).ok);
    let mut env: Vec<(&str, &Path)> = Vec::new();
    if let Some(dir) = &shadow { env.extend([("GIT_DIR", dir.as_path()), ("GIT_WORK_TREE", root)]); }
    if let Some(i) = index { env.push(("GIT_INDEX_FILE", i)); }
    git(root, args, &env)
}

/// Too large a folder is not worth copying before every message.
fn small(dir: &Path, depth: u8, files: &mut u32, bytes: &mut u64) -> bool {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            if HEAVY.iter().any(|h| e.file_name() == *h) { continue; }
            if depth > 12 || !small(&e.path(), depth + 1, files, bytes) { return false; }
        } else {
            *files += 1;
            *bytes += meta.len();
        }
        if *files > 4000 || *bytes > 100_000_000 { return false; }
    }
    true
}

const HEAVY: [&str; 6] = ["node_modules", "target", ".venv", "venv", "__pycache__", ".cache"];

/// Make the hidden repository for a plain folder, if the folder is small enough.
fn make_shadow(folder: &Path) -> Result<bool, String> {
    let Some(dir) = shadow_dir(folder) else { return Ok(false) };
    if folder.parent().is_none() || !small(folder, 0, &mut 0, &mut 0) { return Ok(false); }
    if !dir.is_dir() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        must(git(folder, &["init", "-q"], &[("GIT_DIR", &dir), ("GIT_WORK_TREE", folder)]))?;
        fs::create_dir_all(dir.join("info")).map_err(|e| e.to_string())?;
        fs::write(dir.join("info/exclude"), HEAVY.map(|h| format!("{h}/\n")).concat()).map_err(|e| e.to_string())?;
    }
    Ok(true)
}

/// Record the working tree as a git tree object without touching the user's index.
/// Returns the folder's root and the tree, or None if it cannot be recorded.
pub fn snapshot(cwd: &Path) -> Result<Option<(PathBuf, String)>, String> {
    let top = git(cwd, &["rev-parse", "--show-toplevel"], &[]);
    let root = if top.ok {
        PathBuf::from(top.out.trim_end_matches('\n'))
    } else if make_shadow(cwd)? {
        cwd.to_path_buf()
    } else {
        return Ok(None);
    };
    with_index(|index| {
        let real = root.join(must(within(&root, &["rev-parse", "--git-path", "index"], None))?.trim_end_matches('\n'));
        if real.exists() { fs::copy(real, index).map_err(|e| e.to_string())?; }
        must(within(&root, &["add", "-A"], Some(index)))?;
        let tree = must(within(&root, &["write-tree"], Some(index)))?.trim().to_string();
        Ok(Some((root.clone(), tree)))
    })
}

pub struct Changes {
    pub root: PathBuf,
    pub now: String,
    pub files: Vec<(String, String)>,
}

/// Files that differ between a snapshot and the folder as it is now.
pub fn changes(cwd: &Path, tree: &str) -> Result<Changes, String> {
    if tree.len() < 40 || !tree.chars().all(|c| c.is_ascii_hexdigit()) { return Err("bad snapshot".into()); }
    let (root, now) = snapshot(cwd)?.ok_or("This folder cannot be restored")?;
    let out = must(within(&root, &["diff-tree", "-r", "-z", "--no-renames", "--name-status", tree, &now], None))?;
    let parts: Vec<&str> = out.split('\0').collect();
    let files = parts.chunks_exact(2).map(|p| (p[0].to_string(), p[1].to_string())).collect();
    Ok(Changes { root, now, files })
}

/// Put files back as they were. Returns how many changed and a snapshot of what was replaced.
pub fn restore(cwd: &Path, tree: &str) -> Result<(usize, String), String> {
    let c = changes(cwd, tree)?;
    for (_, file) in c.files.iter().filter(|f| f.0 == "A") {
        let _ = fs::remove_file(c.root.join(file));
    }
    let bring: Vec<&str> = c.files.iter().filter(|f| f.0 != "A").map(|f| f.1.as_str()).collect();
    if !bring.is_empty() {
        with_index(|index| {
            must(within(&c.root, &["read-tree", tree], Some(index)))?;
            let mut args = vec!["checkout-index", "-f", "--"];
            args.extend(&bring);
            must(within(&c.root, &args, Some(index)))
        })?;
    }
    Ok((c.files.len(), c.now))
}

/// Keep commit messages free of attribution lines.
pub fn clean_message(text: &str) -> String {
    text.lines().filter(|l| {
        let l = l.trim_start().to_lowercase();
        !(l.starts_with("```") || ["co-authored-by:", "signed-off-by:", "claude-session:", "🤖", "generated with"].iter().any(|p| l.starts_with(p)))
    }).collect::<Vec<_>>().join("\n").trim().to_string()
}

pub fn suggest_message(cwd: &Path, bin: &str) -> Result<String, String> {
    let status = must(git(cwd, &["status", "--porcelain"], &[]))?;
    let diff: String = git(cwd, &["diff", "--no-ext-diff", "--no-textconv", "HEAD"], &[]).out.chars().take(60_000).collect();
    let prompt = "Write a git commit message for the changes on standard input. Reply with the message only: a short summary line, then optionally a blank line and brief details. No attribution lines.";
    let r = run(bin, &["-p", prompt, "--model", "haiku", "--tools", "", "--no-session-persistence"], cwd, &[], Some(&format!("{status}\n{diff}")));
    if r.ok { Ok(clean_message(&r.out)) } else { Err(r.err.trim().chars().take(400).collect()) }
}

pub fn commit(cwd: &Path, message: &str) -> Result<String, String> {
    if message.trim().is_empty() { return Err("Write a commit message first.".into()); }
    must(git(cwd, &["add", "-A"], &[]))?;
    must(git(cwd, &["commit", "-m", message], &[]))
}

pub fn diff(cwd: &Path) -> Value {
    let status = git(cwd, &["status", "--porcelain", "--untracked-files=all"], &[]);
    if !status.ok { return json!({ "repo": false }); }
    let head = git(cwd, &["rev-parse", "--verify", "HEAD"], &[]).ok;
    let diff = git(cwd, &["diff", "--no-ext-diff", "--no-textconv", if head { "HEAD" } else { "--cached" }], &[]);
    json!({ "repo": true, "status": status.out, "diff": diff.out.chars().take(600_000).collect::<String>() })
}

/// Project files for the @ picker.
pub fn list_files(cwd: &Path) -> Vec<String> {
    let r = git(cwd, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"], &[]);
    if r.ok { return r.out.split('\0').filter(|s| !s.is_empty()).take(20_000).map(String::from).collect(); }
    fn walk(root: &Path, rel: &Path, depth: u8, out: &mut Vec<String>) {
        for e in fs::read_dir(root.join(rel)).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if out.len() >= 3000 || name.starts_with('.') || name == "node_modules" || name == "target" { continue; }
            let path = rel.join(&name);
            match e.file_type() {
                Ok(t) if t.is_dir() => if depth < 3 { walk(root, &path, depth + 1, out) },
                _ => out.push(path.to_string_lossy().into_owned()),
            }
        }
    }
    let mut out = Vec::new();
    walk(cwd, Path::new(""), 0, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undo_restores_files_without_touching_the_index() {
        let repo = std::env::temp_dir().join(format!("xenon-repo-{}", std::process::id()));
        fs::create_dir_all(&repo).unwrap();
        let g = |a: &[&str]| {
            let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
            all.extend_from_slice(a);
            must(git(&repo, &all, &[])).unwrap()
        };
        let put = |f: &str, t: &str| fs::write(repo.join(f), t).unwrap();
        let read = |f: &str| fs::read_to_string(repo.join(f)).unwrap();
        g(&["init", "-q"]);
        put("a", "1"); put("b", "2");
        g(&["add", "-A"]); g(&["commit", "-qm", "i"]);
        put("a", "mine"); put("untracked", "keep");
        let (_, before) = snapshot(&repo).unwrap().unwrap();
        put("a", "changed"); fs::remove_file(repo.join("b")).unwrap(); put("new file", "x"); put("untracked", "clobbered");
        let (_, redo) = restore(&repo, &before).unwrap();
        assert_eq!((read("a"), read("b"), read("untracked")), ("mine".into(), "2".into(), "keep".into()));
        assert!(!repo.join("new file").exists());
        assert_eq!(g(&["diff", "--cached"]), "");
        restore(&repo, &redo).unwrap();
        assert_eq!(read("new file"), "x");
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn messages_lose_attribution_lines() {
        assert_eq!(clean_message("Fix bug\n\nCo-Authored-By: X <x@y>\n🤖 Generated with Y"), "Fix bug");
    }
}

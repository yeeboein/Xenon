//! Adding skills: pasted code, a folder, or a git repository.
use crate::history::config_dir;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub fn dir() -> PathBuf { config_dir().join("skills") }

fn slug(name: &str) -> Result<String, String> {
    let s: String = name.trim().to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if s.is_empty() || s.len() > 64 { Err("Give the skill a short name".into()) } else { Ok(s) }
}

/// A `key: value` entry from the block at the top of a SKILL.md, joining the
/// indented lines of a value written over several of them.
pub fn field(text: &str, key: &str) -> String {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") { return String::new(); }
    let mut lines = lines.take_while(|l| l.trim() != "---");
    let Some(first) = lines.find_map(|l| l.strip_prefix(key)?.strip_prefix(':')) else { return String::new() };
    let mut value = first.trim().to_string();
    if value.is_empty() || value.starts_with(['>', '|']) {
        value = lines.take_while(|l| l.starts_with([' ', '\t']) || l.is_empty()).map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
    }
    value.trim_matches(['"', '\'']).to_string()
}

/// Save pasted skill text. `replace` is needed to overwrite one that exists.
pub fn save(root: &Path, name: &str, text: &str, replace: bool) -> Result<String, String> {
    if text.trim().is_empty() { return Err("Paste the skill's text first".into()); }
    let given = if name.trim().is_empty() { field(text, "name") } else { name.to_string() };
    let name = slug(&given)?;
    let file = root.join(&name).join("SKILL.md");
    if file.exists() && !replace { return Err(format!("A skill called {name} already exists")); }
    // The description is how Claude decides when to use a skill, so always have one.
    let full = if field(text, "description").is_empty() && !text.trim_start().starts_with("---") {
        let first = text.lines().map(|l| l.trim_start_matches('#').trim()).find(|l| !l.is_empty()).unwrap_or(&name);
        format!("---\nname: {name}\ndescription: {}\n---\n\n{text}", first.chars().take(200).collect::<String>())
    } else {
        text.to_string()
    };
    fs::create_dir_all(root.join(&name)).map_err(|e| e.to_string())?;
    fs::write(file, full).map_err(|e| e.to_string())?;
    Ok(name)
}

fn walk(dir: &Path, depth: u8, out: &mut Vec<Value>) {
    if let Ok(text) = fs::read_to_string(dir.join("SKILL.md")) {
        let folder = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let name = field(&text, "name");
        out.push(json!({ "name": if name.is_empty() { folder } else { name }, "description": field(&text, "description"), "path": dir }));
        return;
    }
    if depth == 0 || out.len() > 300 { return; }
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_type().is_ok_and(|t| t.is_dir()) && e.file_name() != ".git" { walk(&e.path(), depth - 1, out); }
    }
}

/// The skills inside a folder.
pub fn find(folder: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    walk(folder, 4, &mut out);
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    out
}

/// Fetch a repository into the cache and list the skills in it.
pub fn fetch(source: &str, cache: &Path) -> Result<Vec<Value>, String> {
    let url = crate::extras::clone_url(source)?;
    let into = cache.join(slug(&url).unwrap_or_else(|_| "repo".into()));
    let _ = fs::remove_dir_all(&into);
    fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let r = crate::project::run("git", &["clone", "--depth", "1", "--", &url, &into.to_string_lossy()], cache, &[("GIT_TERMINAL_PROMPT", Path::new("0"))], None);
    if !r.ok { return Err(r.err.trim().chars().take(400).collect()); }
    let found = find(&into);
    if found.is_empty() { Err("No SKILL.md files in that repository".into()) } else { Ok(found) }
}

/// Copy regular files only: a link in a downloaded skill could point at your private files.
pub fn copy(from: &Path, to: &Path, budget: &mut u64) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for e in fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
        let kind = e.file_type().map_err(|e| e.to_string())?;
        if kind.is_dir() && e.file_name() != ".git" {
            copy(&e.path(), &to.join(e.file_name()), budget)?;
        } else if kind.is_file() {
            *budget = budget.checked_sub(e.metadata().map_err(|e| e.to_string())?.len()).ok_or("That skill is larger than 30 MB")?;
            fs::copy(e.path(), to.join(e.file_name())).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn install(root: &Path, from: &Path) -> Result<String, String> {
    let text = fs::read_to_string(from.join("SKILL.md")).map_err(|_| "Not a skill folder")?;
    let name = field(&text, "name");
    let name = slug(if name.is_empty() { from.file_name().and_then(|n| n.to_str()).unwrap_or("") } else { &name })?;
    let to = root.join(&name);
    if to.exists() { return Err(format!("A skill called {name} is already installed")); }
    let mut budget = 30 * 1024 * 1024;
    copy(from, &to, &mut budget).inspect_err(|_| { let _ = fs::remove_dir_all(&to); })?;
    Ok(name)
}

/// Switched-off skills live beside the others, where the CLI does not look.
pub fn off_dir(root: &Path) -> PathBuf { root.with_file_name("skills-off") }

/// Turn a skill on or off by moving its folder.
pub fn switch(root: &Path, name: &str, on: bool) -> Result<(), String> {
    let off = off_dir(root);
    let (from, to) = if on { (off, root.to_path_buf()) } else { (root.to_path_buf(), off) };
    let source = own(&from, name)?;
    if to.join(name).exists() { return Err(format!("A skill called {name} is already there")); }
    fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    fs::rename(source, to.join(name)).map_err(|e| e.to_string())
}

/// Pack one skill into a single file to hand to someone.
pub fn export(root: &Path, name: &str, file: &Path) -> Result<(), String> {
    own(root, name)?;
    let out = file.to_str().ok_or("That file name cannot be used")?;
    let r = crate::project::run("tar", &["-czf", out, "--", name], root, &[], None);
    if r.ok { Ok(()) } else { Err(r.err.trim().to_string()) }
}

/// Unpack a shared skill and list what is inside, to be added like a download.
pub fn import(file: &Path, cache: &Path) -> Result<Vec<Value>, String> {
    let into = cache.join("shared");
    let _ = fs::remove_dir_all(&into);
    fs::create_dir_all(&into).map_err(|e| e.to_string())?;
    let from = file.to_str().ok_or("That file name cannot be used")?;
    let r = crate::project::run("tar", &["-xzf", from, "--no-same-owner", "--no-same-permissions"], &into, &[], None);
    if !r.ok { return Err(format!("Not a skill file: {}", r.err.trim().chars().take(200).collect::<String>())); }
    let found = find(&into);
    if found.is_empty() { Err("No skill in that file".into()) } else { Ok(found) }
}

/// The folder of one of your own skills.
pub fn own(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path = root.join(name);
    if name.contains(['/', '\\']) || name.starts_with('.') || !path.join("SKILL.md").is_file() { return Err("No such skill".into()); }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_finds_and_copies_without_following_links() {
        let tmp = std::env::temp_dir().join(format!("xenon-skill-test-{}", std::process::id()));
        let (mine, repo) = (tmp.join("mine"), tmp.join("repo/skills/demo"));
        assert_eq!(field("---\ndescription: >\n  one\n  two\nname: x\n---\n", "description"), "one two");
        assert_eq!(save(&mine, "", "---\nname: My Skill\ndescription: d\n---\nhi", false).unwrap(), "my-skill");
        assert!(save(&mine, "my skill", "again", false).is_err());
        save(&mine, "plain", "# Says hello\nbody", false).unwrap();
        assert_eq!(field(&fs::read_to_string(mine.join("plain/SKILL.md")).unwrap(), "description"), "Says hello");
        fs::create_dir_all(&repo).unwrap();
        fs::write(repo.join("SKILL.md"), "---\nname: demo\ndescription: x\n---\n").unwrap();
        std::os::unix::fs::symlink("/etc/passwd", repo.join("leak")).unwrap();
        assert_eq!(find(&tmp.join("repo"))[0]["name"], "demo");
        install(&mine, &repo).unwrap();
        assert!(!mine.join("demo/leak").exists());
        assert!(own(&mine, "../repo").is_err() && own(&mine, "demo").is_ok());
        switch(&mine, "demo", false).unwrap();
        assert!(own(&mine, "demo").is_err() && own(&off_dir(&mine), "demo").is_ok());
        switch(&mine, "demo", true).unwrap();
        let shared = tmp.join("demo.tar.gz");
        export(&mine, "demo", &shared).unwrap();
        assert_eq!(import(&shared, &tmp.join("cache")).unwrap()[0]["name"], "demo");
        let _ = fs::remove_dir_all(tmp);
    }
}

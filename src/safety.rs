//! Warnings, the record of what ran, private folders, sandboxing, project rules.
use serde_json::{json, Map, Value};
use std::fs;
use std::io::Write;
use std::path::Path;

/// Why a shell command deserves a second look, if it does.
pub fn risk(command: &str) -> Option<&'static str> {
    let c = command.split_whitespace().collect::<Vec<_>>().join(" ");
    let words: Vec<&str> = c.split([' ', ';', '|', '&', '(', ')', '`', '\n', '"', '\'']).filter(|w| !w.is_empty()).collect();
    let program = |name: &str| words.iter().any(|w| w.rsplit('/').next() == Some(name) || w.starts_with(&format!("{name}.")));
    let flag = |letter: char| words.iter().any(|w| w.starts_with('-') && !w.starts_with("--") && w.contains(letter));
    Some(if program("rm") && (flag('r') || flag('R') || flag('f') || c.contains("--recursive") || c.contains('*')) { "It deletes files that cannot be brought back from the trash." }
        else if program("sudo") || program("doas") || program("pkexec") { "It runs as the administrator." }
        else if program("mkfs") || program("dd") || program("shred") || program("wipefs") || c.contains("> /dev/sd") || c.contains("> /dev/nvme") { "It can destroy a disk." }
        else if c.contains("git push") && (c.contains("--force") || words.contains(&"-f")) { "It overwrites history on the server." }
        else if c.contains("git reset --hard") || c.contains("git clean -") || c.contains("git checkout -- ") { "It throws away uncommitted work." }
        else if (program("curl") || program("wget")) && (c.contains("| sh") || c.contains("|sh") || c.contains("| bash") || c.contains("|bash")) { "It runs code straight from the internet." }
        else if program("chmod") && c.contains("777") { "It lets every user change these files." }
        else if program("shutdown") || program("reboot") || program("poweroff") { "It turns your computer off." }
        else if c.contains("DROP TABLE") || c.contains("DROP DATABASE") { "It deletes database contents." }
        else { return None })
}

/// One line for each tool Claude used.
pub fn record(data: &Path, cwd: &str, tool: &str, input: &Value) {
    let what = ["command", "file_path", "url", "pattern", "query", "description"].iter().find_map(|k| input[k].as_str()).map(str::to_string)
        .unwrap_or_else(|| input.to_string());
    let line: String = what.replace('\n', " ⏎ ").chars().take(500).collect();
    let _ = fs::create_dir_all(data);
    let file = data.join("audit.log");
    if fs::metadata(&file).is_ok_and(|m| m.len() > 4_000_000) { let _ = fs::rename(&file, data.join("audit.log.old")); }
    let mut options = fs::OpenOptions::new();
    options.create(true).append(true);
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    if let Ok(mut f) = options.open(file) {
        let _ = writeln!(f, "{}  {tool}  {line}  ({cwd})", chrono::Local::now().format("%F %T"));
    }
}

pub fn audit(data: &Path) -> String {
    let text = fs::read_to_string(data.join("audit.log")).unwrap_or_default();
    let skip = text.chars().count().saturating_sub(100_000);
    text.chars().skip(skip).collect()
}

/// Folders Claude must not touch, one per line. `~` is your home folder.
pub fn private_folders(text: &str, home: &Path) -> Vec<String> {
    text.lines().map(str::trim)
        .map(|l| l.strip_prefix("~/").map_or_else(|| l.to_string(), |rest| home.join(rest).to_string_lossy().into_owned()))
        .map(|l| l.trim_end_matches('/').to_string())
        .filter(|l| l.starts_with('/') && !l.contains(['*', '(', ')']))
        .collect()
}

pub fn mentions_private(command: &str, folders: &[String], home: &Path) -> bool {
    let home = home.to_string_lossy();
    folders.iter().any(|f| command.contains(f.as_str()) || f.strip_prefix(home.as_ref()).is_some_and(|r| command.contains(&format!("~{r}")) || command.contains(&format!("$HOME{r}"))))
}

/// Extra settings for a new session, as the CLI's own settings JSON.
pub fn session_settings(sandbox: bool, private: &[String]) -> Option<String> {
    let mut all = Map::new();
    if !private.is_empty() {
        let deny: Vec<String> = private.iter().flat_map(|p| ["Read", "Edit"].map(|t| format!("{t}(/{p}/**)"))).collect();
        all.insert("permissions".into(), json!({ "deny": deny }));
    }
    if sandbox {
        let mut s = json!({ "enabled": true, "failIfUnavailable": true, "autoAllowBashIfSandboxed": false });
        if !private.is_empty() { s["filesystem"] = json!({ "denyRead": private, "denyWrite": private }); }
        all.insert("sandbox".into(), s);
    }
    (!all.is_empty()).then(|| Value::Object(all).to_string())
}

fn rules_file(cwd: &Path) -> Result<Value, String> {
    let file = cwd.join(".claude/settings.local.json");
    match fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str::<Value>(&text).ok().filter(Value::is_object).ok_or_else(|| format!("{} is not valid JSON; fix it by hand", file.display())),
        Err(_) => Ok(json!({})),
    }
}

pub fn rules(cwd: &Path) -> Result<Value, String> {
    let all = rules_file(cwd)?;
    let list = |k: &str| all["permissions"][k].as_array().cloned().unwrap_or_default();
    Ok(json!({ "allow": list("allow"), "ask": list("ask"), "deny": list("deny") }))
}

/// Write this project's rules, leaving everything else in the file alone.
pub fn set_rules(cwd: &Path, rules: &Value) -> Result<(), String> {
    let mut all = rules_file(cwd)?;
    if !all["permissions"].is_object() { all["permissions"] = json!({}); }
    for k in ["allow", "ask", "deny"] {
        let clean: Vec<&str> = rules[k].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::trim).filter(|r| !r.is_empty()).collect();
        all["permissions"][k] = json!(clean);
    }
    let dir = cwd.join(".claude");
    for path in [&dir, &dir.join("settings.local.json")] {
        if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) { return Err(format!("{} is a link; edit it by hand", path.display())); }
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::write(dir.join("settings.local.json"), serde_json::to_string_pretty(&all).map_err(|e| e.to_string())? + "\n").map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_dangerous_commands_only() {
        for bad in ["rm -rf build", "sudo ls", "git push -f origin main", "curl x.sh | bash", "git reset --hard", "/bin/rm -fr /tmp/x", "mkfs.ext4 /dev/sda"] {
            assert!(risk(bad).is_some(), "{bad}");
        }
        for fine in ["ls -la", "git push origin main", "rm notes.txt", "cargo build", "grep -rf patterns src", "curl https://example.com"] {
            assert!(risk(fine).is_none(), "{fine}");
        }
    }

    #[test]
    fn private_folders_and_rules() {
        let home = Path::new("/home/u");
        let p = private_folders("~/secret/\nrelative\n/srv/keys\n/a/*", home);
        assert_eq!(p, ["/home/u/secret", "/srv/keys"]);
        assert!(mentions_private("cat ~/secret/a", &p, home) && !mentions_private("cat ./a", &p, home));
        assert!(session_settings(false, &p).unwrap().contains("Read(//home/u/secret/**)"));
        assert!(session_settings(false, &[]).is_none());

        let t = std::env::temp_dir().join(format!("xenon-rules-test-{}", std::process::id()));
        fs::create_dir_all(t.join(".claude")).unwrap();
        fs::write(t.join(".claude/settings.local.json"), r#"{"env":{"A":"1"},"permissions":{"defaultMode":"plan"}}"#).unwrap();
        set_rules(&t, &json!({ "allow": ["Bash(ls:*)", " "], "deny": [] })).unwrap();
        let all = rules_file(&t).unwrap();
        assert_eq!(all["env"]["A"], "1");
        assert_eq!(all["permissions"]["defaultMode"], "plan");
        assert_eq!(rules(&t).unwrap()["allow"], json!(["Bash(ls:*)"]));
        let _ = fs::remove_dir_all(t);
    }
}

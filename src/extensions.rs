//! Plugins, MCP servers, skills and memory files, managed through the CLI itself.
use crate::project::{run, Output};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn cli(bin: &str, args: &[&str], cwd: &Path) -> Output { run(bin, args, cwd, &[], None) }

/// Reject values the CLI would read as options.
pub fn arg(value: &str) -> Result<String, String> {
    let s = value.trim();
    if s.is_empty() || s.starts_with('-') { Err(format!("Invalid value: {value}")) } else { Ok(s.to_string()) }
}

pub fn parse_mcp_list(text: &str) -> Vec<Value> {
    text.lines().filter_map(|line| {
        let (name, rest) = line.split_once(": ")?;
        let (target, status) = rest.rsplit_once(" - ")?;
        Some(json!({ "name": name, "target": target, "status": status }))
    }).collect()
}

/// Split a command line into words, honouring single and double quotes.
pub fn split_command(line: &str) -> Vec<String> {
    let (mut out, mut word, mut quote, mut started) = (Vec::new(), String::new(), None, false);
    for c in line.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => word.push(c),
            None if c == '"' || c == '\'' => { quote = Some(c); started = true; }
            None if c.is_whitespace() => if started { out.push(std::mem::take(&mut word)); started = false; },
            None => { word.push(c); started = true; }
        }
    }
    if started { out.push(word); }
    out
}

pub fn plugins(bin: &str, cwd: &Path) -> Value {
    let list = cli(bin, &["plugin", "list", "--json", "--available"], cwd);
    let market = cli(bin, &["plugin", "marketplace", "list", "--json"], cwd);
    let data: Value = serde_json::from_str(&list.out).unwrap_or(json!({}));
    let (installed, available) = if data.is_array() { (data, json!([])) } else { (data["installed"].clone(), data["available"].clone()) };
    let or_empty = |v: Value| if v.is_array() { v } else { json!([]) };
    let markets = or_empty(serde_json::from_str(&market.out).unwrap_or(json!([])));
    let mut available = or_empty(available);
    add_categories(&mut available, &markets);
    json!({
        "installed": or_empty(installed),
        "available": available,
        "marketplaces": markets,
        "error": if list.ok { "" } else { list.err.as_str() },
    })
}

/// The CLI leaves categories out, so read them from each marketplace's own file.
fn add_categories(available: &mut Value, markets: &Value) {
    let mut known = std::collections::HashMap::new();
    for m in markets.as_array().into_iter().flatten() {
        let (Some(name), Some(at)) = (m["name"].as_str(), m["installLocation"].as_str()) else { continue };
        let file: Value = fs::read_to_string(Path::new(at).join(".claude-plugin/marketplace.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        for p in file["plugins"].as_array().into_iter().flatten() {
            if let (Some(plugin), Some(category)) = (p["name"].as_str(), p["category"].as_str()) { known.insert(format!("{plugin}@{name}"), category.to_string()); }
        }
    }
    for p in available.as_array_mut().into_iter().flatten() {
        if let Some(category) = p["pluginId"].as_str().and_then(|id| known.get(id)) { p["category"] = json!(category); }
    }
}

pub fn plugin_action(bin: &str, action: &str, id: &str, cwd: &Path) -> Result<Value, String> {
    if !["install", "uninstall", "enable", "disable", "update"].contains(&action) { return Err("bad action".into()); }
    Ok(cli(bin, &["plugin", action, &arg(id)?], cwd).json())
}

pub fn market_action(bin: &str, action: &str, value: &str, cwd: &Path) -> Result<Value, String> {
    if !["add", "remove", "update"].contains(&action) { return Err("bad action".into()); }
    Ok(cli(bin, &["plugin", "marketplace", action, &arg(value)?], cwd).json())
}

/// What a plugin adds and roughly how many tokens it costs.
pub fn details(bin: &str, id: &str, cwd: &Path) -> Result<Value, String> {
    let r = cli(bin, &["plugin", "details", &arg(id)?], cwd);
    if r.ok { Ok(json!(r.out.trim())) } else { Err(r.err.trim().chars().take(400).collect()) }
}

/// Refresh the marketplaces, then update every plugin you installed.
pub fn update_all(bin: &str, cwd: &Path) -> Value {
    let market = cli(bin, &["plugin", "marketplace", "update"], cwd);
    let list: Value = serde_json::from_str(&cli(bin, &["plugin", "list", "--json"], cwd).out).unwrap_or(json!([]));
    let (mut done, mut failed) = (0, Vec::new());
    for p in list.as_array().into_iter().flatten() {
        let id = p["id"].as_str().unwrap_or("");
        // Built-in and account-synced plugins update themselves.
        if id.is_empty() || id.ends_with("@builtin") || id.ends_with("@synced") { continue; }
        if arg(id).is_ok_and(|i| cli(bin, &["plugin", "update", &i], cwd).ok) { done += 1; } else { failed.push(id.to_string()); }
    }
    json!({ "updated": done, "failed": failed, "market": market.ok })
}

pub fn mcp_list(bin: &str, cwd: &Path) -> Value {
    let r = cli(bin, &["mcp", "list"], cwd);
    json!({ "servers": parse_mcp_list(&r.out), "error": if r.ok { "" } else { r.err.as_str() } })
}

pub fn mcp_add(bin: &str, server: &Value, cwd: &Path) -> Result<Value, String> {
    let get = |k: &str| server[k].as_str().unwrap_or("");
    let (transport, scope) = (get("transport"), get("scope"));
    if !["stdio", "http", "sse"].contains(&transport) { return Err("bad transport".into()); }
    if !["local", "user", "project"].contains(&scope) { return Err("bad scope".into()); }
    let mut args: Vec<String> = ["mcp", "add", "--transport", transport, "--scope", scope].map(String::from).to_vec();
    args.push(arg(get("name"))?);
    for (key, flag) in [("env", "-e"), ("headers", "-H")] {
        for v in server[key].as_array().into_iter().flatten() {
            args.push(flag.into());
            args.push(arg(v.as_str().unwrap_or(""))?);
        }
    }
    let target = arg(get("target"))?;
    if transport == "stdio" {
        args.push("--".into());
        args.extend(split_command(&target));
    } else {
        args.push(target);
    }
    Ok(cli(bin, &args.iter().map(String::as_str).collect::<Vec<_>>(), cwd).json())
}

pub fn mcp_remove(bin: &str, name: &str, cwd: &Path) -> Result<Value, String> {
    Ok(cli(bin, &["mcp", "remove", &arg(name)?], cwd).json())
}

pub fn skills(cwd: Option<&Path>) -> Vec<Value> {
    let mut roots = vec![("personal", crate::history::config_dir().join("skills"))];
    if let Some(c) = cwd { roots.push(("project", c.join(".claude/skills"))); }
    let mut out = Vec::new();
    for (scope, dir) in roots {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let file = e.path().join("SKILL.md");
            let Ok(text) = fs::read_to_string(&file) else { continue };
            let description = text.lines().take(40).find_map(|l| l.strip_prefix("description:")).unwrap_or("").trim();
            out.push(json!({ "name": e.file_name().to_string_lossy(), "folder": e.file_name().to_string_lossy(), "scope": scope, "description": description, "file": file }));
        }
    }
    out
}

pub fn memory_path(scope: &str, cwd: Option<PathBuf>) -> Result<PathBuf, String> {
    if scope == "global" { return Ok(crate::history::config_dir().join("CLAUDE.md")); }
    Ok(cwd.ok_or("Pick a project folder first")?.join("CLAUDE.md"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_server_lists_and_command_lines() {
        let got = parse_mcp_list("Checking…\n\nfs: npx srv /a - ✔ Connected\n");
        assert_eq!(got, vec![json!({ "name": "fs", "target": "npx srv /a", "status": "✔ Connected" })]);
        assert_eq!(split_command("npx -y srv \"/my dir\""), ["npx", "-y", "srv", "/my dir"]);
        assert!(arg("--help").is_err());
    }
}

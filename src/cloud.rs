//! Your Claude Code cloud sessions, and the "master prompt" rewriter.
//!
//! The command line can open a cloud session but cannot list them, so the list
//! comes from the same service it uses, with the sign-in it saved. That service
//! is not a published interface, so everything here reads it leniently and fails
//! with a plain message.
use crate::history::config_dir;
use crate::project::run;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

const API: &str = "https://api.anthropic.com/v1/code/sessions";

fn read_json(file: &Path) -> Value {
    fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)
}

/// The access token and organisation the CLI saved when you signed in.
fn sign_in() -> Result<(String, String), String> {
    let login = read_json(&config_dir().join(".credentials.json"));
    let oauth = &login["claudeAiOauth"];
    let token = oauth["accessToken"].as_str().unwrap_or("");
    // Only header-safe characters: the token goes into curl's own config syntax.
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_graphic() && c != '"' && c != '\\') {
        return Err("Cloud chats need a Claude subscription sign-in. Use Log in first.".into());
    }
    if oauth["expiresAt"].as_i64().is_some_and(|t| t < chrono::Utc::now().timestamp_millis()) {
        return Err("Your sign-in needs refreshing: send any local message, then try again.".into());
    }
    let mut account = read_json(&config_dir().join(".claude.json"));
    if account.is_null() { account = read_json(&crate::home().join(".claude.json")); }
    let org = account["oauthAccount"]["organizationUuid"].as_str().unwrap_or("");
    Ok((token.to_string(), org.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect()))
}

fn get(url: &str) -> Result<Value, String> {
    let (token, org) = sign_in()?;
    // Headers are passed on standard input so the token never shows in the process list.
    let mut config = format!(
        "url = \"{url}\"\nheader = \"Authorization: Bearer {token}\"\nheader = \"anthropic-version: 2023-06-01\"\nheader = \"anthropic-beta: ccr-byoc-2025-07-29\"\n"
    );
    if !org.is_empty() { config.push_str(&format!("header = \"x-organization-uuid: {org}\"\n")); }
    let r = run("curl", &["-sS", "--proto", "=https", "--max-time", "25", "-w", "\n%{http_code}", "-K", "-"], Path::new("/"), &[], Some(&config));
    if !r.ok { return Err(format!("Could not reach Claude: {}", r.err.trim())); }
    let (body, status) = r.out.rsplit_once('\n').unwrap_or((&r.out, ""));
    match status {
        "200" => serde_json::from_str(body).map_err(|_| "Claude sent an unexpected answer".into()),
        "401" | "403" => Err("Claude refused the saved sign-in. Log out and in again.".into()),
        other => Err(format!("Claude answered {other} to the cloud session list")),
    }
}

fn millis(v: &Value) -> i64 {
    v.as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis()).unwrap_or(0)
}

fn safe_id(id: &str) -> bool { !id.is_empty() && id.len() < 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && !id.starts_with('-') }

/// The website and the command line know a session by its `session_` id.
fn public_id(id: &str) -> String { id.strip_prefix("cse_").map_or_else(|| id.to_string(), |rest| format!("session_{rest}")) }

pub fn parse_list(body: &Value) -> Vec<Value> {
    let rows = body["data"].as_array().or_else(|| body["sessions"].as_array()).cloned().unwrap_or_default();
    let mut list: Vec<Value> = rows.iter().filter_map(|s| {
        let id = s["id"].as_str().or_else(|| s["session_id"].as_str()).filter(|i| safe_id(i))?;
        let title = s["title"].as_str().filter(|t| !t.trim().is_empty()).unwrap_or("Untitled cloud session");
        let updated = ["last_event_at", "updated_at", "created_at"].iter().map(|k| millis(&s[*k])).find(|t| *t > 0).unwrap_or(0);
        let status = s["session_status"].as_str().or_else(|| s["status"].as_str()).unwrap_or("");
        if status == "archived" { return None; }
        Some(json!({ "api": id, "id": public_id(id), "title": title, "updated": updated, "status": status }))
    }).collect();
    list.sort_by_key(|s| std::cmp::Reverse(s["updated"].as_i64().unwrap_or(0)));
    list
}

pub fn list() -> Result<Vec<Value>, String> { Ok(parse_list(&get(&format!("{API}?limit=50"))?)) }

/// Every user and assistant message in an events answer, wherever it is nested.
pub fn parse_events(body: &Value, out: &mut Vec<Value>) {
    match body {
        Value::Array(items) => items.iter().for_each(|i| parse_events(i, out)),
        Value::Object(map) => {
            let kind = body["type"].as_str().unwrap_or("");
            if (kind == "user" || kind == "assistant") && (body["message"]["content"].is_array() || body["message"]["content"].is_string()) {
                if body["isMeta"] != true && body["parent_tool_use_id"].is_null() {
                    let content = match &body["message"]["content"] { Value::String(t) => json!([{ "type": "text", "text": t }]), other => other.clone() };
                    out.push(json!({ "type": kind, "message": { "role": kind, "content": content }, "uuid": body["uuid"], "at": body["created_at"] }));
                }
            } else {
                map.values().for_each(|v| parse_events(v, out));
            }
        }
        _ => {}
    }
}

pub fn events(id: &str) -> Result<Vec<Value>, String> {
    if !safe_id(id) { return Err("not a session".into()); }
    let mut out = Vec::new();
    let mut after = String::new();
    for _ in 0..6 {
        let body = get(&format!("{API}/{id}/events?limit=500{after}"))?;
        parse_events(&body, &mut out);
        match body["next_cursor"].as_str().filter(|c| safe_id(c)) {
            Some(cursor) => after = format!("&cursor={cursor}"),
            None => break,
        }
    }
    Ok(out)
}

/// Rewrite a rough request into a fuller one with a small, fast model.
pub fn master_prompt(bin: &str, text: &str, cwd: &Path) -> Result<String, String> {
    if text.trim().is_empty() { return Err("Type something first, then press Master prompt.".into()); }
    let instructions = "You are a prompt editor. Each message you get is a draft, inside <draft> tags, that the user is about to send to a different AI coding assistant. Your only job is to return a better version of that draft, written as the user speaking to that assistant. Never reply to the draft, never refuse because it is short or vague, never ask questions back. Keep the user's intent, language and first-person voice. Spell out the goal, what they implied, sensible requirements, edge cases to watch and how to check the result. Where a detail is unknown, tell the assistant to find it out from the project. Do not invent features, file names or technologies. Return only the improved draft, with no preamble and no tags, at most about 250 words.";
    let wrapped = format!("<draft>\n{}\n</draft>", text.chars().take(20_000).collect::<String>());
    let r = run(bin, &["-p", "--system-prompt", instructions, "--model", "claude-haiku-5-5", "--tools", "", "--no-session-persistence"], cwd, &[], Some(&wrapped));
    let better = r.out.trim().trim_start_matches("<draft>").trim_end_matches("</draft>").trim().to_string();
    if r.ok && !better.is_empty() { Ok(better) } else { Err(format!("{} {}", r.err.trim(), r.out.trim()).trim().chars().take(400).collect()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_lists_and_events_leniently() {
        let list = parse_list(&json!({ "data": [
            { "id": "cse_old", "title": "Old", "created_at": "2026-01-01T00:00:00Z" },
            { "id": "cse_new", "title": "", "last_event_at": "2026-02-01T00:00:00Z" },
            { "id": "cse_gone", "status": "archived" }, { "id": "--bad" }
        ] }));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["id"], "session_new");
        assert_eq!(list[0]["title"], "Untitled cloud session");
        let mut out = Vec::new();
        parse_events(&json!({ "data": [
            { "event_type": "x", "payload": { "type": "user", "message": { "content": "hi" } } },
            { "payload": { "type": "assistant", "message": { "content": [{ "type": "text", "text": "yo" }] } } },
            { "payload": { "type": "system" } }
        ] }), &mut out);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["message"]["content"][0]["text"], "hi");
    }
}

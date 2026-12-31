//! Minimal MCP server giving the assistant eyes and hands on a Linux desktop.
//! X11 uses xdotool + maim/import. Wayland uses grim/spectacle/gnome-screenshot + ydotool/wtype.
use crate::project::run;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_WIDTH: u32 = 1568;

fn env(name: &str) -> String { std::env::var(name).unwrap_or_default() }
fn wayland() -> bool { !env("WAYLAND_DISPLAY").is_empty() }
fn has(cmd: &str) -> bool { crate::linux::has(cmd) }
fn millis() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0) }

fn sh(cmd: &str, args: &[&str]) -> Result<String, String> {
    let r = run(cmd, args, Path::new("/"), &[], None);
    if r.ok { Ok(r.out) } else { Err(format!("{cmd}: {}", r.err.trim())) }
}

/// The one screen chosen in Settings, as x, y, width, height.
fn region() -> Option<[i32; 4]> {
    let v: Vec<i32> = env("XENON_MONITOR").split(',').filter_map(|n| n.parse().ok()).collect();
    v.try_into().ok()
}

#[derive(Default)]
pub struct Server {
    scale: f64, // screen pixels per screenshot pixel
    expected: Option<(f64, f64)>,
    paused_at: Option<SystemTime>,
    last_shot: String,
    shots: u32,
}

/// Why an action on a window of this class is refused, or None if it may go ahead.
pub fn refusal(class: &str, allowed: &[String]) -> Option<String> {
    let name = class.to_lowercase();
    // Never let the assistant press its own permission buttons.
    if name == "xenon" { return Some("Controlling the Xenon window is not allowed.".into()); }
    if allowed.is_empty() { return None; }
    if name.is_empty() { return Some("Cannot tell which app this is, and an allowed-apps list is set.".into()); }
    (!allowed.iter().any(|a| name.contains(a.as_str()))).then(|| format!("\"{class}\" is not in the allowed apps list."))
}

struct Pointer { x: f64, y: f64, window: String }

/// The tool that can ask about windows: xdotool on X11, kdotool on KDE Wayland.
fn window_tool() -> Option<&'static str> {
    if !wayland() { Some("xdotool") } else { has("kdotool").then_some("kdotool") }
}

fn pointer() -> Option<Pointer> {
    if let Some(tool) = window_tool() {
        let out = sh(tool, &["getmouselocation", "--shell"]).ok()?;
        let get = |k: &str| out.lines().find_map(|l| l.strip_prefix(k)).unwrap_or("").to_string();
        return Some(Pointer { x: get("X=").parse().ok()?, y: get("Y=").parse().ok()?, window: get("WINDOW=") });
    }
    if !has("hyprctl") { return None; }
    let v: Value = serde_json::from_str(&sh("hyprctl", &["cursorpos", "-j"]).ok()?).ok()?;
    Some(Pointer { x: v["x"].as_f64()?, y: v["y"].as_f64()?, window: String::new() })
}

/// Class of the window under the pointer, or of the focused one.
fn target_class(under_pointer: bool) -> Option<String> {
    if let Some(tool) = window_tool() {
        let id = if under_pointer { pointer()?.window } else { sh(tool, &["getactivewindow"]).ok()?.trim().to_string() };
        return Some(sh(tool, &["getwindowclassname", &id]).ok()?.trim().to_string());
    }
    if !has("hyprctl") { return None; }
    if !under_pointer {
        let v: Value = serde_json::from_str(&sh("hyprctl", &["activewindow", "-j"]).ok()?).ok()?;
        return v["class"].as_str().map(String::from);
    }
    let at = pointer()?;
    let v: Value = serde_json::from_str(&sh("hyprctl", &["clients", "-j"]).ok()?).ok()?;
    v.as_array()?.iter().filter(|c| {
        let n = |k: &str, i: usize| c[k][i].as_f64().unwrap_or(0.0);
        c["mapped"] == true && c["hidden"] != true && at.x >= n("at", 0) && at.y >= n("at", 1)
            && at.x < n("at", 0) + n("size", 0) && at.y < n("at", 1) + n("size", 1)
    }).min_by_key(|c| c["focusHistoryID"].as_i64().unwrap_or(i64::MAX)).and_then(|c| c["class"].as_str().map(String::from))
}

/// Words that mean a click may send, spend or destroy something.
pub fn needs_confirming(target: &str) -> bool {
    const WORDS: [&str; 16] = ["send", "buy", "pay", "order", "purchase", "checkout", "delete", "remove", "submit", "post", "publish", "transfer", "subscribe", "confirm", "donate", "bid"];
    target.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| WORDS.contains(&w))
}

/// Ask the person directly, in a dialog the assistant is not allowed to click.
fn confirm(target: &str) -> Result<(), String> {
    let question = format!("Claude wants to click “{}”. Allow it?", target.chars().filter(|c| !"<>&".contains(*c)).take(120).collect::<String>());
    let status = if has("kdialog") { std::process::Command::new("kdialog").args(["--title", "Xenon", "--yesno", &question]).status() }
        else if has("zenity") { std::process::Command::new("zenity").args(["--question", "--title=Xenon", "--no-markup", &format!("--text={question}")]).status() }
        else { return Err("This click needs the user's permission and there is no way to ask here. Tell the user what you want to click and let them do it.".into()) };
    if status.is_ok_and(|s| s.success()) { Ok(()) } else { Err("The user did not allow that click. Stop and ask them what to do.".into()) }
}

/// Screen rectangles of windows whose title or app matches one of `names`.
fn hidden_rects(names: &[String]) -> Result<Vec<[i32; 4]>, String> {
    let mut out = Vec::new();
    if !wayland() {
        for name in names {
            for by in ["--name", "--class"] {
                let pattern: String = name.chars().flat_map(|c| if c.is_alphanumeric() || c == ' ' { vec![c] } else { vec!['\\', c] }).collect();
                // No match makes xdotool fail, which is fine.
                let ids = sh("xdotool", &["search", "--onlyvisible", by, &pattern]).unwrap_or_default();
                for id in ids.lines().take(20) {
                    let g = sh("xdotool", &["getwindowgeometry", "--shell", id])?;
                    let n = |k: &str| g.lines().find_map(|l| l.strip_prefix(k)).and_then(|v| v.parse::<i32>().ok()).unwrap_or(0);
                    out.push([n("X="), n("Y="), n("WIDTH="), n("HEIGHT=")]);
                }
            }
        }
        return Ok(out);
    }
    if !has("hyprctl") { return Err("Hiding windows from screenshots works on X11 and Hyprland only".into()); }
    let v: Value = serde_json::from_str(&sh("hyprctl", &["clients", "-j"])?).map_err(|e| e.to_string())?;
    for c in v.as_array().into_iter().flatten() {
        let text = format!("{} {}", c["class"].as_str().unwrap_or(""), c["title"].as_str().unwrap_or("")).to_lowercase();
        if names.iter().any(|n| text.contains(&n.to_lowercase())) {
            let n = |k: &str, i: usize| c[k][i].as_i64().unwrap_or(0) as i32;
            out.push([n("at", 0), n("at", 1), n("size", 0), n("size", 1)]);
        }
    }
    Ok(out)
}

/// Black out the windows you listed, before the picture is cropped or shrunk.
fn hide_windows(file: &str, origin: [i32; 2]) -> Result<(), String> {
    let names: Vec<String> = env("XENON_HIDE_WINDOWS").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if names.is_empty() { return Ok(()); }
    let rects = hidden_rects(&names)?;
    if rects.is_empty() { return Ok(()); }
    // Refuse rather than show what was meant to be hidden.
    if !has("magick") { return Err("Install imagemagick to hide windows from screenshots".into()); }
    let mut args = vec![file.to_string(), "-fill".into(), "black".into()];
    for [x, y, w, h] in rects {
        args.extend(["-draw".into(), format!("rectangle {},{} {},{}", x - origin[0], y - origin[1], x - origin[0] + w, y - origin[1] + h)]);
    }
    args.push(file.to_string());
    sh("magick", &args.iter().map(String::as_str).collect::<Vec<_>>()).map(|_| ())
}

fn guard_target(under_pointer: bool) -> Result<(), String> {
    let allowed: Vec<String> = env("XENON_ALLOW_APPS").to_lowercase().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    match refusal(&target_class(under_pointer).unwrap_or_default(), &allowed) {
        Some(why) => Err(why),
        None => Ok(()),
    }
}

/// Linux input event codes, used by ydotool.
pub fn key_code(name: &str) -> Option<u32> {
    let named = [("ctrl", 29), ("shift", 42), ("alt", 56), ("super", 125), ("enter", 28), ("return", 28), ("tab", 15), ("escape", 1),
        ("esc", 1), ("backspace", 14), ("delete", 111), ("space", 57), ("up", 103), ("down", 108), ("left", 105), ("right", 106),
        ("home", 102), ("end", 107), ("pageup", 104), ("pagedown", 109), ("f11", 87), ("f12", 88)];
    if let Some((_, c)) = named.iter().find(|(n, _)| *n == name) { return Some(*c); }
    if name.len() == 1 {
        for (row, start) in [("qwertyuiop", 16), ("asdfghjkl", 30), ("zxcvbnm", 44), ("1234567890", 2)] {
            if let Some(i) = row.find(name) { return Some(start + i as u32); }
        }
    }
    let n: u32 = name.strip_prefix('f')?.parse().ok()?;
    (1..=10).contains(&n).then(|| 58 + n)
}

fn x_name(part: &str) -> String {
    match part {
        "enter" | "return" => "Return".into(), "esc" | "escape" => "Escape".into(), "tab" => "Tab".into(),
        "backspace" => "BackSpace".into(), "delete" => "Delete".into(), "up" => "Up".into(), "down" => "Down".into(),
        "left" => "Left".into(), "right" => "Right".into(), "home" => "Home".into(), "end" => "End".into(),
        "pageup" => "Prior".into(), "pagedown" => "Next".into(),
        f if f.len() > 1 && f.starts_with('f') && f[1..].parse::<u8>().is_ok() => f.to_uppercase(),
        other => other.into(),
    }
}

fn press(combo: &str) -> Result<(), String> {
    let parts: Vec<String> = combo.to_lowercase().split('+').filter(|p| !p.is_empty()).map(String::from).collect();
    if parts.is_empty() { return Err("empty key combination".into()); }
    if !wayland() {
        sh("xdotool", &["key", "--", &parts.iter().map(|p| x_name(p)).collect::<Vec<_>>().join("+")])?;
        return Ok(());
    }
    let codes = parts.iter().map(|p| key_code(p).ok_or(format!("unknown key: {p}"))).collect::<Result<Vec<_>, _>>()?;
    let mut args = vec!["key".to_string()];
    args.extend(codes.iter().map(|c| format!("{c}:1")));
    args.extend(codes.iter().rev().map(|c| format!("{c}:0")));
    sh("ydotool", &args.iter().map(String::as_str).collect::<Vec<_>>()).map(|_| ())
}

impl Server {
    fn screenshot(&mut self) -> Result<String, String> {
        let dir = std::env::temp_dir().join(format!("xenon-shot-{}", std::process::id()));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("shot.png");
        let file = path.to_string_lossy().into_owned();
        let result = (|| {
            let only = region();
            let mut cropped = false;
            if !wayland() && has("maim") {
                match only {
                    Some([x, y, w, h]) => { sh("maim", &["-g", &format!("{w}x{h}+{x}+{y}"), &file])?; cropped = true; }
                    None => { sh("maim", &[&file])?; }
                }
            }
            else if !wayland() && has("import") { sh("import", &["-window", "root", &file])?; }
            else if wayland() && has("grim") {
                match only {
                    Some([x, y, w, h]) => { sh("grim", &["-g", &format!("{x},{y} {w}x{h}"), &file])?; cropped = true; }
                    None => { sh("grim", &[&file])?; }
                }
            }
            else if has("spectacle") { sh("spectacle", &["-b", "-n", "-f", "-o", &file])?; }
            else if has("gnome-screenshot") { sh("gnome-screenshot", &["-f", &file])?; }
            else { return Err("No screenshot tool. Install maim (X11) or grim (Wayland).".to_string()); }
            hide_windows(&file, only.filter(|_| cropped).map(|[x, y, ..]| [x, y]).unwrap_or_default())?;
            if let (Some([x, y, w, h]), false) = (only, cropped) {
                // Refuse rather than show the other screens.
                if !has("magick") { return Err("Install imagemagick to capture a single screen".to_string()); }
                sh("magick", &[&file, "-crop", &format!("{w}x{h}+{x}+{y}"), "+repage", &file])?;
            }
            let mut bytes = fs::read(&path).map_err(|e| e.to_string())?;
            let width = bytes.get(16..20).map(|w| u32::from_be_bytes(w.try_into().unwrap())).unwrap_or(0);
            self.scale = 1.0;
            if width > MAX_WIDTH && has("magick") {
                sh("magick", &[&file, "-resize", &format!("{MAX_WIDTH}x"), &file])?;
                bytes = fs::read(&path).map_err(|e| e.to_string())?;
                self.scale = width as f64 / MAX_WIDTH as f64;
            }
            Ok(STANDARD.encode(bytes))
        })();
        let _ = fs::remove_dir_all(dir);
        result
    }

    fn px(&self, v: &Value) -> Result<String, String> {
        let n = v.as_f64().ok_or("coordinates must be non-negative numbers")? * if self.scale > 0.0 { self.scale } else { 1.0 };
        if n < 0.0 { return Err("coordinates must be non-negative numbers".into()); }
        Ok((n.round() as i64).to_string())
    }

    fn move_to(&self, a: &Value) -> Result<(), String> {
        // Positions are inside the screenshot, which may show only one screen.
        let [ox, oy, ..] = region().unwrap_or_default();
        let at = |v: String, offset: i32| v.parse::<i32>().map(|n| (n + offset).to_string()).map_err(|e| e.to_string());
        let (x, y) = (at(self.px(&a["x"])?, ox)?, at(self.px(&a["y"])?, oy)?);
        if wayland() { sh("ydotool", &["mousemove", "--absolute", "-x", &x, "-y", &y]) }
        else { sh("xdotool", &["mousemove", "--sync", &x, &y]) }.map(|_| ())
    }

    /// A ring where the click is about to land.
    fn ghost(&self, a: &Value) -> Result<(), String> {
        let color = env("XENON_GHOST");
        if color.is_empty() { return Ok(()); }
        let [ox, oy, ..] = region().unwrap_or_default();
        let (x, y) = (self.px(&a["x"])?.parse::<i32>().unwrap_or(0) + ox, self.px(&a["y"])?.parse::<i32>().unwrap_or(0) + oy);
        if let Ok(exe) = std::env::current_exe() {
            // It closes itself; waiting keeps the ring from being under the click.
            let _ = std::process::Command::new(exe).args(["--ghost", &x.to_string(), &y.to_string(), &color]).status();
        }
        Ok(())
    }

    fn guard_user(&mut self) -> Result<(), String> {
        if env("XENON_PAUSE_ON_MOUSE") != "1" { return Ok(()); }
        if let Some(since) = self.paused_at {
            if fs::metadata(env("XENON_RESUME")).and_then(|m| m.modified()).is_ok_and(|m| m > since) {
                self.paused_at = None;
                self.expected = None;
            }
        }
        if let (Some(want), Some(at)) = (self.expected, pointer()) {
            if (at.x - want.0).hypot(at.y - want.1) > 12.0 { self.paused_at = Some(SystemTime::now()); }
        }
        match self.paused_at {
            Some(_) => Err("The user moved the mouse, so computer use is paused. Stop and ask the user before doing anything else.".into()),
            None => Ok(()),
        }
    }

    /// Append to the replay log, saving the screenshot if there is one.
    fn record(&mut self, action: &str, args: &Value, image: Option<&str>) {
        let dir = PathBuf::from(env("XENON_REPLAY"));
        if dir.as_os_str().is_empty() || fs::create_dir_all(&dir).is_err() { return; }
        let open = || fs::OpenOptions::new().create(true).append(true).mode(0o600).open(dir.join("log.jsonl"));
        if let Some(data) = image.and_then(|d| STANDARD.decode(d).ok()) {
            self.shots += 1;
            self.last_shot = format!("{}-{}.png", millis(), self.shots);
            let _ = fs::OpenOptions::new().create(true).write(true).mode(0o600).open(dir.join(&self.last_shot)).and_then(|mut f| f.write_all(&data));
        }
        if let Ok(mut log) = open() {
            let _ = writeln!(log, "{}", json!({ "t": millis() as u64, "action": action, "args": args, "shot": self.last_shot }));
        }
    }

    fn call(&mut self, name: &str, a: &Value) -> Result<Value, String> {
        // Tell the app the screen is in use, so it can draw its border.
        let activity = env("XENON_ACTIVITY");
        if !activity.is_empty() { let _ = fs::write(activity, millis().to_string()); }
        if name == "screenshot" {
            let data = self.screenshot()?;
            self.record(name, &json!({}), Some(&data));
            return Ok(json!([{ "type": "image", "data": data, "mimeType": "image/png" }]));
        }
        if !["click", "move", "scroll", "type", "key"].contains(&name) { return Err(format!("unknown tool: {name}")); }
        self.guard_user()?;
        if name == "type" || name == "key" { guard_target(false)?; }
        self.record(name, a, None);
        match name {
            "move" => self.move_to(a)?,
            "click" => {
                self.move_to(a)?;
                guard_target(true)?;
                let target = a["target"].as_str().unwrap_or("");
                if env("XENON_CONFIRM_CLICKS") == "1" && needs_confirming(target) { confirm(target)?; }
                self.ghost(a)?;
                self.move_to(a)?; // the person may have moved it while answering
                let button = ["left", "middle", "right"].iter().position(|b| *b == a["button"].as_str().unwrap_or("left")).ok_or("unknown button")?;
                for _ in 0..a["count"].as_i64().unwrap_or(1).clamp(1, 3) {
                    if wayland() { sh("ydotool", &["click", ["0xC0", "0xC2", "0xC1"][button]])?; }
                    else { sh("xdotool", &["click", &(button + 1).to_string()])?; }
                }
            }
            "scroll" => {
                self.move_to(a)?;
                guard_target(true)?;
                let n = (a["amount"].as_f64().unwrap_or(0.0).round() as i64).clamp(-50, 50);
                if wayland() { sh("ydotool", &["mousemove", "--wheel", "-x", "0", "-y", &(-n).to_string()])?; }
                else if n != 0 { sh("xdotool", &["click", "--repeat", &n.abs().to_string(), if n > 0 { "5" } else { "4" }])?; }
            }
            "type" => {
                let text = a["text"].as_str().unwrap_or("");
                if !wayland() { sh("xdotool", &["type", "--delay", "8", "--", text])?; }
                else if has("wtype") { sh("wtype", &["--", text])?; }
                else { sh("ydotool", &["type", "--", text])?; }
            }
            _ => press(a["keys"].as_str().unwrap_or(""))?,
        }
        self.expected = pointer().map(|p| (p.x, p.y));
        Ok(json!([{ "type": "text", "text": "done" }]))
    }

    pub fn handle(&mut self, msg: &Value) -> Option<Value> {
        let id = msg.get("id")?.clone();
        let reply = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
        match msg["method"].as_str() {
            Some("initialize") => reply(json!({ "protocolVersion": msg["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": "computer", "version": "0.2.0" } })),
            Some("ping") => reply(json!({})),
            Some("tools/list") => reply(json!({ "tools": tools() })),
            Some("tools/call") => match self.call(msg["params"]["name"].as_str().unwrap_or(""), &msg["params"]["arguments"]) {
                Ok(content) => reply(json!({ "content": content })),
                Err(e) => reply(json!({ "content": [{ "type": "text", "text": e }], "isError": true })),
            },
            _ => Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "method not found" } })),
        }
    }
}

fn tools() -> Value {
    let num = json!({ "type": "number" });
    let text = json!({ "type": "string" });
    let tool = |name: &str, description: &str, properties: Value, required: &[&str]| json!({ "name": name, "description": description, "inputSchema": { "type": "object", "properties": properties, "required": required } });
    json!([
        tool("screenshot", "Capture the screen. Coordinates for other tools are pixels in this image.", json!({}), &[]),
        tool("click", "Click at a position. Set target to the words on the thing being clicked, such as \"Send\" or \"address bar\".", json!({ "x": num, "y": num, "target": text, "button": { "type": "string", "enum": ["left", "middle", "right"] }, "count": num }), &["x", "y", "target"]),
        tool("move", "Move the pointer.", json!({ "x": num, "y": num }), &["x", "y"]),
        tool("scroll", "Scroll at a position. Positive amount scrolls down.", json!({ "x": num, "y": num, "amount": num }), &["x", "y", "amount"]),
        tool("type", "Type text into the focused window.", json!({ "text": text }), &["text"]),
        tool("key", "Press a key or combination such as \"ctrl+l\" or \"enter\".", json!({ "keys": text }), &["keys"]),
    ])
}

pub fn serve() {
    let mut server = Server::default();
    let mut out = std::io::stdout();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(msg) = serde_json::from_str(&line) else { continue };
        if let Some(answer) = server.handle(&msg) {
            if writeln!(out, "{answer}").and_then(|_| out.flush()).is_err() { break; }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_unlisted_apps_and_its_own_window() {
        let ff = vec!["firefox".to_string()];
        assert!(refusal("firefox", &[]).is_none());
        assert!(refusal("org.mozilla.firefox", &ff).is_none());
        assert!(refusal("kitty", &ff).is_some());
        assert!(refusal("", &ff).is_some());
        assert!(refusal("Xenon", &[]).is_some());
    }

    #[test]
    fn lists_tools_and_reports_errors() {
        let mut s = Server::default();
        let list = s.handle(&json!({ "id": 1, "method": "tools/list" })).unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], "screenshot");
        let bad = s.handle(&json!({ "id": 2, "method": "tools/call", "params": { "name": "nope" } })).unwrap();
        assert_eq!(bad["result"]["isError"], true);
        assert_eq!((key_code("a"), key_code("f5"), key_code("nope")), (Some(30), Some(63), None));
        assert!(needs_confirming("Send message") && needs_confirming("Buy now"));
        assert!(!needs_confirming("address bar") && !needs_confirming("Sender settings"));
    }
}

//! Desktop integration: status file for bars, region capture, notifications and icons.
use crate::project::run;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn has(cmd: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| {
        fs::metadata(d.join(cmd)).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }))
}

fn runtime_dir() -> PathBuf {
    let base = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(format!("/tmp/xenon-{}", unsafe { libc::getuid() })));
    base.join("xenon")
}

/// JSON in the shape a Waybar custom module expects.
pub fn status_json(working: u64, waiting: u64, limit: Option<f64>) -> Value {
    let class = if waiting > 0 { "waiting" } else if working > 0 { "working" } else { "idle" };
    let text = match class {
        "waiting" => format!("Xenon: needs you ({waiting})"),
        "working" => format!("Xenon: working ({working})"),
        _ => "Xenon".into(),
    };
    match limit.map(|l| l.round()) {
        Some(p) => json!({ "text": format!("{text} {p}%"), "class": class, "tooltip": format!("{class} · {p}% of your limit used") }),
        None => json!({ "text": text, "class": class, "tooltip": class }),
    }
}

pub fn write_status(value: &Value) {
    let dir = runtime_dir();
    if fs::create_dir_all(&dir).is_err() { return; }
    if fs::write(dir.join("status.tmp"), format!("{value}\n")).is_ok() {
        let _ = fs::rename(dir.join("status.tmp"), dir.join("status.json"));
    }
    let _ = fs::write(dir.join("pid"), std::process::id().to_string());
}

pub fn clear_status() {
    for f in ["status.json", "pid"] { let _ = fs::remove_file(runtime_dir().join(f)); }
}

/// Let the user drag a box on screen. Returns base64 PNG, or None if cancelled.
pub fn capture_region() -> Result<Option<String>, String> {
    let file = std::env::temp_dir().join(format!("xenon-region-{}.png", std::process::id()));
    let path = file.to_string_lossy().into_owned();
    let root = Path::new("/");
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let _ = fs::remove_file(&file);
    if wayland && has("grim") && has("slurp") {
        let area = run("slurp", &[], root, &[], None);
        if area.ok { run("grim", &["-g", area.out.trim(), &path], root, &[], None); }
    } else if !wayland && has("maim") {
        run("maim", &["-s", &path], root, &[], None);
    } else if has("spectacle") {
        run("spectacle", &["-r", "-b", "-n", "-o", &path], root, &[], None);
    } else if has("gnome-screenshot") {
        run("gnome-screenshot", &["-a", "-f", &path], root, &[], None);
    } else {
        return Err("No region tool. Install maim (X11), or grim and slurp (Wayland).".into());
    }
    let data = fs::read(&file).ok().map(|b| STANDARD.encode(b));
    let _ = fs::remove_file(file);
    Ok(data)
}

pub fn notify(title: &str, body: &str) {
    if has("notify-send") {
        if let Ok(mut c) = Command::new("notify-send").args(["-a", "Xenon", "--", title, body]).spawn() {
            std::thread::spawn(move || c.wait());
        }
    }
}

/// A notification that runs `on_open` when it is clicked.
pub fn notify_open(title: &str, body: &str, on_open: impl FnOnce() + Send + 'static) {
    let (title, body) = (title.to_string(), body.to_string());
    if !has("notify-send") { return; }
    std::thread::spawn(move || {
        let out = Command::new("notify-send").args(["-a", "Xenon", "-A", "default=Open", "--", &title, &body]).stderr(Stdio::null()).output();
        match out {
            Ok(o) if String::from_utf8_lossy(&o.stdout).trim() == "default" => on_open(),
            Ok(o) if o.status.success() => {}
            _ => notify(&title, &body), // an old notify-send without buttons
        }
    });
}

/// A notification with Allow and Deny buttons. Returns its process id, to withdraw it.
pub fn ask_notification(title: &str, body: &str, on_answer: impl FnOnce(bool) + Send + 'static) -> Option<i32> {
    let child = Command::new("notify-send")
        .args(["-a", "Xenon", "-u", "critical", "-A", "allow=Allow", "-A", "deny=Deny", "--", title, body])
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let pid = child.id() as i32;
    std::thread::spawn(move || {
        let Ok(out) = child.wait_with_output() else { return };
        match String::from_utf8_lossy(&out.stdout).trim() {
            "allow" => on_answer(true),
            "deny" => on_answer(false),
            _ => {}
        }
    });
    Some(pid)
}

/// Command line actions: --quick, --region and --ask=<prompt>.
pub fn parse_actions(argv: &[String]) -> Option<Value> {
    if let Some(text) = argv.iter().find_map(|a| a.strip_prefix("--ask=")).filter(|t| !t.is_empty()) {
        return Some(json!({ "type": "ask", "text": text }));
    }
    ["region", "quick"].into_iter().find(|k| argv.iter().any(|a| a == &format!("--{k}"))).map(|k| json!({ "type": k }))
}

// ---------- the mascot, in whatever colour the theme is ----------

const ART: [&str; 8] = [".BB......BB.", ".BBB....BBB.", "BBBBBBBBBBBB", "BBBBBBBBBBBB", "BB..BBBB..BB", "BB..BBBB..BB", "BBBBBBBBBBBB", "BBBBBBBBBBBB"];

pub fn parse_color(hex: &str) -> [u8; 3] {
    let v = hex.strip_prefix('#').filter(|h| h.len() == 6).and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0x5b93ff);
    [(v >> 16) as u8, (v >> 8) as u8, v as u8]
}

/// The app icon as RGBA pixels: a dark rounded square with the mascot on it.
pub fn icon_rgba(color: [u8; 3], size: u32) -> Vec<u8> {
    let mut px = vec![0u8; (size * size * 4) as usize];
    let unit = size as f32 / 18.0;
    let radius = 4.0 * unit;
    for y in 0..size {
        for x in 0..size {
            let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
            let (cx, cy) = (fx.clamp(radius, size as f32 - radius), fy.clamp(radius, size as f32 - radius));
            if (fx - cx).hypot(fy - cy) > radius { continue; }
            let (col, row) = ((fx / unit - 3.0).floor(), (fy / unit - 5.0).floor());
            let body = col >= 0.0 && row >= 0.0 && ART.get(row as usize).and_then(|r| r.as_bytes().get(col as usize)) == Some(&b'B');
            let rgb = if body { color } else { [26, 26, 28] };
            let i = ((y * size + x) * 4) as usize;
            px[i..i + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        }
    }
    px
}

/// Recolour the launcher icon by overriding it in the user's icon folder.
pub fn launcher_icon(data_home: &Path, accent: &str) {
    let file = data_home.join("icons/hicolor/scalable/apps/xenon.svg");
    if accent.eq_ignore_ascii_case("#5b93ff") {
        let _ = fs::remove_file(file);
        return;
    }
    let [r, g, b] = parse_color(accent);
    let svg = include_str!("../assets/xenon.svg").replace("#4f8cff", &format!("#{r:02x}{g:02x}{b:02x}"));
    if let Some(dir) = file.parent() {
        if fs::create_dir_all(dir).is_ok() { let _ = fs::write(file, svg); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actions_status_and_icon() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(parse_actions(&args(&["xenon", "--ask=hi there"])).unwrap()["text"], "hi there");
        assert!(parse_actions(&args(&["xenon"])).is_none());
        assert_eq!(status_json(0, 1, Some(81.4))["class"], "waiting");
        assert_eq!(parse_color("#e56aa8"), [229, 106, 168]);
        assert_eq!(parse_color("junk"), [91, 147, 255]);
        let icon = icon_rgba([1, 2, 3], 180);
        assert!(icon.chunks(4).any(|p| p == [1, 2, 3, 255]));
    }
}

/// Whether a tool call drives the screen, mouse or keyboard. Assistants sometimes
/// do this from a shell instead of the computer-use tools, and it must still show.
pub fn uses_computer(tool: &str, input: &Value) -> bool {
    let lower = tool.to_lowercase();
    if lower.starts_with("mcp__") && lower.split("__").nth(1).is_some_and(|server| server.contains("computer")) { return true; }
    if tool != "Bash" { return false; }
    const DRIVERS: [&str; 10] = ["xdotool", "ydotool", "wtype", "kdotool", "dotool", "spectacle", "grim", "maim", "scrot", "gnome-screenshot"];
    input["command"].as_str().unwrap_or("").split([';', '|', '&', '\n', '(', ')', '`']).any(|part| {
        // The program being run: skip wrappers and VAR=value assignments.
        part.split_whitespace()
            .find(|w| !w.contains('=') && !matches!(*w, "sudo" | "env" | "nohup" | "timeout" | "exec" | "then" | "do") && w.parse::<f64>().is_err())
            .is_some_and(|w| DRIVERS.contains(&w.rsplit('/').next().unwrap_or(w)))
    })
}

#[cfg(test)]
mod computer_tests {
    use super::*;

    #[test]
    fn spots_computer_control() {
        let bash = |c: &str| uses_computer("Bash", &json!({ "command": c }));
        for yes in ["xdotool click 1", "sleep 1 && spectacle -b -n -o /tmp/a.png", "DISPLAY=:0 /usr/bin/ydotool type hi", "timeout 5 grim a.png"] { assert!(bash(yes), "{yes}"); }
        for no in ["which xdotool", "sudo pacman -S maim", "grep spectacle notes.txt", "ls"] { assert!(!bash(no), "{no}"); }
        assert!(uses_computer("mcp__computer__screenshot", &Value::Null));
        assert!(uses_computer("mcp__computer-use__click", &Value::Null));
        assert!(!uses_computer("mcp__github__search", &Value::Null));
    }
}

/// What to do with a shell command when the user lets commands run without asking.
#[derive(Debug, PartialEq)]
pub enum Verdict { Allow, Ask, Block(String) }

/// The blocked list as typed in Settings: commas or new lines.
pub fn blocked_list(text: &str) -> Vec<String> {
    text.split([',', '\n']).map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.contains(['(', ')', '*', ':']))
        .collect()
}

/// Block a command that runs a blocked program. One that only mentions it, for
/// instance inside quotes, might still run it, so that one is left to the user.
pub fn check_command(command: &str, blocked: &[String]) -> Verdict {
    let clean = |w: &str| w.trim_matches(['"', '\'', '\\', '$', '{', '}']).to_string();
    let parts: Vec<Vec<String>> = command.split([';', '|', '&', '\n', '(', ')', '`'])
        .map(|p| p.split_whitespace().map(clean).collect()).collect();
    let mut verdict = Verdict::Allow;
    for entry in blocked {
        let wanted: Vec<&str> = entry.split(' ').collect();
        let matches = |words: &[String]| words.len() >= wanted.len() && wanted.iter().zip(words).enumerate().all(|(i, (w, word))| {
            // `/usr/bin/rm` is rm, and `mkfs` covers `mkfs.ext4`.
            let word = if i == 0 { word.rsplit('/').next().unwrap_or(word) } else { word };
            word == *w || (i == 0 && word.strip_prefix(w).is_some_and(|r| r.starts_with('.')))
        });
        for words in &parts {
            let start = words.iter().position(|w| !w.contains('=') && !["sudo", "env", "nohup", "timeout", "exec", "then", "do", "time", "command"].contains(&w.as_str()) && w.parse::<f64>().is_err());
            // The wrappers count too, so that blocking sudo blocks `sudo ls`.
            if (0..=start.unwrap_or(0)).any(|i| matches(&words[i.min(words.len())..])) { return Verdict::Block(entry.clone()); }
            if (0..words.len()).any(|i| matches(&words[i..])) { verdict = Verdict::Ask; }
        }
    }
    verdict
}

#[cfg(test)]
mod command_tests {
    use super::*;

    #[test]
    fn blocked_commands() {
        let list = blocked_list("sudo, rm\nmkfs, git push, --bad, Bash(x)");
        assert_eq!(list, ["sudo", "rm", "mkfs", "git push"]);
        for c in ["rm -rf x", "ls && /bin/rm x", "sudo ls", "FOO=1 rm x", "mkfs.ext4 /dev/sda", "git push -f", "echo $(rm x)", "timeout 5 rm x"] {
            assert!(matches!(check_command(c, &list), Verdict::Block(_)), "{c}");
        }
        for c in ["bash -c 'rm -rf x'", "find . -exec rm {} +", "ls | xargs rm"] { assert_eq!(check_command(c, &list), Verdict::Ask, "{c}"); }
        for c in ["ls -la", "git status", "npm run format", "cargo build"] { assert_eq!(check_command(c, &list), Verdict::Allow, "{c}"); }
    }
}

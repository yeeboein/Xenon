//! Fitting into the desktop: its colours, KRunner, and folders opened from outside.
use gtk::gio;
use gtk::glib;
use gtk::prelude::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// A folder named on the command line, as in `xenon .` or "Open in Xenon".
pub fn folder_arg(argv: &[String], cwd: &Path) -> Option<PathBuf> {
    argv.iter().skip(1).filter(|a| !a.starts_with('-')).find_map(|a| {
        let plain = a.strip_prefix("file://").map_or_else(|| a.clone(), percent_decode);
        cwd.join(plain).canonicalize().ok().filter(|p| p.is_dir())
    })
}

fn percent_decode(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(byte) => { out.push(byte); i += 3; }
            None => { out.push(b[i]); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The accent colour and light or dark choice in KDE's `kdeglobals`.
pub fn parse_kde(text: &str) -> Value {
    let mut section = "";
    let (mut accent, mut background) = (None, None);
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') { section = line; continue; }
        let Some((key, value)) = line.split_once('=') else { continue };
        let rgb: Vec<u8> = value.split(',').filter_map(|n| n.trim().parse().ok()).collect();
        if rgb.len() < 3 { continue; }
        match (section, key) {
            ("[General]", "AccentColor") => accent = Some(rgb),
            ("[Colors:Window]", "BackgroundNormal") => background = Some(rgb),
            ("[Colors:Selection]", "BackgroundNormal") if accent.is_none() => accent = Some(rgb),
            _ => {}
        }
    }
    json!({
        "accent": accent.map(|c| format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])),
        "theme": background.map(|c| if u32::from(c[0]) + u32::from(c[1]) + u32::from(c[2]) < 384 { "dark" } else { "light" }),
    })
}

const RUNNER: &str = r#"<node><interface name="org.kde.krunner1">
<method name="Actions"><arg type="a(sss)" direction="out"/></method>
<method name="Match"><arg name="query" type="s" direction="in"/><arg type="a(sssida{sv})" direction="out"/></method>
<method name="Run"><arg name="matchId" type="s" direction="in"/><arg name="actionId" type="s" direction="in"/></method>
</interface></node>"#;

pub const RUNNER_NAME: &str = "com.yeeboein.xenon.krunner";

/// What to ask, when a KRunner query starts with "xenon" or "claude".
pub fn runner_query(query: &str) -> Option<&str> {
    let (first, rest) = query.trim().split_once(' ')?;
    (first.eq_ignore_ascii_case("xenon") || first.eq_ignore_ascii_case("claude")).then(|| rest.trim()).filter(|r| !r.is_empty())
}

type Match = (String, String, String, i32, f64, HashMap<String, glib::Variant>);

/// Answer KRunner over D-Bus. `ask` is called with what to send.
pub fn krunner(ask: impl Fn(String) + Send + Sync + 'static) -> Result<(), String> {
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).map_err(|e| e.to_string())?;
    // Losing the message bus must not take the app with it.
    bus.set_exit_on_close(false);
    let node = gio::DBusNodeInfo::for_xml(RUNNER).map_err(|e| e.to_string())?;
    let interface = node.lookup_interface("org.kde.krunner1").ok_or("no interface")?;
    bus.register_object("/runner", &interface, move |_, _, _, _, method, args, reply| {
        match method {
            "Match" => {
                let query: String = args.child_value(0).get().unwrap_or_default();
                let found: Vec<Match> = runner_query(&query).map(|q| (q.to_string(), format!("Ask Claude: {q}"), "xenon".to_string(), 100, 1.0, HashMap::new())).into_iter().collect();
                reply.return_value(Some(&(found,).to_variant()));
            }
            "Run" => {
                if let Some(text) = args.child_value(0).get::<String>() { ask(text); }
                reply.return_value(None);
            }
            _ => reply.return_value(Some(&(Vec::<(String, String, String)>::new(),).to_variant())),
        }
    }, |_, _, _, _, _| false.to_variant(), |_, _, _, _, _, _| false).map_err(|e| e.to_string())?;
    // Ask for the name directly: the library's helper crashes when the bus goes away.
    bus.call_sync(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
        Some(&(RUNNER_NAME, 0u32).to_variant()), None, gio::DBusCallFlags::NONE, 3000, gio::Cancellable::NONE)
        .map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_folders_colours_and_queries() {
        let tmp = std::env::temp_dir().canonicalize().unwrap();
        let argv = |a: &str| vec!["xenon".to_string(), a.to_string()];
        assert_eq!(folder_arg(&argv("."), &tmp), Some(tmp.clone()));
        assert_eq!(folder_arg(&argv(&format!("file://{}", tmp.display())), Path::new("/")), Some(tmp.clone()));
        assert_eq!(folder_arg(&argv("--quick"), &tmp), None);
        assert_eq!(folder_arg(&argv("no-such-folder"), &tmp), None);
        assert_eq!(percent_decode("a%20b%zz%"), "a b%zz%");
        let kde = parse_kde("[Colors:Window]\nBackgroundNormal=32,35,38\n[General]\nAccentColor=146,110,228\n");
        assert_eq!(kde, json!({ "accent": "#926ee4", "theme": "dark" }));
        assert_eq!(parse_kde("")["theme"], Value::Null);
        assert_eq!(runner_query("claude fix my wifi"), Some("fix my wifi"));
        assert_eq!(runner_query("firefox"), None);
    }
}

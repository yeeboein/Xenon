//! Triggers for scheduled tasks, starting at login, and phone notifications.
use crate::project::{git, run};
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

fn newest(dir: &Path, depth: u8, seen: &mut u32, latest: &mut u128, size: &mut u64) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if *seen > 5000 { return; }
        let name = e.file_name();
        if name.to_string_lossy().starts_with('.') || ["node_modules", "target", "__pycache__", "dist", "build"].iter().any(|n| name == *n) { continue; }
        let Ok(meta) = e.path().symlink_metadata() else { continue };
        if meta.is_dir() && depth > 0 { newest(&e.path(), depth - 1, seen, latest, size); }
        else if meta.is_file() {
            *seen += 1;
            *size = size.wrapping_add(meta.len());
            if let Ok(t) = meta.modified().and_then(|m| m.duration_since(UNIX_EPOCH).map_err(std::io::Error::other)) { *latest = (*latest).max(t.as_nanos()); }
        }
    }
}

/// Something that differs when the thing a task watches for has happened.
/// `change`: any file in the folder. `pull`: the last `git pull`.
pub fn fingerprint(kind: &str, folder: &Path) -> String {
    if kind == "pull" {
        // The newest reflog entry that was a pull, so your own commits do not count.
        let log = git(folder, &["log", "-g", "-n", "50", "--format=%H %gD %gs", "--date=unix"], &[]).out;
        return log.lines().find(|l| l.split_once("} ").is_some_and(|(_, s)| s.starts_with("pull"))).unwrap_or("none").to_string();
    }
    let (mut seen, mut latest, mut size) = (0, 0, 0);
    newest(folder, 8, &mut seen, &mut latest, &mut size);
    format!("{seen}:{latest}:{size}")
}

/// Add or remove the entry that starts Xenon in the tray when you log in.
pub fn autostart(config: &Path, exe: &Path, on: bool) -> Result<(), String> {
    let file = config.join("autostart/xenon.desktop");
    if !on {
        return match fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    let exe = exe.to_str().filter(|p| !p.contains(['"', '\n', '\\', '`', '$'])).ok_or("Xenon's path cannot be written to a launcher")?;
    fs::create_dir_all(file.parent().unwrap_or(config)).map_err(|e| e.to_string())?;
    fs::write(file, format!("[Desktop Entry]\nType=Application\nName=Xenon\nExec=\"{exe}\" --hidden\nIcon=xenon\nX-GNOME-Autostart-enabled=true\n")).map_err(|e| e.to_string())
}

/// Send a short message to a push address such as an ntfy.sh topic.
pub fn phone(url: &str, text: &str) -> Result<(), String> {
    let url = url.trim();
    if !url.starts_with("https://") || url.contains(char::is_whitespace) { return Err("The address must start with https://".into()); }
    let r = run("curl", &["-sS", "--fail", "--proto", "=https", "--max-time", "15", "--data-raw", text, "--", url], Path::new("/"), &[], None);
    if r.ok { Ok(()) } else { Err(format!("Could not notify your phone: {}", r.err.trim())) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_changes_and_manages_the_login_entry() {
        let t = std::env::temp_dir().join(format!("xenon-auto-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        fs::create_dir_all(t.join("p/node_modules")).unwrap();
        let before = fingerprint("change", &t.join("p"));
        fs::write(t.join("p/node_modules/x"), "ignored").unwrap();
        assert_eq!(fingerprint("change", &t.join("p")), before);
        fs::write(t.join("p/a.txt"), "hi").unwrap();
        assert_ne!(fingerprint("change", &t.join("p")), before);
        assert_eq!(fingerprint("pull", &t.join("p")), "none");
        autostart(&t, Path::new("/usr/bin/xenon"), true).unwrap();
        assert!(fs::read_to_string(t.join("autostart/xenon.desktop")).unwrap().contains("Exec=\"/usr/bin/xenon\" --hidden"));
        autostart(&t, Path::new("/usr/bin/xenon"), false).unwrap();
        autostart(&t, Path::new("/usr/bin/xenon"), false).unwrap();
        assert!(phone("http://example.com", "x").is_err());
        let _ = fs::remove_dir_all(t);
    }
}

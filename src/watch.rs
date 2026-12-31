//! Things to watch: CI runs, listening servers, and frames for an exported replay.
use crate::project::run;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Recent GitHub Actions runs for the current branch. Empty without the GitHub CLI.
pub fn ci(cwd: &Path) -> Value {
    let branch = crate::project::git(cwd, &["symbolic-ref", "--short", "-q", "HEAD"], &[]).out.trim().to_string();
    if branch.is_empty() || branch.starts_with('-') { return json!([]); }
    let r = run("timeout", &["25", "gh", "run", "list", "--branch", &branch, "--limit", "8", "--json", "status,conclusion,displayTitle,workflowName,url"], cwd, &[], None);
    if !r.ok { return json!([]); }
    serde_json::from_str(&r.out).unwrap_or_else(|_| json!([]))
}

/// Listening sockets in /proc/net/tcp: inode -> port.
pub fn parse_tcp(table: &str) -> HashMap<u64, u16> {
    table.lines().skip(1).filter_map(|line| {
        let mut f = line.split_whitespace();
        let local = f.nth(1)?;
        if f.nth(1)? != "0A" { return None; } // listening only
        let inode = f.nth(5)?.parse().ok()?;
        Some((inode, u16::from_str_radix(local.rsplit_once(':')?.1, 16).ok()?))
    }).collect()
}

/// Your own programs that are listening for connections.
pub fn ports() -> Vec<Value> {
    let mut sockets = HashMap::new();
    for table in ["/proc/net/tcp", "/proc/net/tcp6"] { sockets.extend(parse_tcp(&fs::read_to_string(table).unwrap_or_default())); }
    let mut found: Vec<(u16, i32, String, String)> = Vec::new();
    for entry in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<i32>().ok()) else { continue };
        if pid == std::process::id() as i32 { continue; }
        // Unreadable for other users' processes, which leaves them out.
        for fd in fs::read_dir(entry.path().join("fd")).into_iter().flatten().flatten() {
            let Ok(link) = fs::read_link(fd.path()) else { continue };
            let Some(inode) = link.to_str().and_then(|l| l.strip_prefix("socket:[")?.strip_suffix(']')?.parse::<u64>().ok()) else { continue };
            let Some(port) = sockets.get(&inode) else { continue };
            if found.iter().any(|f| f.0 == *port && f.1 == pid) { continue; }
            let name = fs::read_to_string(entry.path().join("comm")).unwrap_or_default().trim().to_string();
            let folder = fs::read_link(entry.path().join("cwd")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            found.push((*port, pid, name, folder));
        }
    }
    found.sort();
    found.into_iter().map(|(port, pid, name, folder)| json!({ "port": port, "pid": pid, "name": name, "folder": folder })).collect()
}

/// Ask a server to stop, but only if it is still the one that was listed.
pub fn stop(port: u64, pid: u64) -> Result<(), String> {
    if !ports().iter().any(|p| p["port"] == port && p["pid"] == pid) { return Err("That server is no longer running".into()); }
    let pid = i32::try_from(pid).ok().filter(|p| *p > 1).ok_or("not a process")?;
    if unsafe { libc::kill(pid, libc::SIGTERM) } == 0 { Ok(()) } else { Err("Could not stop it".into()) }
}

// ---------- exported replay ----------

fn frames_dir(data: &Path) -> PathBuf { data.join("video-frames") }

pub fn video_start(data: &Path) -> Result<(), String> {
    let dir = frames_dir(data);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())
}

pub fn video_frame(data: &Path, n: u64, png: &str) -> Result<(), String> {
    if n >= 6000 { return Err("The video is too long".into()); }
    let bytes = STANDARD.decode(png).map_err(|_| "bad frame")?;
    fs::write(frames_dir(data).join(format!("{n:05}.png")), bytes).map_err(|e| e.to_string())
}

pub fn video_save(data: &Path, file: &Path) -> Result<(), String> {
    let dir = frames_dir(data);
    let out = file.to_str().ok_or("That file name cannot be used")?;
    let r = run("ffmpeg", &["-y", "-loglevel", "error", "-framerate", "12", "-i", "%05d.png", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", out], &dir, &[], None);
    let _ = fs::remove_dir_all(&dir);
    if r.ok { Ok(()) } else { Err(format!("ffmpeg could not make the video. Is it installed? {}", r.err.trim().chars().take(300).collect::<String>())) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_become_a_video() {
        if !run("ffmpeg", &["-version"], Path::new("/"), &[], None).ok { return; }
        let t = std::env::temp_dir().join(format!("xenon-video-test-{}", std::process::id()));
        video_start(&t).unwrap();
        // A one pixel PNG.
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        for n in 0..6 { video_frame(&t, n, png).unwrap(); }
        let out = t.join("out.mp4");
        video_save(&t, &out).unwrap();
        assert!(fs::metadata(&out).unwrap().len() > 100);
        let _ = fs::remove_dir_all(t);
    }

    #[test]
    fn finds_listening_ports() {
        let table = "  sl  local_address rem_address   st tx rx tr when retr uid timeout inode\n\
                     0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1\n\
                     1: 0100007F:1F90 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 4343 1\n";
        let found = parse_tcp(table);
        assert_eq!(found.get(&4242), Some(&3000));
        assert_eq!(found.len(), 1);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(parse_tcp(&fs::read_to_string("/proc/net/tcp").unwrap()).values().any(|p| *p == port));
    }
}

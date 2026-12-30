//! Reading replies aloud with whatever speech program is installed.
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

static SPEAKING: Mutex<Option<Child>> = Mutex::new(None);

/// Read `text`, replacing anything being read. Empty text just stops.
pub fn speak(text: &str) -> Result<(), String> {
    if let Some(mut c) = SPEAKING.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
        if crate::linux::has("spd-say") { let _ = Command::new("spd-say").arg("-S").status(); }
    }
    if text.trim().is_empty() { return Ok(()); }
    let (program, args): (&str, &[&str]) = if crate::linux::has("espeak-ng") { ("espeak-ng", &["--stdin"]) }
        else if crate::linux::has("spd-say") { ("spd-say", &["-w", "-e"]) }
        else { return Err("Install espeak-ng to read replies aloud".into()) };
    let mut child = Command::new(program).args(args).stdin(Stdio::piped()).stdout(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    if let Some(mut input) = child.stdin.take() {
        let text: String = text.chars().take(20_000).collect();
        std::thread::spawn(move || { let _ = input.write_all(text.as_bytes()); });
    }
    *SPEAKING.lock().unwrap() = Some(child);
    Ok(())
}

//! Commands on a pseudo-terminal for the terminal panel.
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::path::Path;

pub struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

/// Whole UTF-8 characters from the front of `buf`; an unfinished one stays behind.
fn take_text(buf: &mut Vec<u8>) -> String {
    let end = match std::str::from_utf8(buf) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => buf.len(),
    };
    String::from_utf8_lossy(&buf.drain(..end).collect::<Vec<_>>()).into_owned()
}

impl Term {
    pub fn open(cmd: &[String], cwd: &Path, data: impl Fn(String) + Send + 'static, exit: impl FnOnce(u32) + Send + 'static) -> Result<Term, String> {
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
        let mut builder = CommandBuilder::new(&cmd[0]);
        builder.args(&cmd[1..]);
        builder.cwd(cwd);
        builder.env("TERM", "xterm-256color");
        if std::env::var_os("XENON_FORCED_X11").is_some() { builder.env_remove("GDK_BACKEND"); }
        let mut child = pair.slave.spawn_command(builder).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let killer = child.clone_killer();
        std::thread::spawn(move || {
            let mut chunk = [0u8; 65536];
            let mut held = Vec::new();
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 { break; }
                held.extend_from_slice(&chunk[..n]);
                data(take_text(&mut held));
            }
            exit(child.wait().map(|s| s.exit_code()).unwrap_or(1));
        });
        Ok(Term { writer: pair.master.take_writer().map_err(|e| e.to_string())?, master: pair.master, killer })
    }

    pub fn input(&mut self, data: &str) { let _ = self.writer.write_all(data.as_bytes()); }

    pub fn resize(&self, rows: u16, cols: u16) {
        let _ = self.master.resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 });
    }
}

impl Drop for Term {
    fn drop(&mut self) { let _ = self.killer.kill(); }
}

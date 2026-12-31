//! One running CLI process speaking newline-delimited JSON.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub const MODES: [&str; 5] = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

#[derive(Default)]
pub struct Options {
    pub bin: String,
    pub cwd: std::path::PathBuf,
    pub mode: String,
    pub model: String,
    pub effort: String,
    pub resume: String,
    pub resume_at: String,
    pub worktree: bool,
    pub allow_bypass: bool,
    /// Let it drive your browser through the Claude in Chrome extension.
    pub chrome: bool,
    pub mcp_config: Option<Value>,
    /// Extra instructions added to the system prompt.
    pub system: String,
    /// Shell commands this session may never run.
    pub blocked: Vec<String>,
    /// Extra settings JSON: sandbox and private folders.
    pub settings: Option<String>,
}

fn only(s: &str, extra: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

pub fn build_args(o: &Options) -> Vec<String> {
    let mut a: Vec<String> = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages", "--permission-prompt-tool", "stdio"].iter().map(|s| s.to_string()).collect();
    let mut add = |items: &[&str]| a.extend(items.iter().map(|s| s.to_string()));
    add(&["--permission-mode", if MODES.contains(&o.mode.as_str()) { &o.mode } else { "default" }]);
    if o.allow_bypass { add(&["--allow-dangerously-skip-permissions"]); }
    if o.chrome { add(&["--chrome"]); }
    if only(&o.model, "._-[]") { add(&["--model", &o.model]); }
    if EFFORTS.contains(&o.effort.as_str()) { add(&["--effort", &o.effort]); }
    if only(&o.resume, "_-") { add(&["--resume", &o.resume]); }
    if o.worktree && o.resume.is_empty() { add(&["--worktree"]); }
    // Branch from an earlier reply, leaving the original conversation alone.
    if only(&o.resume, "_-") && o.resume_at.len() == 36 && only(&o.resume_at, "-") {
        add(&["--resume-session-at", &o.resume_at, "--fork-session"]);
    }
    if let Some(c) = &o.mcp_config { add(&["--mcp-config", &c.to_string()]); }
    if !o.blocked.is_empty() {
        add(&["--disallowedTools"]);
        for c in &o.blocked { add(&[&format!("Bash({c}:*)")]); }
    }
    if let Some(s) = &o.settings { add(&["--settings", s]); }
    if !o.system.is_empty() { add(&["--append-system-prompt", &o.system]); }
    a
}

pub struct Session {
    stdin: Mutex<Option<ChildStdin>>,
    pid: i32,
    counter: AtomicU64,
    pending: Mutex<HashMap<String, Sender<Result<Value, String>>>>,
    pub closed: AtomicBool,
}

pub enum Event {
    Message(Value),
    Exit { code: i32, detail: String },
}

impl Session {
    pub fn start(o: Options, on: impl Fn(Event) + Send + Sync + 'static) -> Result<Arc<Session>, String> {
        let mut command = Command::new(&o.bin);
        // Programs started from here keep the desktop's own display choice.
        if std::env::var_os("XENON_FORCED_X11").is_some() { command.env_remove("GDK_BACKEND"); }
        let mut child: Child = command
            .args(build_args(&o))
            .current_dir(&o.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start {}: {e}", o.bin))?;
        let session = Arc::new(Session {
            stdin: Mutex::new(child.stdin.take()),
            pid: child.id() as i32,
            counter: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        });
        let stderr = child.stderr.take().unwrap();
        let errors = thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut tail = Vec::new();
            let mut chunk = [0u8; 2048];
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 { break; }
                tail.extend_from_slice(&chunk[..n]);
                if tail.len() > 4000 { tail.drain(..tail.len() - 4000); }
            }
            String::from_utf8_lossy(&tail).trim().to_string()
        });
        let stdout = child.stdout.take().unwrap();
        let me = session.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
                let Ok(msg) = serde_json::from_slice::<Value>(&line) else { continue };
                if msg["type"] == "control_response" {
                    let res = &msg["response"];
                    if let Some(tx) = me.pending.lock().unwrap().remove(res["request_id"].as_str().unwrap_or("")) {
                        let _ = tx.send(if res["subtype"] == "error" {
                            Err(res["error"].as_str().unwrap_or("error").to_string())
                        } else {
                            Ok(res["response"].clone())
                        });
                    }
                    continue;
                }
                on(Event::Message(msg));
            }
            let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
            me.closed.store(true, Ordering::SeqCst);
            me.pending.lock().unwrap().clear();
            on(Event::Exit { code, detail: errors.join().unwrap_or_default() });
        });
        Ok(session)
    }

    fn write(&self, v: &Value) {
        if let Some(stdin) = self.stdin.lock().unwrap().as_mut() {
            let _ = writeln!(stdin, "{v}").and_then(|_| stdin.flush());
        }
    }

    /// Send a control request and wait for its answer.
    pub fn control(&self, request: Value) -> Result<Value, String> {
        let id = format!("x{}", self.counter.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        self.write(&json!({ "type": "control_request", "request_id": id, "request": request }));
        rx.recv_timeout(Duration::from_secs(30)).map_err(|_| "No answer from the CLI".to_string())?
    }

    pub fn send(&self, content: Value) {
        self.write(&json!({ "type": "user", "message": { "role": "user", "content": content }, "parent_tool_use_id": null, "session_id": "" }));
    }

    /// Answer a permission prompt raised by the CLI.
    pub fn respond(&self, request_id: &str, response: Value) {
        self.write(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": request_id, "response": response } }));
    }

    pub fn kill(self: &Arc<Self>) {
        if self.closed.load(Ordering::SeqCst) { return; }
        self.stdin.lock().unwrap().take();
        unsafe { libc::kill(self.pid, libc::SIGTERM) };
        let me = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(3));
            if !me.closed.load(Ordering::SeqCst) { unsafe { libc::kill(me.pid, libc::SIGKILL) }; }
        });
    }
}

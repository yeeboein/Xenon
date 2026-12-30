//! The computer-use border on Wayland (KDE, Hyprland, Sway), drawn with the
//! layer-shell protocol. It runs as a second process, `xenon --rim <colour>`,
//! because the app itself draws through XWayland.
use gtk::glib;
use gtk::prelude::*;
use gtk_layer_shell::{Edge, Layer, LayerShell};
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

const SIZE: i32 = 6;
static HELPER: Mutex<Option<Child>> = Mutex::new(None);

/// Start the helper. False where the desktop has no layer shell (GNOME, X11).
pub fn show(color: &str, on_stop: impl Fn() + Send + 'static) -> bool {
    if std::env::var_os("WAYLAND_DISPLAY").is_none() { return false; }
    let mut held = HELPER.lock().unwrap();
    if held.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None))) { return true; }
    let Ok(exe) = std::env::current_exe() else { return false };
    let Ok(mut child) = Command::new(exe).args(["--rim", color]).env("GDK_BACKEND", "wayland")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn() else { return false };
    let Some(out) = child.stdout.take() else { return false };
    let mut lines = BufReader::new(out).lines();
    if lines.next().and_then(Result::ok).as_deref() != Some("ok") {
        let _ = child.kill();
        let _ = child.wait();
        return false;
    }
    std::thread::spawn(move || { if lines.map_while(Result::ok).any(|l| l == "stop") { on_stop(); } });
    *held = Some(child);
    true
}

pub fn hide() {
    if let Some(mut c) = HELPER.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn strip(monitor: &gtk::gdk::Monitor, edges: &[Edge], css: &gtk::CssProvider) -> gtk::Window {
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.init_layer_shell();
    window.set_layer(Layer::Overlay);
    window.set_namespace("xenon-rim");
    window.set_monitor(monitor);
    window.set_exclusive_zone(-1);
    for edge in edges { window.set_anchor(*edge, true); }
    if let Some(screen) = WidgetExt::screen(&window) { gtk::StyleContext::add_provider_for_screen(&screen, css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION); }
    window
}

/// The helper process: draw until the app closes our input or kills us.
pub fn serve(color: &str) {
    if gtk::init().is_err() || !gtk_layer_shell::is_supported() {
        println!("no");
        return;
    }
    let Some(display) = gtk::gdk::Display::default() else { return println!("no") };
    let [r, g, b] = crate::linux::parse_color(color);
    let css = gtk::CssProvider::new();
    let _ = css.load_from_data(format!(
        "window {{ background: rgb({r},{g},{b}); }} label {{ color: #fff; font-weight: 600; }} button {{ background: rgba(0,0,0,.28); color: #fff; border: 0; box-shadow: none; padding: 1px 12px; min-height: 0; }} button label {{ color: #fff; }}"
    ).as_bytes());
    let mut windows = Vec::new();
    for i in 0..display.n_monitors() {
        let Some(m) = display.monitor(i) else { continue };
        for (edges, w, h) in [
            ([Edge::Top, Edge::Left, Edge::Right].as_slice(), -1, SIZE),
            (&[Edge::Bottom, Edge::Left, Edge::Right], -1, SIZE),
            (&[Edge::Left, Edge::Top, Edge::Bottom], SIZE, -1),
            (&[Edge::Right, Edge::Top, Edge::Bottom], SIZE, -1),
        ] {
            let window = strip(&m, edges, &css);
            window.set_size_request(w, h);
            windows.push(window);
        }
    }
    if let Some(m) = display.primary_monitor().or_else(|| display.monitor(0)) {
        let badge = strip(&m, &[Edge::Top], &css);
        badge.set_size_request(340, 34);
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
        row.set_halign(gtk::Align::Center);
        row.set_valign(gtk::Align::Center);
        row.add(&gtk::Label::new(Some("Xenon is using your computer")));
        let stop = gtk::Button::with_label("Stop");
        stop.connect_clicked(|_| println!("stop"));
        row.add(&stop);
        badge.add(&row);
        windows.push(badge);
    }
    windows.iter().for_each(|w| w.show_all());
    println!("ok");
    let (done, finished) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || { let _ = std::io::stdin().read_to_end(&mut Vec::new()); let _ = done.send(()); });
    glib::timeout_add_local(std::time::Duration::from_millis(300), move || {
        if finished.try_recv().is_ok() { gtk::main_quit(); return glib::ControlFlow::Break; }
        glib::ControlFlow::Continue
    });
    gtk::main();
}

//! A border round every screen while the computer is being driven.
//! These are override-redirect popups: the window manager is told to leave them
//! alone, so tiling rules and window decorations never touch them, and they never
//! take focus. Four thin strips cannot swallow a click in the middle of a screen.
//! Everything here must run on the GTK main thread.
use gtk::glib;
use gtk::prelude::*;
use std::cell::RefCell;

const SIZE: i32 = 6;

thread_local!(static SHOWN: RefCell<Option<(Vec<gtk::Window>, glib::SourceId)>> = const { RefCell::new(None) });

fn popup(x: i32, y: i32, w: i32, h: i32, css: &gtk::CssProvider) -> gtk::Window {
    let window = gtk::Window::new(gtk::WindowType::Popup);
    window.set_type_hint(gtk::gdk::WindowTypeHint::Notification);
    window.set_accept_focus(false);
    window.set_keep_above(true);
    window.set_size_request(w, h);
    window.style_context().add_provider(css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    window.move_(x, y);
    window
}

/// Popups can only be placed by coordinate on X11, including XWayland.
fn x11() -> bool {
    gtk::gdk::Display::default().is_some_and(|d| d.type_().name().contains("X11"))
}

/// Show the border. Returns false where it cannot be drawn.
pub fn show(color: &str, on_stop: impl Fn() + 'static) -> bool {
    if SHOWN.with(|s| s.borrow().is_some()) { return true; }
    if !x11() { return false; }
    let Some(display) = gtk::gdk::Display::default() else { return false };
    let [r, g, b] = crate::linux::parse_color(color);
    let css = gtk::CssProvider::new();
    let _ = css.load_from_data(format!(
        "window {{ background: rgb({r},{g},{b}); }} label {{ color: #fff; font-weight: 600; }} button {{ background: rgba(0,0,0,.28); color: #fff; border: 0; box-shadow: none; padding: 1px 12px; min-height: 0; }} button label {{ color: #fff; }}"
    ).as_bytes());
    let mut windows = Vec::new();
    for i in 0..display.n_monitors() {
        let Some(monitor) = display.monitor(i) else { continue };
        let m = monitor.geometry();
        for (x, y, w, h) in [
            (m.x(), m.y(), m.width(), SIZE),
            (m.x(), m.y() + m.height() - SIZE, m.width(), SIZE),
            (m.x(), m.y(), SIZE, m.height()),
            (m.x() + m.width() - SIZE, m.y(), SIZE, m.height()),
        ] {
            windows.push(popup(x, y, w, h, &css));
        }
    }
    if let Some(monitor) = display.primary_monitor().or_else(|| display.monitor(0)) {
        let m = monitor.geometry();
        let badge = popup(m.x() + m.width() / 2 - 170, m.y() + SIZE, 340, 34, &css);
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 12);
        row.set_halign(gtk::Align::Center);
        row.set_valign(gtk::Align::Center);
        let label = gtk::Label::new(Some("Xenon is using your computer"));
        let stop = gtk::Button::with_label("Stop");
        label.style_context().add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        stop.style_context().add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        stop.connect_clicked(move |_| on_stop());
        row.add(&label);
        row.add(&stop);
        badge.add(&row);
        windows.push(badge);
    }
    windows.iter().for_each(|w| w.show_all());
    // Panels, docks and tiling scripts may raise themselves; stay on top of them.
    let again = windows.clone();
    let timer = glib::timeout_add_local(std::time::Duration::from_millis(400), move || {
        again.iter().filter_map(|w| w.window()).for_each(|w| w.raise());
        glib::ControlFlow::Continue
    });
    SHOWN.with(|s| *s.borrow_mut() = Some((windows, timer)));
    true
}

pub fn hide() {
    if let Some((windows, timer)) = SHOWN.with(|s| s.borrow_mut().take()) {
        timer.remove();
        windows.into_iter().for_each(|w| unsafe { w.destroy() });
    }
}

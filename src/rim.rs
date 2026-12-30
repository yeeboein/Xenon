//! A border round every screen while the computer is being driven.
//! Plain GTK popup windows: they never take focus, the window manager leaves them
//! where they are put, and four thin strips can never swallow a click mid-screen.
//! Everything here must run on the GTK main thread.
use gtk::prelude::*;
use std::cell::RefCell;

const SIZE: i32 = 6;

thread_local!(static WINDOWS: RefCell<Vec<gtk::Window>> = const { RefCell::new(Vec::new()) });

fn popup(x: i32, y: i32, w: i32, h: i32, css: &gtk::CssProvider) -> gtk::Window {
    let window = gtk::Window::new(gtk::WindowType::Popup);
    window.set_accept_focus(false);
    window.set_keep_above(true);
    window.set_size_request(w, h);
    window.style_context().add_provider(css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    window.move_(x, y);
    window
}

pub fn show(color: &str, on_stop: impl Fn() + 'static) {
    if WINDOWS.with(|w| !w.borrow().is_empty()) { return; }
    let Some(display) = gtk::gdk::Display::default() else { return };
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
    WINDOWS.with(|w| *w.borrow_mut() = windows);
}

pub fn hide() {
    WINDOWS.with(|w| w.borrow_mut().drain(..).for_each(|win| unsafe { win.destroy() }));
}

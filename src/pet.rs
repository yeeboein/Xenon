//! Xen on your desktop while tasks run: a small hopping window in a corner.
//! An override-redirect popup, so no window manager tiles or decorates it.
//! Everything here must run on the GTK main thread.
use gtk::gdk;
use gtk::glib;
use gtk::prelude::*;

/// A ring shown for a moment where a click is about to land. Runs in its own process.
pub fn ghost(x: i32, y: i32, color: &str) {
    const SIZE: i32 = 46;
    if gtk::init().is_err() { return; }
    let color = color.parse::<gtk::gdk::RGBA>().unwrap_or_else(|_| gtk::gdk::RGBA::new(0.36, 0.58, 1.0, 1.0));
    let w = gtk::Window::new(gtk::WindowType::Popup);
    w.set_app_paintable(true);
    w.set_size_request(SIZE, SIZE);
    w.move_(x - SIZE / 2, y - SIZE / 2);
    // Only the ring itself is part of the window, so it works without a compositor.
    let ring = cairo::Region::create();
    let (c, outer, inner) = (SIZE as f64 / 2.0, SIZE as f64 / 2.0, SIZE as f64 / 2.0 - 5.0);
    for py in 0..SIZE {
        for px in 0..SIZE {
            let d = ((px as f64 + 0.5 - c).powi(2) + (py as f64 + 0.5 - c).powi(2)).sqrt();
            if d <= outer && d >= inner { let _ = ring.union_rectangle(&cairo::RectangleInt::new(px, py, 1, 1)); }
        }
    }
    w.connect_draw(move |_, cr| {
        cr.set_source_rgb(color.red(), color.green(), color.blue());
        let _ = cr.paint();
        gtk::glib::Propagation::Stop
    });
    w.show_all();
    w.shape_combine_region(Some(&ring));
    w.input_shape_combine_region(Some(&cairo::Region::create()));
    gtk::glib::timeout_add_local_once(std::time::Duration::from_millis(450), gtk::main_quit);
    gtk::main();
}
use std::cell::{Cell, RefCell};
use std::rc::Rc;

const PIXEL: f64 = 7.0;
/// The mascot, one string per row of the 12 by 8 grid.
const XEN: [&str; 8] = [
    ".##......##.", ".###....###.", "############", "############",
    "##..####..##", "##..####..##", "############", "############",
];

thread_local!(static PET: RefCell<Option<(gtk::Window, glib::SourceId)>> = const { RefCell::new(None) });

/// How high the hop is on this frame, in whole pixels.
fn lift(frame: u32, hop: i32) -> f64 {
    (f64::from(hop) * (1.0 - (f64::from(frame % 16) / 8.0 - 1.0).powi(2))).round()
}

pub fn hide() {
    PET.with(|p| {
        if let Some((window, timer)) = p.borrow_mut().take() {
            timer.remove();
            window.close();
        }
    });
}

pub fn show(color: &str, on_click: impl Fn() + 'static) {
    if PET.with(|p| p.borrow().is_some()) { return; }
    let Some(display) = gdk::Display::default() else { return };
    // Popups can only be placed by coordinate on X11, including XWayland.
    if !display.type_().name().contains("X11") { return; }
    let Some(monitor) = display.primary_monitor().or_else(|| display.monitor(0)) else { return };
    let [r, g, b] = crate::linux::parse_color(color).map(|c| f64::from(c) / 255.0);
    let (w, h, hop) = ((12.0 * PIXEL) as i32, (8.0 * PIXEL) as i32, 12);

    let window = gtk::Window::new(gtk::WindowType::Popup);
    window.set_type_hint(gdk::WindowTypeHint::Notification);
    window.set_accept_focus(false);
    window.set_keep_above(true);
    window.set_app_paintable(true);
    if let Some(visual) = WidgetExt::screen(&window).and_then(|s| s.rgba_visual()) { window.set_visual(Some(&visual)); }
    window.set_size_request(w, h + hop);
    let area = monitor.workarea();
    window.move_(area.x() + area.width() - w - 24, area.y() + area.height() - h - hop - 24);

    let step = Rc::new(Cell::new(0u32));
    let frame = step.clone();
    window.connect_draw(move |_, cr| {
        cr.set_operator(gtk::cairo::Operator::Source);
        cr.set_source_rgba(0.0, 0.0, 0.0, 0.0);
        let _ = cr.paint();
        cr.set_source_rgb(r, g, b);
        let up = lift(frame.get(), hop);
        for (y, row) in XEN.iter().enumerate() {
            for (x, c) in row.chars().enumerate() {
                if c == '#' { cr.rectangle(x as f64 * PIXEL, y as f64 * PIXEL + f64::from(hop) - up, PIXEL, PIXEL); }
            }
        }
        let _ = cr.fill();
        glib::Propagation::Stop
    });
    window.add_events(gdk::EventMask::BUTTON_PRESS_MASK);
    window.connect_button_press_event(move |_, _| { on_click(); glib::Propagation::Stop });
    window.show_all();

    let drawn = window.clone();
    let timer = glib::timeout_add_local(std::time::Duration::from_millis(60), move || {
        step.set(step.get().wrapping_add(1));
        // Cut the window to the mascot's outline, so it looks right with no compositor.
        let top = hop - lift(step.get(), hop) as i32;
        let region = gtk::cairo::Region::create();
        for (y, row) in XEN.iter().enumerate() {
            for (x, c) in row.chars().enumerate() {
                let size = PIXEL as i32;
                if c == '#' { let _ = region.union_rectangle(&gtk::cairo::RectangleInt::new(x as i32 * size, y as i32 * size + top, size, size)); }
            }
        }
        drawn.shape_combine_region(Some(&region));
        drawn.queue_draw();
        glib::ControlFlow::Continue
    });
    PET.with(|p| *p.borrow_mut() = Some((window, timer)));
}

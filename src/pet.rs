//! Xen on your desktop while tasks run: a small hopping window in a corner.
//! An override-redirect popup, so no window manager tiles or decorates it.
//! Everything here must run on the GTK main thread.
use gtk::gdk;
use gtk::glib;
use gtk::prelude::*;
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

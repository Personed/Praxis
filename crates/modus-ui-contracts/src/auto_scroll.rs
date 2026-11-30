//! Pure auto-scroll and scroll-affordance decisions shared with the renderer.

pub fn distance_from_bottom(scroll_height: f64, client_height: f64, scroll_top: f64) -> f64 {
    scroll_height - client_height - scroll_top
}

pub fn can_scroll(scroll_height: f64, client_height: f64) -> bool {
    scroll_height - client_height > 1.0
}

pub fn should_show_scroll_to_latest(distance: f64, viewport_height: f64) -> bool {
    viewport_height > 0.0 && distance > viewport_height
}

pub fn should_auto_follow(working: bool, user_scrolled: bool) -> bool {
    working && !user_scrolled
}

pub fn should_pin_on_end(was_working: bool, working: bool, user_scrolled: bool) -> bool {
    was_working && !working && !user_scrolled
}

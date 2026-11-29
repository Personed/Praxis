use dioxus::prelude::*;

use crate::joined_class;

/// Icon-plus-label row for menu surfaces, matching `MenuRow` visual semantics.
///
/// Base UI keyboard/highlight coordination is supplied by the host menu plugin;
/// this primitive owns row structure, danger tone, close-on-click metadata, and click wiring.
#[component]
pub fn MenuRow(
    icon: Element,
    children: Element,
    danger: Option<bool>,
    close_on_click: Option<bool>,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let danger = danger.unwrap_or(false);
    let close_on_click = close_on_click.unwrap_or(true);
    let class_name = joined_class([
        "flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm outline-none select-none data-highlighted:bg-hover",
        if danger { "text-danger" } else { "text-fg" },
    ]);
    let click = move |event: MouseEvent| {
        if let Some(handler) = onclick {
            handler.call(event);
        }
    };
    rsx! {
        div {
            class: class_name,
            "data-close-on-click": if close_on_click { "true" } else { "false" },
            onclick: click,
            role: "menuitem",
            tabindex: "-1",
            span { class: "flex size-4 shrink-0 items-center justify-center",
                {icon}
            }
            {children}
        }
    }
}

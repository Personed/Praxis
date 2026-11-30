//! Controlled SSR frames for the Files panel (`features/files/FilesPanel.tsx`
//! and `UnsavedChangesDialog.tsx`).
//!
//! These render the static markup only: tree rows, the tree placeholder
//! message, the breadcrumb, the kept-draft notice, viewer empty/centered
//! states and the open unsaved-changes dialog surface. The host keeps the
//! Base UI alert dialog runtime (portal, focus trap/guards, Save initial focus,
//! Esc as Cancel, inert outside), file reads/writes, watchers, Monaco, tree
//! resize, material icon URL resolution and navigation.

use dioxus::prelude::*;
use modus_ui_contracts::{
    FileTreeListState, file_breadcrumb_model, file_row_padding_left, files_search_text,
};
use serde_json::json;

use crate::{EmptyStateContent, joined_class};

const DIALOG_BACKDROP_CLASS: &str = "fixed inset-0 z-50 bg-black/50 transition-opacity duration-(--motion-duration-base) ease-standard motion-reduce:transition-reduced-fade data-ending-style:opacity-0 data-starting-style:opacity-0";
const DIALOG_POPUP_CLASS: &str = "-translate-x-1/2 -translate-y-1/2 fixed top-1/2 left-1/2 z-50 w-[min(400px,calc(100vw-2rem))] origin-center overflow-hidden popup-chrome px-4 pt-3.5 pb-3 outline-none transition-[transform,opacity,scale] duration-(--motion-duration-base) ease-standard motion-reduce:transition-reduced-fade data-ending-style:scale-[0.96] data-ending-style:opacity-0 data-starting-style:scale-[0.96] data-starting-style:opacity-0";
const DIALOG_BUTTON_CLASS: &str = "h-8 rounded-md px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/35 disabled:opacity-50";
const FILE_ROW_CLASS: &str = "flex h-9 w-full min-w-0 items-center gap-1.5 rounded-sm pr-2 text-left text-2xs font-normal leading-none transition-colors";
const MUTED_DOT_CLASS: &str = "size-1.5 shrink-0 rounded-full bg-fg-muted/70";

fn files_text(key: &str, locale: Option<&str>) -> String {
    files_search_text(key, locale, None)
}

fn call(handler: Option<EventHandler<MouseEvent>>, event: MouseEvent) {
    if let Some(handler) = handler {
        handler.call(event);
    }
}

/// "Save / Discard / Cancel" before leaving a dirty file. Renders nothing when
/// closed; when open, the backdrop and `role="alertdialog"` popup that the
/// host portals and focus-traps (Save is the host's initial focus target).
#[component]
pub fn UnsavedChangesDialogFrame(
    open: bool,
    file_name: String,
    error: Option<String>,
    busy: Option<bool>,
    locale: Option<String>,
    /// Prefix for the title/description ids wired to `aria-labelledby`/`aria-describedby`.
    id_prefix: Option<String>,
    on_save: Option<EventHandler<MouseEvent>>,
    on_discard: Option<EventHandler<MouseEvent>>,
    on_cancel: Option<EventHandler<MouseEvent>>,
) -> Element {
    if !open {
        return rsx! {};
    }
    let busy = busy.unwrap_or(false);
    let locale = locale.as_deref();
    let prefix = id_prefix.unwrap_or_else(|| "unsaved-changes".to_string());
    let title_id = format!("{prefix}-title");
    let description_id = format!("{prefix}-description");
    let title = files_search_text(
        "files.dialogTitle",
        locale,
        Some(&json!({ "name": file_name })),
    );
    let description = files_text("files.dialogDescription", locale);
    let error = error.filter(|error| !error.is_empty()).map(|message| {
        files_search_text(
            "files.saveFailed",
            locale,
            Some(&json!({ "message": message })),
        )
    });
    let cancel_class = joined_class([
        DIALOG_BUTTON_CLASS,
        "text-fg-muted hover:bg-hover hover:text-fg",
    ]);
    let discard_class = joined_class([DIALOG_BUTTON_CLASS, "text-danger hover:bg-danger/8"]);
    let save_class = joined_class([
        DIALOG_BUTTON_CLASS,
        "bg-accent text-on-accent hover:opacity-90",
    ]);
    rsx! {
        div {
            "data-open": "",
            role: "presentation",
            "aria-hidden": "true",
            class: DIALOG_BACKDROP_CLASS,
        }
        div {
            "data-open": "",
            role: "alertdialog",
            tabindex: "-1",
            "data-unsaved-dialog": "",
            class: DIALOG_POPUP_CLASS,
            "aria-labelledby": "{title_id}",
            "aria-describedby": "{description_id}",
            h2 { id: "{title_id}", class: "font-medium text-fg text-sm", "{title}" }
            p {
                id: "{description_id}",
                class: "mt-1 text-fg-muted text-xs leading-relaxed",
                "{description}"
            }
            if let Some(error) = error {
                div {
                    class: "mt-2 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-md border border-danger/30 bg-danger/8 px-2.5 py-2 text-danger text-xs",
                    role: "alert",
                    "{error}"
                }
            }
            div { class: "mt-3 flex items-center justify-end gap-2",
                button {
                    class: cancel_class,
                    disabled: busy,
                    onclick: move |event| call(on_cancel, event),
                    r#type: "button",
                    {files_text("files.cancel", locale)}
                }
                button {
                    class: discard_class,
                    disabled: busy,
                    onclick: move |event| call(on_discard, event),
                    r#type: "button",
                    {files_text("files.discard", locale)}
                }
                button {
                    class: save_class,
                    disabled: busy,
                    onclick: move |event| call(on_save, event),
                    r#type: "button",
                    {files_text("files.save", locale)}
                }
            }
        }
    }
}

fn tabler_svg(size: &'static str, stroke: &'static str, class: String, body: Element) -> Element {
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: size,
            height: size,
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: stroke,
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class,
            {body}
        }
    }
}

fn chevron_right(
    size: &'static str,
    stroke: &'static str,
    class: &str,
    open: Option<bool>,
) -> Element {
    let class = format!("tabler-icon tabler-icon-chevron-right {class}");
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: size,
            height: size,
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: stroke,
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class,
            "data-open": if open == Some(true) { Some("") } else { None },
            path { d: "M9 6l6 6l-6 6" }
        }
    }
}

/// Tabler `folders` glyph of the viewer empty state.
fn folders_icon() -> Element {
    tabler_svg(
        "22",
        "1.4",
        "tabler-icon tabler-icon-folders".to_string(),
        rsx! {
            path { d: "M9 3h3l2 2h5a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2" }
            path { d: "M17 16v2a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2h2" }
        },
    )
}

/// One tree row. The host resolves `icon_url` (material icon asset) or passes
/// the Tabler folder/file `fallback_icon`; activation (toggle/open) is host-bound.
#[component]
pub fn FileTreeRow(
    name: String,
    relative_path: String,
    directory: bool,
    depth: usize,
    expanded: Option<bool>,
    loading: Option<bool>,
    selected: Option<bool>,
    icon_url: Option<String>,
    fallback_icon: Option<Element>,
    onclick: Option<EventHandler<MouseEvent>>,
) -> Element {
    let expanded = expanded.unwrap_or(false);
    let loading = loading.unwrap_or(false);
    let class_name = joined_class([
        FILE_ROW_CLASS,
        if selected.unwrap_or(false) {
            "bg-selected text-fg"
        } else {
            "text-fg hover:bg-hover"
        },
    ]);
    let padding = format!("padding-left: {}px;", file_row_padding_left(depth));
    rsx! {
        button {
            class: class_name,
            onclick: move |event| call(onclick, event),
            style: padding,
            title: "{relative_path}",
            r#type: "button",
            if directory {
                if loading {
                    {tabler_svg(
                        "12",
                        "1.5",
                        "tabler-icon tabler-icon-loader-2 shrink-0 animate-spin text-fg-faint motion-reduce:animate-pulse".to_string(),
                        rsx! { path { d: "M12 3a9 9 0 1 0 9 9" } },
                    )}
                } else {
                    {chevron_right(
                        "12",
                        "1.5",
                        "disclosure-chevron shrink-0 text-fg-faint duration-(--motion-duration-base)",
                        Some(expanded),
                    )}
                }
            } else {
                span { class: "w-3 shrink-0" }
            }
            if let Some(url) = icon_url {
                img {
                    alt: "",
                    class: "size-3.5 shrink-0 opacity-85",
                    draggable: "false",
                    src: "{url}",
                }
            } else if let Some(icon) = fallback_icon {
                {icon}
            }
            span { class: "min-w-0 flex-1 truncate tracking-normal", "{name}" }
        }
    }
}

/// Tree column placeholder (`noWorkspace` / `empty` / `noMatches`); nothing for `Rows`.
#[component]
pub fn FileTreeMessage(state: FileTreeListState, locale: Option<String>) -> Element {
    let Some(key) = state.text_key() else {
        return rsx! {};
    };
    rsx! {
        div { class: "px-3 py-2 text-fg-muted text-xs", {files_text(key, locale.as_deref())} }
    }
}

/// Toolbar breadcrumb: workspace root, then the open file's path segments; the
/// last segment carries the unsaved dot while `dirty`.
#[component]
pub fn FileBreadcrumb(
    cwd: Option<String>,
    relative_path: Option<String>,
    dirty: Option<bool>,
    locale: Option<String>,
) -> Element {
    let locale = locale.as_deref();
    let dirty = dirty.unwrap_or(false);
    let model = file_breadcrumb_model(
        cwd.as_deref(),
        relative_path.as_deref(),
        &files_text("files.workspaceFallback", locale),
    );
    let unsaved = files_text("files.unsavedChanges", locale);
    rsx! {
        div {
            class: "flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-sm",
            title: "{model.title}",
            span { class: "shrink-0 truncate text-fg-muted", "{model.root}" }
            for part in model.parts {
                span { key: "{part.key}", class: "flex min-w-0 items-center gap-1.5",
                    {chevron_right("15", "1.8", "toolbar-icon shrink-0", None)}
                    span {
                        class: if part.last { "min-w-0 truncate font-medium text-fg" } else { "min-w-0 truncate text-fg-muted" },
                        "{part.label}"
                    }
                    if part.last && dirty {
                        span {
                            "aria-label": "{unsaved}",
                            class: MUTED_DOT_CLASS,
                            role: "img",
                        }
                    }
                }
            }
        }
    }
}

/// Status strip shown while an external reveal kept the open dirty draft.
#[component]
pub fn KeptDraftNotice(locale: Option<String>) -> Element {
    rsx! {
        div {
            class: "flex shrink-0 items-center gap-1.5 border-hairline-soft border-b px-3 py-1 text-2xs text-fg-muted",
            "data-kept-draft-notice": "",
            role: "status",
            span { "aria-hidden": "true", class: MUTED_DOT_CLASS }
            {files_text("files.keptDraftNotice", locale.as_deref())}
        }
    }
}

/// Viewer body with no open file (static `EmptyState`; entrance motion is host-bound).
#[component]
pub fn FileViewerEmpty(locale: Option<String>) -> Element {
    let locale = locale.as_deref();
    rsx! {
        EmptyStateContent {
            hint: files_text("files.noFileOpen", locale),
            description: files_text("files.selectFile", locale),
            icon: folders_icon(),
        }
    }
}

/// Centered viewer message (read error, binary without preview).
#[component]
pub fn FileViewerCentered(message: String) -> Element {
    rsx! {
        div { class: "flex h-full items-center justify-center px-4 text-center text-fg-muted text-xs",
            "{message}"
        }
    }
}

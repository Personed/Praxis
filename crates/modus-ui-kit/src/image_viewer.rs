use dioxus::prelude::*;
use modus_ui_contracts::{ImageViewerStage, image_viewer_alt};

use crate::icons::{TablerGlyph, TablerIcon};
use crate::joined_class;

pub const IMAGE_THUMB_CLASS: &str = "cursor-zoom-in outline-none group-focus-visible:ring-2 group-focus-visible:ring-focus-ring/35 group-focus-visible:ring-offset-2";
pub const IMAGE_VIEWER_ACTION_CLASS: &str = "app-no-drag flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-fg-muted outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring/35 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg-muted";

/// `ImageThumb` markup: a transparent button around the unchanged `<img>`.
/// Natural-size capture and opening the viewer are host-bound.
#[component]
pub fn ImageThumbFrame(
    src: String,
    alt: Option<String>,
    class: Option<String>,
    title: Option<String>,
) -> Element {
    let alt = image_viewer_alt(alt.as_deref());
    rsx! {
        button { "aria-label": "Open image: {alt}", class: "group contents", r#type: "button",
            img {
                alt: alt.clone(),
                class: joined_class([IMAGE_THUMB_CLASS, class.as_deref().unwrap_or("")]),
                draggable: "false",
                title,
                src,
            }
        }
    }
}

#[component]
fn ViewerAction(label: String, icon: Option<Element>, disabled: Option<bool>) -> Element {
    rsx! {
        button {
            class: IMAGE_VIEWER_ACTION_CLASS,
            r#type: "button",
            disabled: disabled.unwrap_or(false),
            {icon}
            {label}
        }
    }
}

/// CSS pixel length as the browser serializes inline styles (float noise trimmed).
fn px(value: f64) -> String {
    let rounded = (value * 10_000.0).round() / 10_000.0;
    format!("{rounded}px")
}

/// Settled frame of the image viewer lightbox for a precomputed
/// `modus_ui_contracts::image_viewer_stage`.
///
/// Image loading, canvas stroke drawing, pointer capture, copy/save/encode
/// actions, the enter/exit motion (`image_viewer_motion`), and native-surface
/// suppression are host-bound. `drawing` swaps in the annotation canvas and
/// Undo/Cancel/Save toolbar; `editable` shows the Draw action.
#[component]
pub fn ImageViewerFrame(
    src: String,
    alt: Option<String>,
    stage: ImageViewerStage,
    drawing: Option<bool>,
    editable: Option<bool>,
    has_strokes: Option<bool>,
) -> Element {
    let alt = image_viewer_alt(alt.as_deref());
    let drawing = drawing.unwrap_or(false);
    let no_strokes = !has_strokes.unwrap_or(false);
    let stage_style = format!(
        "width: {}; height: {}; padding: {}; opacity: 1; transform: none;",
        px(stage.width),
        px(stage.height),
        px(stage.padding)
    );
    let image_style = format!(
        "width: {}; height: {};",
        px(stage.image_width),
        px(stage.image_height)
    );
    rsx! {
        div { class: "fixed inset-0 z-[100] flex items-center justify-center",
            div { "aria-hidden": "true", class: "absolute inset-0 bg-black/70", style: "opacity: 1;" }
            div {
                class: "relative z-10 flex items-center justify-center overflow-hidden popup-chrome",
                "data-image-viewer-stage": "",
                style: stage_style,
                div { class: "relative", style: image_style.clone(),
                    img {
                        alt,
                        class: "select-none rounded-lg object-contain",
                        draggable: "false",
                        style: image_style,
                        src,
                    }
                    if drawing {
                        canvas {
                            class: "absolute inset-0 cursor-crosshair touch-none rounded-lg",
                            height: "{stage.canvas_height}",
                            width: "{stage.canvas_width}",
                        }
                    }
                }
                div {
                    class: "app-no-drag absolute top-3 right-3 flex items-center gap-1.5 popup-chrome p-1",
                    style: "opacity: 1; transform: none;",
                    if drawing {
                        ViewerAction {
                            label: "Undo",
                            disabled: no_strokes,
                            icon: rsx! { TablerIcon { name: TablerGlyph::Rotate2, size: 14, stroke: "1.8" } },
                        }
                        ViewerAction { label: "Cancel" }
                        ViewerAction { label: "Save", disabled: no_strokes }
                    } else {
                        if editable.unwrap_or(false) {
                            ViewerAction {
                                label: "Draw",
                                icon: rsx! { TablerIcon { name: TablerGlyph::Pencil, size: 14, stroke: "1.8" } },
                            }
                        }
                        ViewerAction {
                            label: "Copy",
                            icon: rsx! { TablerIcon { name: TablerGlyph::Copy, size: 14, stroke: "1.8" } },
                        }
                        ViewerAction {
                            label: "Save",
                            icon: rsx! { TablerIcon { name: TablerGlyph::Download, size: 14, stroke: "1.8" } },
                        }
                        span { class: "mx-0.5 h-4 w-px bg-hairline" }
                        ViewerAction {
                            label: "Close",
                            icon: rsx! { TablerIcon { name: TablerGlyph::X, size: 14, stroke: "2" } },
                        }
                    }
                }
            }
        }
    }
}

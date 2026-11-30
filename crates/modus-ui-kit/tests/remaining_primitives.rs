use dioxus::prelude::*;
use modus_ui_contracts::{ImageSize, image_viewer_stage};
use modus_ui_kit::{
    Collapsible, CollapsibleContent, CollapsibleMotionFrame, CollapsibleTrigger, ImageThumbFrame,
    ImageViewerFrame, MorphingDialogClose, MorphingDialogFrame, MorphingDialogTitle,
    MorphingDialogTriggerFrame, TRACE_CLASS, TRACE_COLLAPSIBLE_CONTENT_CLASS,
    TRACE_COLLAPSIBLE_TRIGGER_CLASS, TRACE_LINE_CLASS, Trace, TraceCollapsible,
    TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine,
    TraceStatus, TraceTitle,
};

const TRACE_TSX: &str =
    include_str!("../../../apps/desktop/src/renderer/src/components/ui/trace.tsx");
const IMAGE_VIEWER_TSX: &str =
    include_str!("../../../apps/desktop/src/renderer/src/components/ui/ImageViewer.tsx");
const MORPHING_DIALOG_TSX: &str =
    include_str!("../../../apps/desktop/src/renderer/src/components/ui/MorphingDialog.tsx");

fn collapsible(open: bool) -> String {
    dioxus_ssr::render_element(rsx! {
        Collapsible { open,
            CollapsibleTrigger { open, panel_id: "p", "T" }
            CollapsibleContent { open, panel_id: "p", "C" }
        }
    })
}

#[test]
fn collapsible_matches_base_ui_settled_dom() {
    assert_eq!(
        collapsible(true),
        concat!(
            r#"<div data-open="" data-slot="collapsible"><button type="button" data-panel-open="" "#,
            r#"tabindex="0" aria-disabled="false" aria-controls="p" aria-expanded="true" "#,
            r#"data-slot="collapsible-trigger">T</button><div data-open="" id="p" "#,
            r#"style="--collapsible-panel-height: auto; --collapsible-panel-width: auto; animation-name: none;" "#,
            r#"data-slot="collapsible-content">C</div></div>"#,
        )
    );
    assert_eq!(
        collapsible(false),
        concat!(
            r#"<div data-closed="" data-slot="collapsible"><button type="button" tabindex="0" "#,
            r#"aria-disabled="false" aria-expanded="false" data-slot="collapsible-trigger">T</button></div>"#,
        )
    );
}

#[test]
fn collapsible_motion_frame_is_mounted_only_while_open() {
    let open = dioxus_ssr::render_element(rsx! {
        CollapsibleMotionFrame { open: true, class: "x", id: "cm", "Body" }
    });
    assert_eq!(
        open,
        concat!(
            r#"<div class="relative overflow-hidden x" data-collapsible-motion="true" id="cm" "#,
            r#"style="transform-origin: top; height: auto; opacity: 1;"><div style="opacity: 1; transform: none;">Body</div></div>"#,
        )
    );
    let closed = dioxus_ssr::render_element(rsx! {
        CollapsibleMotionFrame { open: false, "Body" }
    });
    assert_eq!(closed, "");
}

fn trace(open: bool) -> String {
    dioxus_ssr::render_element(rsx! {
        Trace {
            TraceLine { status: TraceStatus::Error,
                TraceIcon { "i" }
                TraceTitle { "Title" }
                TraceDescription { "2s" }
            }
            TraceCollapsible { open,
                TraceCollapsibleTrigger { open, panel_id: "p",
                    TraceLine { "Line" }
                }
                TraceCollapsibleContent { open, panel_id: "p", "Body" }
            }
        }
    })
}

#[test]
fn trace_matches_react_structure_and_classes() {
    for class in [
        TRACE_CLASS,
        TRACE_LINE_CLASS,
        TRACE_COLLAPSIBLE_TRIGGER_CLASS,
        TRACE_COLLAPSIBLE_CONTENT_CLASS,
    ] {
        assert!(TRACE_TSX.contains(class), "trace.tsx drifted: {class}");
    }
    let open = trace(true);
    assert!(
        open.starts_with(r#"<div data-slot="trace" class="flex w-full min-w-0 flex-col gap-2 "#)
    );
    assert!(open.contains(r#"<span data-slot="trace-line" data-status="error" class="flex w-fit"#));
    assert!(open.contains(r#"<span data-slot="trace-icon" aria-hidden="true" class="flex size-4"#));
    assert!(
        open.contains(r#"<span data-slot="trace-title" class="min-w-0 truncate">Title</span>"#)
    );
    assert!(open.contains(
        r#"<span data-slot="trace-description" class="shrink-0 text-muted-foreground/70 tabular-nums">2s</span>"#
    ));
    assert!(open.contains(
        r#"<div data-open="" data-slot="trace-collapsible" class="flex w-full min-w-0 flex-col">"#
    ));
    assert!(open.contains(
        r#"aria-controls="p" aria-expanded="true" data-slot="trace-collapsible-trigger""#
    ));
    assert!(open.contains(
        r#"class="tabler-icon tabler-icon-chevron-right"><path d="M9 6l6 6l-6 6"></path></svg>"#
    ));
    assert!(open.contains(r#"data-slot="trace-collapsible-content-inner""#));
    assert!(open.contains(">Body</div></div></div></div>"));

    let closed = trace(false);
    assert!(closed.contains(r#"<div data-closed="" data-slot="trace-collapsible""#));
    assert!(closed.contains(r#"aria-expanded="false" data-slot="trace-collapsible-trigger""#));
    assert!(!closed.contains("trace-collapsible-content"));
    assert!(!closed.contains("aria-controls"));
}

#[test]
fn morphing_dialog_frames_match_settled_react_dom() {
    let trigger = dioxus_ssr::render_element(rsx! {
        MorphingDialogTriggerFrame {
            unique_id: "u1",
            open: true,
            class: "trig",
            aria_label: "Open",
            title: "tt",
            "Trig"
        }
    });
    assert_eq!(
        trigger,
        concat!(
            r#"<button aria-controls="morphing-dialog-content-u1" aria-expanded="true" aria-haspopup="dialog" "#,
            r#"aria-label="Open" class="relative cursor-pointer trig" title="tt" type="button" style="opacity: 1;">Trig</button>"#,
        )
    );
    let dialog = dioxus_ssr::render_element(rsx! {
        MorphingDialogFrame { unique_id: "u1", open: true, class: "content",
            MorphingDialogTitle { unique_id: "u1", class: "title", "Title" }
            MorphingDialogClose {}
        }
    });
    assert_eq!(
        dialog,
        concat!(
            r#"<div class="fixed inset-0 z-50" data-testid="morphing-dialog-root"><div class="dialog-scrim absolute inset-0" style="opacity: 1;"></div>"#,
            r#"<div class="pointer-events-none absolute inset-0 flex items-center justify-center p-4"><div class="pointer-events-auto">"#,
            r#"<div aria-labelledby="morphing-dialog-title-u1" aria-modal="true" class="overflow-hidden content" "#,
            r#"data-testid="morphing-dialog-content" id="morphing-dialog-content-u1" role="dialog" style="opacity: 1;">"#,
            r#"<div class="title" id="morphing-dialog-title-u1">Title</div><button aria-label="Close" "#,
            r#"class="absolute top-3 right-3 flex size-7 items-center justify-center rounded-md text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus-ring/35" "#,
            r#"type="button"><span aria-hidden="true">×</span></button></div></div></div></div>"#,
        )
    );
    let closed = dioxus_ssr::render_element(rsx! {
        MorphingDialogFrame { unique_id: "u1", open: false, "x" }
    });
    assert_eq!(closed, "");
    assert!(MORPHING_DIALOG_TSX.contains(modus_ui_kit::MORPHING_DIALOG_CLOSE_CLASS));
}

#[test]
fn image_thumb_frame_matches_react_dom() {
    let html = dioxus_ssr::render_element(rsx! {
        ImageThumbFrame { src: "data:x", alt: "Shot", class: "thumb", title: "tt" }
    });
    assert_eq!(
        html,
        concat!(
            r#"<button aria-label="Open image: Shot" class="group contents" type="button"><img alt="Shot" "#,
            r#"class="cursor-zoom-in outline-none group-focus-visible:ring-2 group-focus-visible:ring-focus-ring/35 group-focus-visible:ring-offset-2 thumb" "#,
            r#"draggable="false" title="tt" src="data:x"/></button>"#,
        )
    );
    let fallback = dioxus_ssr::render_element(rsx! {
        ImageThumbFrame { src: "data:x" }
    });
    assert!(fallback.contains(r#"aria-label="Open image: image""#));
}

fn viewer(drawing: bool, editable: bool, has_strokes: bool) -> String {
    let stage = image_viewer_stage(
        ImageSize {
            width: 1024.0,
            height: 768.0,
        },
        ImageSize {
            width: 800.0,
            height: 800.0,
        },
    );
    dioxus_ssr::render_element(rsx! {
        ImageViewerFrame { src: "data:x", alt: "Shot", stage, drawing, editable, has_strokes }
    })
}

#[test]
fn image_viewer_frame_renders_settled_stage_and_toolbar() {
    let html = viewer(false, true, false);
    assert!(html.starts_with(concat!(
        r#"<div class="fixed inset-0 z-[100] flex items-center justify-center"><div aria-hidden="true" "#,
        r#"class="absolute inset-0 bg-black/70" style="opacity: 1;"></div>"#,
    )));
    assert!(html.contains(concat!(
        r#"data-image-viewer-stage="" style="width: 476.16px; height: 476.16px; padding: 16px; opacity: 1; transform: none;">"#,
        r#"<div class="relative" style="width: 444.16px; height: 444.16px;"><img alt="Shot" "#,
        r#"class="select-none rounded-lg object-contain" draggable="false" style="width: 444.16px; height: 444.16px;" src="data:x"/></div>"#,
    )));
    let labels: Vec<_> = ["Draw", "Copy", "Save", "Close"]
        .into_iter()
        .map(|label| html.find(&format!("</svg>{label}</button>")).expect(label))
        .collect();
    assert!(labels.windows(2).all(|pair| pair[0] < pair[1]));
    assert!(html.contains(r#"<span class="mx-0.5 h-4 w-px bg-hairline"></span>"#));
    assert!(!html.contains("<canvas"));
    assert!(!viewer(false, false, false).contains("Draw</button>"));
    assert!(IMAGE_VIEWER_TSX.contains(modus_ui_kit::IMAGE_VIEWER_ACTION_CLASS));
    assert!(IMAGE_VIEWER_TSX.contains(modus_ui_kit::IMAGE_THUMB_CLASS));
}

#[test]
fn image_viewer_drawing_mode_shows_canvas_and_edit_actions() {
    let html = viewer(true, true, false);
    assert!(html.contains(
        r#"<canvas class="absolute inset-0 cursor-crosshair touch-none rounded-lg" height="444" width="444"></canvas>"#
    ));
    assert!(html.contains(r#"type="button" disabled=true>"#));
    assert!(html.contains("tabler-icon-rotate-2"));
    assert!(html.contains(">Undo</button>") && html.contains(">Cancel</button>"));
    assert!(!html.contains("Copy</button>"));
    let with_strokes = viewer(true, true, true);
    assert!(!with_strokes.contains("disabled=true"));
}

//! Pure models behind the remaining `components/ui` primitives:
//! `CollapsibleMotion.tsx` transitions, `ImageViewer.tsx` stage/draw/export
//! geometry, `MorphingDialog.tsx` ids and open-state resolution, and
//! `nativeSurface.tsx` reference-counted native-view suppression.
//!
//! Motion playback, portals, focus/scroll locking, outside-click and Escape
//! handling, image loading/encoding, pointer capture, canvas drawing, the
//! mermaid `MutationObserver`, and native browser-view hiding stay host-bound.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{motion_layout_snap, motion_offset, motion_reduced_fade};

/// Streamdown's body-level mermaid fullscreen portal (`STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR`).
pub const STREAMDOWN_MERMAID_FULLSCREEN_SELECTOR: &str =
    ":scope > div.fixed.inset-0:has([data-streamdown=\"mermaid\"])";

/// `MOTION_SPRING.morph`, the default `MorphingDialog` shared-layout transition.
pub fn morphing_dialog_spring() -> Value {
    json!({ "type": "spring", "stiffness": 280, "damping": 28, "mass": 0.8 })
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// JavaScript `Math.round`: halves round toward +Infinity.
fn js_round(value: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CollapsibleMotionPreset {
    #[default]
    Default,
    Compact,
    Timeline,
}

impl CollapsibleMotionPreset {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "default" => Some(Self::Default),
            "compact" => Some(Self::Compact),
            "timeline" => Some(Self::Timeline),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Compact => "compact",
            Self::Timeline => "timeline",
        }
    }

    /// Emphasized duration (280ms) plus the per-preset extra, in seconds.
    pub fn duration(self) -> f64 {
        let extra = match self {
            Self::Compact => 0.02,
            Self::Default => 0.06,
            Self::Timeline => 0.08,
        };
        0.28 + extra
    }
}

/// `collapsibleMotionTransitions`: outer height, inner content, and content offset.
pub fn collapsible_motion_transitions(preset: CollapsibleMotionPreset, reduced: bool) -> Value {
    let duration = preset.duration();
    let (outer, inner) = if reduced {
        let mut outer = motion_reduced_fade();
        if let Some(map) = outer.as_object_mut() {
            map.insert("height".to_string(), motion_layout_snap());
        }
        (outer, motion_reduced_fade())
    } else {
        (
            json!({ "duration": duration, "ease": [0.25, 0.1, 0.25, 1] }),
            json!({ "duration": duration * 0.9, "ease": [0.22, 1, 0.36, 1] }),
        )
    };
    let offset = motion_offset(-6.0, reduced, None);
    json!({ "outer": outer, "inner": inner, "offsetY": offset as i64 })
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct ImageSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct ImageRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct DrawPoint {
    pub x: f64,
    pub y: f64,
}

/// Lightbox stage geometry (`imageViewerStage`).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageViewerStage {
    pub width: f64,
    pub height: f64,
    pub padding: f64,
    pub image_width: f64,
    pub image_height: f64,
    pub canvas_width: f64,
    pub canvas_height: f64,
}

/// Center a padded stage in the viewport, then fit the image inside it.
pub fn image_viewer_stage(viewport: ImageSize, natural: ImageSize) -> ImageViewerStage {
    let padding = js_min(28.0, js_max(16.0, viewport.width * 0.015));
    let max_w = js_max(1.0, js_min(viewport.width * 0.72, 1180.0) - padding * 2.0);
    let max_h = js_max(1.0, viewport.height * 0.62 - padding * 2.0);
    let scale = js_min(max_w / natural.width, max_h / natural.height);
    let image_width = js_max(1.0, natural.width * scale);
    let image_height = js_max(1.0, natural.height * scale);
    ImageViewerStage {
        width: image_width + padding * 2.0,
        height: image_height + padding * 2.0,
        padding,
        image_width,
        image_height,
        canvas_width: js_max(1.0, js_round(image_width)),
        canvas_height: js_max(1.0, js_round(image_height)),
    }
}

/// Pointer position as a clamped 0..1 fraction of the canvas rect.
pub fn image_viewer_draw_point(client_x: f64, client_y: f64, rect: ImageRect) -> DrawPoint {
    DrawPoint {
        x: js_min(1.0, js_max(0.0, (client_x - rect.left) / rect.width)),
        y: js_min(1.0, js_max(0.0, (client_y - rect.top) / rect.height)),
    }
}

/// Edited export size: source size capped at 2400px on the long side.
pub fn image_viewer_export_size(natural: ImageSize) -> ImageSize {
    let scale = js_min(1.0, 2400.0 / js_max(natural.width, natural.height));
    ImageSize {
        width: js_max(1.0, js_round(natural.width * scale)),
        height: js_max(1.0, js_round(natural.height * scale)),
    }
}

/// Size handed to the viewer: larger of intrinsic and rendered, at least 1px.
pub fn image_thumb_natural_size(
    natural_width: f64,
    natural_height: f64,
    client_width: f64,
    client_height: f64,
) -> ImageSize {
    ImageSize {
        width: js_max(js_max(1.0, natural_width), client_width),
        height: js_max(js_max(1.0, natural_height), client_height),
    }
}

/// Viewer alt text; a missing alt reads as `"image"`.
pub fn image_viewer_alt(alt: Option<&str>) -> String {
    alt.unwrap_or("image").to_string()
}

/// Save-dialog default name: the trimmed alt, or `None` when blank.
pub fn image_viewer_save_name(alt: &str) -> Option<String> {
    let name = alt.trim_matches(crate::dictation::is_js_whitespace);
    (!name.is_empty()).then(|| name.to_string())
}

/// DOM ids shared by the trigger, dialog content, and title (`morphingDialogIds`).
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MorphingDialogIds {
    pub content: String,
    pub title: String,
    pub layout: String,
}

pub fn morphing_dialog_ids(unique_id: &str) -> MorphingDialogIds {
    MorphingDialogIds {
        content: format!("morphing-dialog-content-{unique_id}"),
        title: format!("morphing-dialog-title-{unique_id}"),
        layout: format!("dialog-{unique_id}"),
    }
}

/// A defined `open` prop is controlled; otherwise the internal state applies.
pub fn resolve_morphing_dialog_open(open: Option<bool>, uncontrolled_open: bool) -> bool {
    open.unwrap_or(uncontrolled_open)
}

/// Effect of an open change: always notify; write internal state only when uncontrolled.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MorphingDialogOpenChange {
    pub notify: bool,
    pub uncontrolled_open: Option<bool>,
}

pub fn morphing_dialog_open_change(open: Option<bool>, next: bool) -> MorphingDialogOpenChange {
    MorphingDialogOpenChange {
        notify: next,
        uncontrolled_open: open.is_none().then_some(next),
    }
}

/// Handle returned by [`NativeSurfaceSuppression::acquire`].
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct NativeSurfaceLease(u64);

/// Reference-counted native-view suppression (`NativeSurfaceProvider`).
///
/// Each overlay acquires a lease while on screen; releasing a lease is
/// idempotent and the count never drops below zero, so stacked overlays compose.
#[derive(Clone, Debug, Default)]
pub struct NativeSurfaceSuppression {
    count: u32,
    next_lease: u64,
    active: BTreeSet<NativeSurfaceLease>,
}

impl NativeSurfaceSuppression {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn acquire(&mut self) -> NativeSurfaceLease {
        let lease = NativeSurfaceLease(self.next_lease);
        self.next_lease += 1;
        self.active.insert(lease);
        self.count += 1;
        lease
    }

    /// Returns whether this call released the lease (false when already released).
    pub fn release(&mut self, lease: NativeSurfaceLease) -> bool {
        if !self.active.remove(&lease) {
            return false;
        }
        self.count = self.count.saturating_sub(1);
        true
    }

    pub fn count(&self) -> u32 {
        self.count
    }

    /// True while any overlay holds suppression; native views must hide.
    pub fn suppressed(&self) -> bool {
        self.count > 0
    }
}

/// Mermaid-portal watcher step (`nativeSurfaceSyncAction`).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NativeSurfaceSyncAction {
    Acquire,
    Release,
}

pub fn native_surface_sync_action(open: bool, holding: bool) -> Option<NativeSurfaceSyncAction> {
    match (open, holding) {
        (true, false) => Some(NativeSurfaceSyncAction::Acquire),
        (false, true) => Some(NativeSurfaceSyncAction::Release),
        _ => None,
    }
}

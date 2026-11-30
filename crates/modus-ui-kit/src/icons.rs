use dioxus::prelude::*;

/// Tabler outline glyphs used by the settled primitive frames.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TablerGlyph {
    ChevronRight,
    Copy,
    Download,
    Pencil,
    Rotate2,
    X,
}

impl TablerGlyph {
    pub fn class_name(self) -> &'static str {
        match self {
            Self::ChevronRight => "chevron-right",
            Self::Copy => "copy",
            Self::Download => "download",
            Self::Pencil => "pencil",
            Self::Rotate2 => "rotate-2",
            Self::X => "x",
        }
    }

    fn paths(self) -> &'static [&'static str] {
        match self {
            Self::ChevronRight => &["M9 6l6 6l-6 6"],
            Self::Copy => &[
                "M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666",
                "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1",
            ],
            Self::Download => &[
                "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2",
                "M7 11l5 5l5 -5",
                "M12 4l0 12",
            ],
            Self::Pencil => &[
                "M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4",
                "M13.5 6.5l4 4",
            ],
            Self::Rotate2 => &[
                "M15 4.55a8 8 0 0 0 -6 14.9m0 -4.45v5h-5",
                "M18.37 7.16l0 .01",
                "M13 19.94l0 .01",
                "M16.84 18.37l0 .01",
                "M19.37 15.1l0 .01",
                "M19.94 11l0 .01",
            ],
            Self::X => &["M18 6l-12 12", "M6 6l12 12"],
        }
    }
}

/// Static markup of `@tabler/icons-react` outline icons.
#[component]
pub fn TablerIcon(name: TablerGlyph, size: u32, stroke: String) -> Element {
    let class_name = format!("tabler-icon tabler-icon-{}", name.class_name());
    rsx! {
        svg {
            xmlns: "http://www.w3.org/2000/svg",
            width: "{size}",
            height: "{size}",
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: stroke,
            stroke_linecap: "round",
            stroke_linejoin: "round",
            class: class_name,
            for d in name.paths() {
                path { d: *d }
            }
        }
    }
}

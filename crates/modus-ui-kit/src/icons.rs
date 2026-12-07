use dioxus::prelude::*;

/// Tabler outline glyphs used by the settled primitive frames.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TablerGlyph {
    AlertCircle,
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronRight,
    Cloud,
    Copy,
    Dots,
    Download,
    FileDiff,
    FileText,
    FileUnknown,
    FolderOpen,
    GitBranch,
    GitCommit,
    HandStop,
    LayoutBoard,
    List,
    ListTree,
    Loader2,
    Minus,
    Pencil,
    Plus,
    Refresh,
    Rotate2,
    RotateClockwise,
    X,
}

impl TablerGlyph {
    pub fn class_name(self) -> &'static str {
        match self {
            Self::AlertCircle => "alert-circle",
            Self::AlertTriangle => "alert-triangle",
            Self::Check => "check",
            Self::ChevronDown => "chevron-down",
            Self::ChevronRight => "chevron-right",
            Self::Cloud => "cloud",
            Self::Copy => "copy",
            Self::Dots => "dots",
            Self::Download => "download",
            Self::FileDiff => "file-diff",
            Self::FileText => "file-text",
            Self::FileUnknown => "file-unknown",
            Self::FolderOpen => "folder-open",
            Self::GitBranch => "git-branch",
            Self::GitCommit => "git-commit",
            Self::HandStop => "hand-stop",
            Self::LayoutBoard => "layout-board",
            Self::List => "list",
            Self::ListTree => "list-tree",
            Self::Loader2 => "loader-2",
            Self::Minus => "minus",
            Self::Pencil => "pencil",
            Self::Plus => "plus",
            Self::Refresh => "refresh",
            Self::Rotate2 => "rotate-2",
            Self::RotateClockwise => "rotate-clockwise",
            Self::X => "x",
        }
    }

    fn paths(self) -> &'static [&'static str] {
        match self {
            Self::AlertCircle => &[
                "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0",
                "M12 8v4",
                "M12 16h.01",
            ],
            Self::AlertTriangle => &[
                "M12 9v4",
                "M12 17h.01",
                "M10.29 3.86l-8.2 14.14a2 2 0 0 0 1.71 3h16.4a2 2 0 0 0 1.71 -3l-8.2 -14.14a2 2 0 0 0 -3.42 0",
            ],
            Self::Check => &["M5 12l5 5l10 -10"],
            Self::ChevronDown => &["M6 9l6 6l6 -6"],
            Self::ChevronRight => &["M9 6l6 6l-6 6"],
            Self::Cloud => &[
                "M6.657 18c-2.572 0 -4.657 -2.007 -4.657 -4.483c0 -2.475 2.085 -4.482 4.657 -4.482c.393 -1.762 1.794 -3.2 3.675 -3.773c1.88 -.572 3.956 -.193 5.444 1c1.488 1.19 2.162 3.007 1.77 4.769h.99c1.913 0 3.464 1.56 3.464 3.486c0 1.927 -1.551 3.487 -3.465 3.487h-11.878",
            ],
            Self::Copy => &[
                "M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666",
                "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1",
            ],
            Self::Dots => &[
                "M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
                "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
                "M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0",
            ],
            Self::Download => &[
                "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2",
                "M7 11l5 5l5 -5",
                "M12 4l0 12",
            ],
            Self::FileDiff => &[
                "M14 3v4a1 1 0 0 0 1 1h4",
                "M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2",
                "M12 10l0 4",
                "M10 12l4 0",
                "M10 17l4 0",
            ],
            Self::FileText => &[
                "M14 3v4a1 1 0 0 0 1 1h4",
                "M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v9a2 2 0 0 1 -2 2z",
                "M9 9h1",
                "M9 13h6",
                "M9 17h6",
            ],
            Self::FileUnknown => &[
                "M14 3v4a1 1 0 0 0 1 1h4",
                "M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2",
                "M12 17v.01",
                "M12 14a1.5 1.5 0 0 0 1.5 -1.5a1.5 1.5 0 0 0 -3 0",
            ],
            Self::FolderOpen => &[
                "M5 19l2.757 -7.351a1 1 0 0 1 .936 -.649h12.307a1 1 0 0 1 .986 1.164l-.996 5.211a2 2 0 0 1 -1.964 1.625h-14.026a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2h4l3 3h7a2 2 0 0 1 2 2v2",
            ],
            Self::GitBranch => &[
                "M5 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
                "M5 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
                "M15 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
                "M7 8l0 8",
                "M9 18h6a2 2 0 0 0 2 -2v-5",
                "M14 14l3 -3l3 3",
            ],
            Self::HandStop => &[
                "M8 13v-7.5a1.5 1.5 0 0 1 3 0v6.5",
                "M11 5.5v-2a1.5 1.5 0 1 1 3 0v8.5",
                "M14 5.5a1.5 1.5 0 0 1 3 0v6.5",
                "M17 7.5a1.5 1.5 0 0 1 3 0v8.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47",
            ],
            Self::LayoutBoard => &[
                "M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12",
                "M4 9h8",
                "M12 15h8",
                "M12 4v16",
            ],
            Self::List => &[
                "M9 6l11 0",
                "M9 12l11 0",
                "M9 18l11 0",
                "M5 6l0 .01",
                "M5 12l0 .01",
                "M5 18l0 .01",
            ],
            Self::ListTree => &[
                "M7 4v16",
                "M4 4h6v4h-6z",
                "M11 8h9",
                "M4 12h6v4h-6z",
                "M11 16h9",
            ],
            Self::Loader2 => &["M12 3a9 9 0 1 0 9 9"],
            Self::Minus => &["M5 12l14 0"],
            Self::Pencil => &[
                "M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4",
                "M13.5 6.5l4 4",
            ],
            Self::Plus => &["M12 5l0 14", "M5 12l14 0"],
            Self::GitCommit => &[
                "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
                "M9 12h-6",
                "M15 12h6",
            ],
            Self::Refresh => &[
                "M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4",
                "M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4",
            ],
            Self::Rotate2 => &[
                "M15 4.55a8 8 0 0 0 -6 14.9m0 -4.45v5h-5",
                "M18.37 7.16l0 .01",
                "M13 19.94l0 .01",
                "M16.84 18.37l0 .01",
                "M19.37 15.1l0 .01",
                "M19.94 11l0 .01",
            ],
            Self::RotateClockwise => &["M4.05 11a8 8 0 1 1 .5 4m-.5 5v-5h5"],
            Self::X => &["M18 6l-12 12", "M6 6l12 12"],
        }
    }
}

/// Static markup of `@tabler/icons-react` outline icons.
#[component]
pub fn TablerIcon(name: TablerGlyph, size: u32, stroke: String, class: Option<String>) -> Element {
    let class_name = crate::joined_class([
        format!("tabler-icon tabler-icon-{}", name.class_name()),
        class.unwrap_or_default(),
    ]);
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

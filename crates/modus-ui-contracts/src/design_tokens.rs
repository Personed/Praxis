/// Model-chip class constants from `features/composer/modelChipStyle.ts`.
pub fn model_chip_class(token: &str) -> Option<&'static str> {
    match token {
        "base" => Some(
            "inline-flex h-7 min-w-0 flex-none items-center gap-1 rounded-lg border bg-chip-faint px-2 text-xs font-medium select-none",
        ),
        "tone" => Some("border-hairline-soft text-fg-muted"),
        "interactive" => Some(
            "model-chip app-no-drag cursor-pointer touch-manipulation outline-none transition-colors hover:bg-hover hover:text-fg data-popup-open:bg-hover data-popup-open:text-fg data-disabled:pointer-events-none data-disabled:opacity-45",
        ),
        "warning" => Some("model-chip-warning border-transparent text-danger"),
        _ => None,
    }
}

/// Canonical Paper/Graphite/Coral app palette.
pub fn color_palette_hex(family: &str, step: u16) -> Option<&'static str> {
    match (family, step) {
        ("paper", 50) => Some("#f3f1ec"),
        ("paper", 100) => Some("#edebe6"),
        ("paper", 200) => Some("#d9d7d2"),
        ("paper", 300) => Some("#bfbdb9"),
        ("paper", 400) => Some("#a3a19d"),
        ("paper", 500) => Some("#888681"),
        ("paper", 600) => Some("#6d6c67"),
        ("paper", 700) => Some("#54524e"),
        ("paper", 800) => Some("#3c3a36"),
        ("paper", 900) => Some("#252420"),
        ("graphite", 50) => Some("#f8f7f4"),
        ("graphite", 100) => Some("#ecebe8"),
        ("graphite", 200) => Some("#d9d7d4"),
        ("graphite", 300) => Some("#bfbdbb"),
        ("graphite", 400) => Some("#a3a19f"),
        ("graphite", 500) => Some("#878683"),
        ("graphite", 600) => Some("#6d6c69"),
        ("graphite", 700) => Some("#535250"),
        ("graphite", 800) => Some("#3b3a38"),
        ("graphite", 900) => Some("#1f1e1c"),
        ("coral", 50) => Some("#fff4f1"),
        ("coral", 100) => Some("#ffe4de"),
        ("coral", 200) => Some("#fec9bd"),
        ("coral", 300) => Some("#ffa28c"),
        ("coral", 400) => Some("#ec7e65"),
        ("coral", 500) => Some("#e2664b"),
        ("coral", 600) => Some("#b1432c"),
        ("coral", 700) => Some("#802e1a"),
        ("coral", 800) => Some("#6a1a08"),
        ("coral", 900) => Some("#470a01"),
        _ => None,
    }
}

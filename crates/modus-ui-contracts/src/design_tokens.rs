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
        ("paper", 50) => Some("#F3F1EC"),
        ("paper", 100) => Some("#EDEBE6"),
        ("paper", 200) => Some("#D9D7D2"),
        ("paper", 300) => Some("#BFBDB9"),
        ("paper", 400) => Some("#A3A19D"),
        ("paper", 500) => Some("#888681"),
        ("paper", 600) => Some("#6D6C67"),
        ("paper", 700) => Some("#54524E"),
        ("paper", 800) => Some("#3C3A36"),
        ("paper", 900) => Some("#252420"),
        ("graphite", 50) => Some("#F8F7F4"),
        ("graphite", 100) => Some("#ECEBE8"),
        ("graphite", 200) => Some("#D9D7D4"),
        ("graphite", 300) => Some("#BFBDBB"),
        ("graphite", 400) => Some("#A3A19F"),
        ("graphite", 500) => Some("#878683"),
        ("graphite", 600) => Some("#6D6C69"),
        ("graphite", 700) => Some("#535250"),
        ("graphite", 800) => Some("#3B3A38"),
        ("graphite", 900) => Some("#1F1E1C"),
        ("coral", 50) => Some("#FFF4F1"),
        ("coral", 100) => Some("#FFE4DE"),
        ("coral", 200) => Some("#FEC9BD"),
        ("coral", 300) => Some("#FFA28C"),
        ("coral", 400) => Some("#EC7E65"),
        ("coral", 500) => Some("#E2664B"),
        ("coral", 600) => Some("#B1432C"),
        ("coral", 700) => Some("#802E1A"),
        ("coral", 800) => Some("#6A1A08"),
        ("coral", 900) => Some("#470A01"),
        _ => None,
    }
}

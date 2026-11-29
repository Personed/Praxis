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

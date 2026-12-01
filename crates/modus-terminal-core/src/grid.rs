//! Headless VT screen for the agent-facing terminal text projection.
//!
//! This is the Rust counterpart of `terminal-grid.ts`. Unlike xterm's async
//! parser, `vt100` applies each input chunk synchronously; `flush` is therefore
//! a no-op compatibility hook for callers moving to this type. Committed
//! scrollback remains append-only and byte-counted exactly like the TypeScript
//! projection.

use crate::text::{utf16_len, utf16_suffix};
use std::num::NonZeroU16;
use vt100::Parser;

/// Scrollback depth kept by the emulator, matching `@xterm/headless`.
const SCROLLBACK_LINES: usize = 5_000;
/// JavaScript `TerminalGrid` names this a byte cap, but its implementation
/// uses `string.length`/`slice` and therefore counts UTF-16 code units.
const MAX_SCROLLBACK_UTF16_UNITS: usize = 64 * 1024;

fn dimension(value: usize) -> NonZeroU16 {
    NonZeroU16::new(value.clamp(1, usize::from(u16::MAX)) as u16)
        .expect("clamped dimension is non-zero")
}

/// Headless terminal screen backing the agent's incremental rendered-text reads.
pub struct TerminalGrid {
    parser: Parser,
    rows: usize,
    cols: usize,
    /// Committed (scrolled-off) text, capped to a tail. Immutable prefix.
    scrollback: String,
    /// Monotonic count of committed UTF-8 bytes ever produced.
    produced: u64,
    /// Current emulator scrollback row already folded into `scrollback`.
    /// Like xterm's `committedBaseY`, this can move backwards on alternate screens.
    committed_base_y: usize,
}

impl TerminalGrid {
    pub fn new(cols: usize, rows: usize) -> Self {
        let rows = rows.max(1);
        let cols = cols.max(1);
        Self {
            parser: Parser::new(dimension(rows), dimension(cols), SCROLLBACK_LINES),
            rows,
            cols,
            scrollback: String::new(),
            produced: 0,
            committed_base_y: 0,
        }
    }

    /// Fold lines that have scrolled out of the viewport into `scrollback`.
    /// Rows pulled back by a resize stay committed, matching the append-only
    /// cursor space exposed by the TypeScript projection.
    fn commit_new_rows(&mut self) {
        let len = self.parser.screen().scrollback_len();
        let width = self.cols.min(usize::from(u16::MAX)) as u16;
        for index in self.committed_base_y..len {
            let row = {
                let view = self.parser.screen_mut();
                let original_offset = view.scrollback();
                view.set_scrollback(len - index);
                let row = view.rows(0, width).next().unwrap_or_default();
                view.set_scrollback(original_offset);
                row
            };
            let line = format!("{row}\n");
            self.produced += line.len() as u64;
            self.scrollback.push_str(&line);
        }
        // xterm assigns `committedBaseY = buffer.baseY` even when the active
        // alternate buffer makes that value move backwards. This append-only
        // quirk is observable when returning to the normal screen and is kept
        // intentionally for wire/render parity.
        self.committed_base_y = len;
        if utf16_len(&self.scrollback) > MAX_SCROLLBACK_UTF16_UNITS {
            self.scrollback = utf16_suffix(&self.scrollback, MAX_SCROLLBACK_UTF16_UNITS);
        }
    }

    /// Feed raw PTY output (ANSI included), committing rows that leave the viewport.
    pub fn write(&mut self, data: &str) {
        self.parser.process(data.as_bytes());
        self.commit_new_rows();
    }

    /// xterm parses asynchronously; this parser does not, so flushing is complete.
    pub fn flush(&mut self) {}

    pub fn resize(&mut self, cols: usize, rows: usize) {
        self.cols = cols.max(1);
        self.rows = rows.max(1);
        self.parser
            .set_size(dimension(self.rows), dimension(self.cols));
        // xterm does not commit rows immediately on resize. Rows pushed out
        // here are folded into scrollback by the next write, while rows pulled
        // back remain visible without being uncommitted.
    }

    /// The live viewport text, trailing blank lines trimmed.
    pub fn screen(&self) -> String {
        let width = self.cols.min(usize::from(u16::MAX)) as u16;
        let mut lines: Vec<String> = self
            .parser
            .screen()
            .rows(0, width)
            .take(self.rows)
            .collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines.join("\n")
    }

    /// Full rendered text: committed scrollback followed by the live viewport.
    pub fn render(&self) -> String {
        let screen = self.screen();
        if screen.is_empty() {
            return self.scrollback.clone();
        }
        if self.scrollback.is_empty() {
            screen
        } else {
            format!("{}{screen}", self.scrollback)
        }
    }

    pub fn scrollback(&self) -> &str {
        &self.scrollback
    }

    pub fn produced(&self) -> u64 {
        self.produced
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collapses_carriage_return_progress_redraws() {
        let mut grid = TerminalGrid::new(80, 24);
        grid.write("downloading 10%\rdownloading 55%\rdownloading 100%\r\ndone\r\n");
        let text = grid.render();
        assert!(text.contains("downloading 100%"));
        assert!(!text.contains("downloading 10%"));
        assert!(!text.contains("downloading 55%"));
        assert!(text.contains("done"));
    }

    #[test]
    fn rewrites_cursor_up_region_in_place() {
        let mut grid = TerminalGrid::new(80, 24);
        grid.write("a\r\nb\r\nc\r\n");
        grid.write("\x1b[3A");
        grid.write("X\r\nY\r\nZ\r\n");
        let rendered = grid.render();
        let lines: Vec<_> = rendered
            .split('\n')
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        assert_eq!(lines, ["X", "Y", "Z"]);
    }

    #[test]
    fn commits_scrolled_lines_as_monotonic_utf8_bytes() {
        let mut grid = TerminalGrid::new(80, 3);
        for index in 0..20 {
            grid.write(&format!("line {index}\r\n"));
        }
        assert!(grid.produced() > 0);
        assert!(grid.render().contains("line 19"));
        assert_eq!(grid.scrollback().lines().count(), 18);
    }

    #[test]
    fn preserves_explicit_trailing_spaces_but_not_empty_padding() {
        let mut grid = TerminalGrid::new(10, 3);
        grid.write("e f g   \r\nx\r\ny\r\nz\r\n");
        assert!(grid.scrollback().starts_with("e f g   \n"));
    }
}

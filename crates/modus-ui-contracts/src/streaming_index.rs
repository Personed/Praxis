//! Pure streaming reveal indexing contracts.

use crate::utf16_len;

pub fn next_streaming_index(text: &str, index: usize, elapsed: f64) -> usize {
    const REVEAL_WINDOW_MS: f64 = 280.0;
    let text_len = utf16_len(text);
    let backlog = text_len.saturating_sub(index);
    if backlog == 0 {
        return text_len;
    }
    let share = (elapsed.max(0.0) / REVEAL_WINDOW_MS).min(1.0);
    let target = index + ((backlog as f64) * share).ceil().max(1.0) as usize;
    if target >= text_len {
        return text_len;
    }
    let target_character = target - 1;
    let mut utf16_position = 0usize;
    for (_byte_index, segment) in
        unicode_segmentation::UnicodeSegmentation::grapheme_indices(text, true)
    {
        let segment_len = utf16_len(segment);
        let segment_start = utf16_position;
        let segment_end = segment_start + segment_len;
        if segment_start <= target_character && target_character < segment_end {
            return segment_end;
        }
        utf16_position = segment_end;
    }
    target
}

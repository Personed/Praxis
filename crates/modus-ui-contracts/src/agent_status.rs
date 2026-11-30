/// Seconds-and-attempt suffix shown by the non-fatal retry status line.
pub fn retry_status_info(next_at: f64, now: f64, attempt: u32, max_attempts: u32) -> String {
    let seconds = ((next_at - now) / 1000.0).round().max(0.0) as u64;
    let mut parts = Vec::new();
    if seconds > 0 {
        parts.push(format!("in {seconds}s"));
    }
    parts.push(format!("attempt {attempt}/{max_attempts}"));
    parts.join(" · ")
}

/// Stable text rendered inside WorkingText for the retry line.
pub fn retry_status_working_label(info: &str) -> String {
    if info.is_empty() {
        "retrying".to_string()
    } else {
        format!("retrying · {info}")
    }
}

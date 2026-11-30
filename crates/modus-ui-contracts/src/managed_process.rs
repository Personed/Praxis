/// Compact elapsed label for managed terminal/process rows (`45s`, `2m 27s`, `1h 5m`).
pub fn managed_process_elapsed(ms: f64) -> String {
    let input = if ms.is_finite() { ms } else { 0.0 };
    let total_seconds = (input / 1000.0).floor().max(0.0) as u64;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    if hours > 0 {
        format!("{hours}h {minutes}m")
    } else if minutes > 0 {
        format!("{minutes}m {seconds}s")
    } else {
        format!("{seconds}s")
    }
}

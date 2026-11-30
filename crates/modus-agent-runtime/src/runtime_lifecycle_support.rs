//! Pure lifecycle ownership helpers.

use std::collections::HashMap;

/// Removes a tracker only when the caller still owns the current entry.
/// Owner tokens model JavaScript object identity in the host runtime.
pub fn remove_run_output_tracker_if_owned(
    trackers: &mut HashMap<String, String>,
    session_id: &str,
    owner: &str,
) -> bool {
    if trackers
        .get(session_id)
        .is_none_or(|current| current != owner)
    {
        return false;
    }
    trackers.remove(session_id).is_some()
}

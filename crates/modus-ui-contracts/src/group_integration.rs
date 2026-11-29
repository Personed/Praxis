use serde_json::Value;

fn object(value: &Value) -> Option<&serde_json::Map<String, Value>> {
    value.as_object()
}

fn nonempty_string(row: &serde_json::Map<String, Value>, key: &str) -> bool {
    row.get(key)
        .and_then(Value::as_str)
        .is_some_and(|text| !text.is_empty())
}

fn integration_sha(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        (40..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn safe_relative_integration_path(value: &Value) -> bool {
    let Some(path) = value.as_str() else {
        return false;
    };
    let bytes = path.as_bytes();
    let windows_absolute = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\');
    !path.is_empty()
        && !path.contains('\0')
        && !path.starts_with('/')
        && !windows_absolute
        && !path
            .split(|ch| ch == '/' || ch == '\\')
            .any(|part| part == "..")
}

fn safe_integer_at_least(value: &Value, minimum: f64) -> bool {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    let Some(number) = value.as_number() else {
        return false;
    };
    if let Some(integer) = number.as_i64() {
        return (integer as f64) >= minimum && integer.unsigned_abs() <= MAX_SAFE as u64;
    }
    if let Some(integer) = number.as_u64() {
        return integer <= MAX_SAFE as u64 && minimum <= MAX_SAFE;
    }
    number.as_f64().is_some_and(|number| {
        number.is_finite() && number.fract() == 0.0 && number >= minimum && number <= MAX_SAFE
    })
}

fn iso_date(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|text| chrono::DateTime::parse_from_rfc3339(text).is_ok())
}

fn string_at_most(value: Option<&Value>, maximum: usize) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|text| text.len() <= maximum)
}

fn valid_commit(value: &Value) -> bool {
    object(value).is_some_and(|item| {
        item.get("sha").is_some_and(integration_sha) && string_at_most(item.get("subject"), 1000)
    })
}

fn valid_file_change(value: &Value) -> bool {
    object(value).is_some_and(|item| {
        item.get("path").is_some_and(safe_relative_integration_path)
            && item
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|status| {
                    matches!(
                        status,
                        "added"
                            | "modified"
                            | "deleted"
                            | "renamed"
                            | "copied"
                            | "type_changed"
                            | "unmerged"
                    )
                })
    })
}

/// Validate persisted and renderer-facing previews before accepting their JSON shape.
pub fn is_group_integration_preview(value: &Value) -> bool {
    object(value).is_some_and(|row| {
        nonempty_string(row, "id")
            && nonempty_string(row, "groupId")
            && nonempty_string(row, "taskId")
            && row
                .get("taskVersion")
                .is_some_and(|value| safe_integer_at_least(value, 1.0))
            && nonempty_string(row, "sourceBranch")
            && row.get("sourceSha").is_some_and(integration_sha)
            && row.get("sourceFingerprint").is_some_and(integration_sha)
            && nonempty_string(row, "targetBranch")
            && row.get("targetSha").is_some_and(integration_sha)
            && row.get("targetFingerprint").is_some_and(integration_sha)
            && row
                .get("commits")
                .and_then(Value::as_array)
                .is_some_and(|commits| commits.len() <= 100 && commits.iter().all(valid_commit))
            && row
                .get("omittedCommitCount")
                .is_some_and(|value| safe_integer_at_least(value, 0.0))
            && row
                .get("changedFiles")
                .and_then(Value::as_array)
                .is_some_and(|files| files.len() <= 200 && files.iter().all(valid_file_change))
            && row
                .get("omittedChangedFileCount")
                .is_some_and(|value| safe_integer_at_least(value, 0.0))
            && string_at_most(row.get("diffSummary"), 32_768)
            && row.get("createdAt").is_some_and(iso_date)
            && row
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|status| matches!(status, "ready" | "no_changes"))
    })
}

/// Validate durable integration records on every database read and write.
pub fn is_group_integration_record(value: &Value) -> bool {
    object(value).is_some_and(|row| {
        nonempty_string(row, "id")
            && nonempty_string(row, "groupId")
            && nonempty_string(row, "taskId")
            && nonempty_string(row, "previewId")
            && row
                .get("taskVersion")
                .is_some_and(|value| safe_integer_at_least(value, 1.0))
            && nonempty_string(row, "sourceBranch")
            && row.get("sourceSha").is_some_and(integration_sha)
            && nonempty_string(row, "targetBranch")
            && row.get("targetSha").is_some_and(integration_sha)
            && row
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|status| {
                    matches!(
                        status,
                        "ready" | "applying" | "applied" | "conflict" | "aborted" | "no_changes"
                    )
                })
            && row
                .get("version")
                .is_some_and(|value| safe_integer_at_least(value, 1.0))
            && row.get("createdAt").is_some_and(iso_date)
            && row.get("updatedAt").is_some_and(iso_date)
            && match row.get("mergeHeadSha") {
                None => true,
                Some(value) => integration_sha(value),
            }
            && match row.get("conflictFiles") {
                None => true,
                Some(value) => value.as_array().is_some_and(|files| {
                    files.len() <= 10_000 && files.iter().all(safe_relative_integration_path)
                }),
            }
    })
}

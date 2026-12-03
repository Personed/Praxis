use modus_icu_collator::{IcuUtf16Collator, assert_required_icu_version, icu_version};
use modus_mcp_core::{
    config::NodePathPlatform,
    trust::{
        CanonicalHost, Utf16Collator, canonical_config_json, get_mcp_config_fingerprint, trust_key,
    },
};
use serde_json::{Map, Value};
use std::{cmp::Ordering, collections::HashMap, env, fs, process::ExitCode};

fn decode_utf16_hex(hex: &str) -> Result<Vec<u16>, String> {
    if hex.len() % 4 != 0 {
        return Err(format!(
            "UTF-16 hex length is not a multiple of 4: {}",
            hex.len()
        ));
    }
    (0..hex.len())
        .step_by(4)
        .map(|index| {
            u16::from_str_radix(&hex[index..index + 4], 16).map_err(|error| error.to_string())
        })
        .collect()
}

fn ordering_sign(ordering: Ordering) -> i32 {
    match ordering {
        Ordering::Less => -1,
        Ordering::Equal => 0,
        Ordering::Greater => 1,
    }
}

fn collator<'a>(
    cache: &'a mut HashMap<String, IcuUtf16Collator>,
    locale: &str,
) -> Result<&'a IcuUtf16Collator, String> {
    if !cache.contains_key(locale) {
        cache.insert(locale.to_string(), IcuUtf16Collator::new(locale)?);
    }
    Ok(cache.get(locale).unwrap())
}

fn compare_corpus(path: &str) -> Result<(), String> {
    let input = fs::read_to_string(path).map_err(|error| format!("read corpus: {error}"))?;
    let mut cache = HashMap::new();
    let mut total = 0_u64;
    let mut mismatches = 0_u64;
    let mut examples = Vec::new();
    for (line_index, line) in input.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let row: Value = serde_json::from_str(line)
            .map_err(|error| format!("corpus line {} JSON: {error}", line_index + 1))?;
        let locale = row
            .get("locale")
            .and_then(Value::as_str)
            .ok_or("missing locale")?;
        let left = decode_utf16_hex(
            row.get("left")
                .and_then(Value::as_str)
                .ok_or("missing left")?,
        )?;
        let right = decode_utf16_hex(
            row.get("right")
                .and_then(Value::as_str)
                .ok_or("missing right")?,
        )?;
        let expected = row
            .get("expected")
            .and_then(Value::as_i64)
            .ok_or("missing expected")? as i32;
        let actual =
            ordering_sign(collator(&mut cache, locale)?.compare_utf16_units(&left, &right));
        total += 1;
        if actual != expected {
            mismatches += 1;
            if examples.len() < 10 {
                examples.push(format!(
                    "line {} locale {} expected {} actual {}",
                    line_index + 1,
                    locale,
                    expected,
                    actual
                ));
            }
        }
    }
    println!("collation cases={total} mismatches={mismatches}");
    for example in examples {
        eprintln!("mismatch: {example}");
    }
    if mismatches != 0 {
        return Err(format!("{mismatches} collation mismatches"));
    }
    if total < 30_000 {
        return Err(format!("corpus too small for zero-diff gate: {total}"));
    }
    Ok(())
}

fn canonical_shadow(path: &str) -> Result<(), String> {
    let input: Value = serde_json::from_str(
        &fs::read_to_string(path).map_err(|error| format!("read canonical cases: {error}"))?,
    )
    .map_err(|error| format!("canonical JSON: {error}"))?;
    let rows = input
        .get("rows")
        .and_then(Value::as_array)
        .ok_or("missing rows")?;
    let mut cache = HashMap::new();
    let mut mismatches = 0_u64;
    for (index, row) in rows.iter().enumerate() {
        let host_value = row.get("host").ok_or("missing host")?;
        let platform = match host_value.get("platform").and_then(Value::as_str) {
            Some("posix") => NodePathPlatform::Posix,
            Some("win32") => NodePathPlatform::Win32,
            other => return Err(format!("invalid host platform in row {index}: {other:?}")),
        };
        let locale = host_value
            .get("locale")
            .and_then(Value::as_str)
            .unwrap_or("en-US")
            .to_string();
        let empty = Map::new();
        let drive_cwds = host_value
            .get("driveCwds")
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        let config = row.get("config").ok_or("missing config")?;
        let workspace_root = row
            .get("workspaceRoot")
            .and_then(Value::as_str)
            .ok_or("missing workspaceRoot")?;
        let host = CanonicalHost {
            platform,
            cwd: host_value
                .get("cwd")
                .and_then(Value::as_str)
                .ok_or("missing cwd")?,
            drive_cwds,
            collator: collator(&mut cache, &locale)?,
        };
        let actual_json = canonical_config_json(config, workspace_root, &host);
        let actual_fingerprint = get_mcp_config_fingerprint(config, workspace_root, &host);
        let actual_trust_key = trust_key(config, workspace_root, &host);
        let expected_json = row
            .get("canonicalJson")
            .and_then(Value::as_str)
            .ok_or("missing canonicalJson")?;
        let expected_fingerprint = row
            .get("fingerprint")
            .and_then(Value::as_str)
            .ok_or("missing fingerprint")?;
        let expected_trust_key = row
            .get("trustKey")
            .and_then(Value::as_str)
            .ok_or("missing trustKey")?;
        if actual_json != expected_json
            || actual_fingerprint != expected_fingerprint
            || actual_trust_key != expected_trust_key
        {
            mismatches += 1;
            if mismatches <= 5 {
                eprintln!(
                    "canonical mismatch row {index}: json={} fingerprint={} trustKey={}",
                    actual_json == expected_json,
                    actual_fingerprint == expected_fingerprint,
                    actual_trust_key == expected_trust_key
                );
            }
        }
    }
    println!(
        "canonical shadow cases={} mismatches={mismatches}",
        rows.len()
    );
    if mismatches != 0 {
        return Err(format!("{mismatches} canonical shadow mismatches"));
    }
    Ok(())
}

fn main() -> ExitCode {
    assert_required_icu_version();
    let version = icu_version();
    println!(
        "ICU version={}.{}.{}.{} validation-only=true",
        version[0], version[1], version[2], version[3]
    );
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        eprintln!("usage: icu_zero_diff <collation-corpus.jsonl> <canonical-shadow-cases.json>");
        return ExitCode::FAILURE;
    }
    let result = compare_corpus(&args[1]).and_then(|()| canonical_shadow(&args[2]));
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

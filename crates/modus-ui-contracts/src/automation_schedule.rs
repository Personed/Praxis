use std::str::FromStr;

use chrono::{
    DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat,
    TimeZone, Utc,
};
use chrono_tz::Tz;
use serde_json::Value;

pub fn next_automation_occurrence(
    schedule: &Value,
    time_zone: &str,
    after: &str,
) -> Result<Value, String> {
    let tz = validate_time_zone(time_zone)?;
    validate_schedule(schedule)?;
    let after_ms = parse_instant(after, "after")?;

    if schedule["kind"].as_str() == Some("once") {
        let at_ms = parse_instant(schedule["at"].as_str().unwrap_or(""), "schedule.at")?;
        return Ok(instant_value(if at_ms > after_ms {
            Some(at_ms)
        } else {
            None
        }));
    }

    let (hour, minute) = parse_local_time(schedule["localTime"].as_str().unwrap_or(""))?;
    let wanted_days = if schedule["kind"].as_str() == Some("weekly") {
        Some(validate_weekdays(
            schedule.get("daysOfWeek").unwrap_or(&Value::Null),
        )?)
    } else {
        None
    };
    let after_instant = DateTime::<Utc>::from_timestamp_millis(after_ms)
        .ok_or_else(|| "after must be an ISO date-time.".to_string())?;
    let first_date = after_instant.with_timezone(&tz).date_naive();

    for offset in 0..=370 {
        let date = first_date + Duration::days(offset);
        if let Some(days) = &wanted_days {
            if !days.contains(&date.weekday().num_days_from_sunday()) {
                continue;
            }
        }
        let Some(time) = NaiveTime::from_hms_opt(hour, minute, 0) else {
            continue;
        };
        let local = NaiveDateTime::new(date, time);
        if let Some(candidate) = first_instant_for_local_date_time(local, tz) {
            let candidate_ms = candidate.timestamp_millis();
            if candidate_ms > after_ms {
                return Ok(instant_value(Some(candidate_ms)));
            }
        }
    }
    Ok(Value::Null)
}

pub fn local_datetime_to_instant(value: &str, time_zone: &str) -> Result<Value, String> {
    let tz = validate_time_zone(time_zone)?;
    let invalid_format = || "Date and time must use the local YYYY-MM-DD HH:mm format.".to_string();
    if value.len() != 16
        || value.as_bytes().get(4) != Some(&b'-')
        || value.as_bytes().get(7) != Some(&b'-')
        || value.as_bytes().get(10) != Some(&b'T')
        || value.as_bytes().get(13) != Some(&b':')
    {
        return Err(invalid_format());
    }
    let year = parse_fixed_digits(value, 0, 4).ok_or_else(invalid_format)?;
    let month = parse_fixed_digits(value, 5, 2).ok_or_else(invalid_format)?;
    let day = parse_fixed_digits(value, 8, 2).ok_or_else(invalid_format)?;
    let hour = parse_fixed_digits(value, 11, 2).ok_or_else(invalid_format)?;
    let minute = parse_fixed_digits(value, 14, 2).ok_or_else(invalid_format)?;
    let valid_date = NaiveDate::from_ymd_opt(year as i32, month, day).is_some();
    let valid_time = NaiveTime::from_hms_opt(hour, minute, 0).is_some();
    if !valid_date || !valid_time {
        return Err("Choose a valid local date and time.".to_string());
    }
    let date = NaiveDate::from_ymd_opt(year as i32, month, day).unwrap();
    let time = NaiveTime::from_hms_opt(hour, minute, 0).unwrap();
    Ok(instant_value(
        first_instant_for_local_date_time(NaiveDateTime::new(date, time), tz)
            .map(|instant| instant.timestamp_millis()),
    ))
}

pub fn find_missed_automation_occurrences(
    schedule: &Value,
    time_zone: &str,
    after: &str,
    through: &str,
) -> Result<Value, String> {
    let through_ms = parse_instant(through, "through")?;
    let after_ms = parse_instant(after, "after")?;
    if through_ms < after_ms {
        return Err("through must be at or after after.".to_string());
    }

    let mut occurrence =
        next_automation_occurrence(schedule, time_zone, &format_instant(after_ms)?)?;
    let mut first = Value::Null;
    let mut last = Value::Null;
    let mut count = 0_i64;

    while let Some(text) = occurrence.as_str() {
        let occurrence_ms = parse_instant(text, "occurrence")?;
        if occurrence_ms > through_ms {
            break;
        }
        if first.is_null() {
            first = occurrence.clone();
        }
        last = occurrence.clone();
        count += 1;
        occurrence = next_automation_occurrence(schedule, time_zone, text)?;
    }

    Ok(serde_json::json!({
        "first": first,
        "last": last,
        "count": count,
        "nextOccurrence": occurrence,
    }))
}

fn instant_value(milliseconds: Option<i64>) -> Value {
    milliseconds
        .and_then(|value| format_instant(value).ok())
        .map(Value::String)
        .unwrap_or(Value::Null)
}

fn format_instant(milliseconds: i64) -> Result<String, String> {
    DateTime::<Utc>::from_timestamp_millis(milliseconds)
        .map(|instant| instant.to_rfc3339_opts(SecondsFormat::Millis, true))
        .ok_or_else(|| "instant must be representable.".to_string())
}

fn parse_instant(value: &str, field: &str) -> Result<i64, String> {
    if value.trim().is_empty() {
        return Err(format!("{field} must be an ISO date-time."));
    }
    DateTime::parse_from_rfc3339(value.trim())
        .map(|instant| instant.timestamp_millis())
        .map_err(|_| format!("{field} must be an ISO date-time."))
}

fn parse_local_time(value: &str) -> Result<(u32, u32), String> {
    let error = || "Schedule time must use HH:mm.".to_string();
    if value.len() != 5 || value.as_bytes().get(2) != Some(&b':') {
        return Err(error());
    }
    let hour = parse_fixed_digits(value, 0, 2).ok_or_else(error)?;
    let minute = parse_fixed_digits(value, 3, 2).ok_or_else(error)?;
    if hour > 23 || minute > 59 {
        return Err(error());
    }
    Ok((hour, minute))
}

fn parse_fixed_digits(value: &str, start: usize, len: usize) -> Option<u32> {
    let part = value.get(start..start + len)?;
    if part.bytes().all(|byte| byte.is_ascii_digit()) {
        part.parse().ok()
    } else {
        None
    }
}

fn integer_value(value: &Value) -> Option<i64> {
    if let Some(value) = value.as_i64() {
        return Some(value);
    }
    if let Some(value) = value.as_u64() {
        return i64::try_from(value).ok();
    }
    let value = value.as_f64()?;
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        Some(value as i64)
    } else {
        None
    }
}

fn validate_weekdays(value: &Value) -> Result<Vec<u32>, String> {
    let error = || "Weekly schedules require unique weekdays from 0 through 6.".to_string();
    let Some(days) = value.as_array() else {
        return Err(error());
    };
    if days.is_empty() {
        return Err(error());
    }
    let mut parsed = Vec::with_capacity(days.len());
    for day in days {
        let Some(day) = integer_value(day) else {
            return Err(error());
        };
        if !(0..=6).contains(&day) || parsed.contains(&(day as u32)) {
            return Err(error());
        }
        parsed.push(day as u32);
    }
    Ok(parsed)
}

fn validate_time_zone(value: &str) -> Result<Tz, String> {
    if value.trim().is_empty() {
        return Err("An IANA time zone is required.".to_string());
    }
    Tz::from_str(value).map_err(|_| format!("Invalid IANA time zone: {value}"))
}

fn validate_schedule(schedule: &Value) -> Result<(), String> {
    if !schedule.is_object() {
        return Err("A valid automation schedule is required.".to_string());
    }
    match schedule["kind"].as_str() {
        Some("once") => {
            parse_instant(schedule["at"].as_str().unwrap_or(""), "schedule.at")?;
            Ok(())
        }
        Some("daily") => parse_local_time(schedule["localTime"].as_str().unwrap_or("")).map(|_| ()),
        Some("weekly") => {
            parse_local_time(schedule["localTime"].as_str().unwrap_or(""))?;
            validate_weekdays(schedule.get("daysOfWeek").unwrap_or(&Value::Null)).map(|_| ())
        }
        _ => Err("Unsupported automation schedule.".to_string()),
    }
}

fn first_instant_for_local_date_time(
    target: NaiveDateTime,
    time_zone: Tz,
) -> Option<DateTime<Utc>> {
    match time_zone.from_local_datetime(&target) {
        LocalResult::Single(instant) => Some(instant.with_timezone(&Utc)),
        LocalResult::Ambiguous(first, _) => Some(first.with_timezone(&Utc)),
        LocalResult::None => None,
    }
}

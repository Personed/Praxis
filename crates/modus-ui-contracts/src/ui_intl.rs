use fixed_decimal::Decimal;
use icu_decimal::DecimalFormatter;
use icu_decimal::options::DecimalFormatterOptions;
use icu_experimental::dimension::units::categorized_formatter::CategorizedFormatter;
use icu_experimental::dimension::units::options::{UnitsFormatterOptions, Width};
use icu_experimental::measure::category::Duration;
use icu_experimental::relativetime::options::Numeric;
use icu_experimental::relativetime::{RelativeTimeFormatter, RelativeTimeFormatterOptions};
use icu_locale_core::Locale;
use std::str::FromStr;

const MINUTE_MS: f64 = 60_000.0;
const HOUR_MS: f64 = 60.0 * MINUTE_MS;
const DAY_MS: f64 = 24.0 * HOUR_MS;
const WEEK_MS: f64 = 7.0 * DAY_MS;

fn locale(tag: Option<&str>) -> Locale {
    tag.and_then(|value| Locale::from_str(value).ok())
        .unwrap_or_else(|| Locale::from_str("en-US").unwrap())
}

fn relative_formatter(unit: &str, tag: Option<&str>) -> Option<RelativeTimeFormatter> {
    let locale = locale(tag);
    let options = RelativeTimeFormatterOptions::default().with_numeric(Numeric::Auto);
    match unit {
        "minute" => RelativeTimeFormatter::try_new_narrow_minute(locale.into(), options),
        "hour" => RelativeTimeFormatter::try_new_narrow_hour(locale.into(), options),
        "day" => RelativeTimeFormatter::try_new_narrow_day(locale.into(), options),
        "week" => RelativeTimeFormatter::try_new_narrow_week(locale.into(), options),
        _ => RelativeTimeFormatter::try_new_narrow_second(locale.into(), options),
    }
    .ok()
}

fn format_relative_unit(value: i64, unit: &str, tag: Option<&str>) -> String {
    relative_formatter(unit, tag)
        .map(|formatter| formatter.format(Decimal::from(-value)).to_string())
        .unwrap_or_default()
}

fn format_week(value: i64, tag: Option<&str>) -> String {
    let locale = locale(tag);
    let number =
        DecimalFormatter::try_new(locale.clone().into(), DecimalFormatterOptions::default())
            .map(|formatter| formatter.format(&Decimal::from(value)).to_string())
            .unwrap_or_else(|_| value.to_string());
    let unit = if locale.id.language.as_str() == "zh" {
        let traditional = locale
            .id
            .script
            .map(|script| script.as_str() == "Hant")
            .unwrap_or(false)
            || locale
                .id
                .region
                .map(|region| matches!(region.as_str(), "TW" | "HK" | "MO"))
                .unwrap_or(false);
        if traditional { " 週" } else { "周" }
    } else if locale.id.language.as_str() == "pt" {
        " sem."
    } else {
        "w"
    };
    format!("{number}{unit}")
}

fn format_duration_unit(value: i64, unit: &str, tag: Option<&str>) -> String {
    if unit == "week" {
        return format_week(value, tag);
    }
    let locale = locale(tag);
    let categorized = match unit {
        "minute" => Duration::minute(),
        "hour" => Duration::hour(),
        "day" => Duration::day(),
        _ => Duration::second(),
    };
    CategorizedFormatter::<Duration>::try_new_core(
        locale.into(),
        categorized,
        UnitsFormatterOptions::from(Width::Narrow),
    )
    .map(|formatter| {
        formatter
            .format_fixed_decimal(&Decimal::from(value))
            .to_string()
    })
    .unwrap_or_default()
}

/// Browser-`Intl`-equivalent narrow relative age used by compact UI timestamps.
pub fn format_ui_relative_time(elapsed_ms: f64, locale: Option<&str>, max_unit: &str) -> String {
    let elapsed = elapsed_ms.max(0.0);
    if elapsed < MINUTE_MS {
        return format_relative_unit(0, "second", locale);
    }
    let units: &[(f64, &str)] = if max_unit == "day" {
        &[(DAY_MS, "day"), (HOUR_MS, "hour"), (MINUTE_MS, "minute")]
    } else {
        &[
            (WEEK_MS, "week"),
            (DAY_MS, "day"),
            (HOUR_MS, "hour"),
            (MINUTE_MS, "minute"),
        ]
    };
    for (size, unit) in units {
        if elapsed >= *size {
            return format_relative_unit((elapsed / size).floor() as i64, unit, locale);
        }
    }
    format_relative_unit(0, "second", locale)
}

/// Browser-`Intl`-equivalent narrow age used for group/tool activity timestamps.
pub fn format_ui_compact_age(elapsed_ms: f64, locale: Option<&str>) -> String {
    let minutes = (elapsed_ms / MINUTE_MS).floor().max(1.0) as i64;
    if minutes < 60 {
        return format_duration_unit(minutes, "minute", locale);
    }
    let hours = minutes / 60;
    if hours < 24 {
        return format_duration_unit(hours, "hour", locale);
    }
    let days = hours / 24;
    if days < 14 {
        return format_duration_unit(days, "day", locale);
    }
    format_duration_unit(days / 7, "week", locale)
}

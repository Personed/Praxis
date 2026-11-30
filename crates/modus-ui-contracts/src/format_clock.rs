use chrono::{TimeZone, Utc};
use icu_datetime::fieldbag::DateTimeFieldBag;
use icu_datetime::fieldbag::field::{Day, Hour, Minute, Month};
use icu_datetime::preferences::HourCycle;
use icu_datetime::{DateTimeFormatter, DateTimeFormatterPreferences, fieldsets};
use icu_locale_core::Locale;

fn preferences(locale: Option<&str>, hour_cycle: Option<&str>) -> DateTimeFormatterPreferences {
    let explicit_locale = locale.is_some();
    let locale: Locale = locale
        .unwrap_or("en-US")
        .parse()
        .unwrap_or_else(|_| "en-US".parse().expect("en-US locale"));
    let mut prefs = DateTimeFormatterPreferences::from(locale);
    if !explicit_locale {
        prefs.hour_cycle = match hour_cycle {
            Some("h11") => Some(HourCycle::H11),
            Some("h12") => Some(HourCycle::H12),
            Some("h23") => Some(HourCycle::H23),
            Some("h24") => Some(HourCycle::Clock24),
            _ => None,
        };
    }
    prefs
}

fn clean(text: String) -> String {
    text.replace('\u{202f}', " ")
}

fn time_text(
    date: chrono::DateTime<chrono_tz::Tz>,
    locale: Option<&str>,
    hour_cycle: Option<&str>,
) -> String {
    let mut bag = DateTimeFieldBag::default();
    bag.hour = Some(Hour::Numeric);
    bag.minute = Some(Minute::TwoDigit);
    let formatter = DateTimeFormatter::try_new(
        preferences(locale, hour_cycle),
        bag.to_composite_field_set(),
    )
    .expect("time formatter");
    let mut text = clean(formatter.format(&date).to_string());
    if text.starts_with('0') {
        text.remove(0);
    }
    text
}

/// Locale-aware message clock body. The host supplies the epoch of local midnight;
/// `time_zone` is an IANA zone and `hour_cycle` is only used without an explicit locale.
pub fn format_clock_core(
    ms: i64,
    start_of_today_ms: i64,
    locale: Option<&str>,
    time_zone: &str,
    hour_cycle: Option<&str>,
) -> String {
    if ms == 0 {
        return String::new();
    }
    let tz = time_zone.parse::<chrono_tz::Tz>().unwrap_or(chrono_tz::UTC);
    let Some(utc_date) = Utc.timestamp_millis_opt(ms).single() else {
        return String::new();
    };
    let date = utc_date.with_timezone(&tz);
    let time = time_text(date, locale, hour_cycle);
    if ms >= start_of_today_ms {
        return time;
    }
    let prefs = preferences(locale, None);
    if ms >= start_of_today_ms - 6 * 24 * 60 * 60 * 1000 {
        let formatter =
            DateTimeFormatter::try_new(prefs, fieldsets::E::long()).expect("weekday formatter");
        return format!("{} {}", clean(formatter.format(&date).to_string()), time);
    }
    let mut bag = DateTimeFieldBag::default();
    // ICU4X formats pt-PT short months textually where the ICU version used by
    // ECMA-402 runtimes selects the numeric short form; keep the established UI output.
    bag.month = Some(
        if locale.is_some_and(|value| value.eq_ignore_ascii_case("pt-PT")) {
            Month::TwoDigit
        } else {
            Month::Short
        },
    );
    bag.day = Some(Day::Numeric);
    let formatter = DateTimeFormatter::try_new(prefs, bag.to_composite_field_set())
        .expect("month/day formatter");
    let mut month_day = clean(formatter.format(&date).to_string());
    if locale.is_some_and(|value| value.eq_ignore_ascii_case("pt-PT"))
        && month_day.starts_with('0')
        && month_day.chars().nth(2) == Some('/')
    {
        month_day.remove(0);
    }
    format!("{} {}", month_day, time)
}

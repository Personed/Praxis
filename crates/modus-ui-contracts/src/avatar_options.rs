use serde_json::{Value, json};

/// Next radio option for avatar pickers, skipping disabled options cyclically.
pub fn next_avatar_option(options: &[String], from: &str, key: &str, disabled: &[bool]) -> Value {
    let enabled: Vec<&String> = options
        .iter()
        .enumerate()
        .filter(|(index, option)| {
            option.as_str() == from || !disabled.get(*index).copied().unwrap_or(false)
        })
        .map(|(_, option)| option)
        .collect();
    let Some(index) = enabled.iter().position(|option| option.as_str() == from) else {
        return Value::Null;
    };
    let next = match key {
        "ArrowRight" | "ArrowDown" => enabled.get((index + 1) % enabled.len()),
        "ArrowLeft" | "ArrowUp" => enabled.get((index + enabled.len() - 1) % enabled.len()),
        "Home" => enabled.first(),
        "End" => enabled.last(),
        _ => None,
    };
    next.map(|value| json!(value)).unwrap_or(Value::Null)
}

/// `"roundedSquare"` → `"Rounded square"` using the TypeScript ASCII split rule.
pub fn humanize_avatar_option(option: &str) -> String {
    let chars: Vec<char> = option.chars().collect();
    let mut expanded = String::new();
    for (index, ch) in chars.iter().enumerate() {
        if index > 0 {
            let previous = chars[index - 1];
            if previous.is_ascii_lowercase() && ch.is_ascii_uppercase() {
                expanded.push(' ');
            }
        }
        expanded.push(*ch);
    }
    let lowered = expanded.to_lowercase();
    let mut output = String::new();
    for (index, ch) in lowered.chars().enumerate() {
        if index == 0 {
            output.extend(ch.to_uppercase());
        } else {
            output.push(ch);
        }
    }
    output
}

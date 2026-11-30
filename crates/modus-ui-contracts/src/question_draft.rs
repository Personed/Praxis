use serde_json::{Value, json};

/// Single choice by default, multi when `multiSelect`, free text when there are no options.
pub fn question_kind(question: &Value) -> &'static str {
    if question
        .get("options")
        .and_then(Value::as_array)
        .is_none_or(|options| options.is_empty())
    {
        return "text";
    }
    if question.get("multiSelect").and_then(Value::as_bool) == Some(true) {
        "multi"
    } else {
        "single"
    }
}

/// Initial draft: single-choice starts on the recommended option, else the first.
pub fn initial_question_draft(question: &Value) -> Value {
    if question_kind(question) == "single" {
        let options = question.get("options").and_then(Value::as_array);
        let preferred = options.and_then(|items| {
            items
                .iter()
                .find(|option| option.get("recommended").and_then(Value::as_bool) == Some(true))
                .or_else(|| items.first())
        });
        if let Some(label) = preferred
            .and_then(|option| option.get("label"))
            .and_then(Value::as_str)
        {
            return json!({ "selected": [label], "custom": "" });
        }
    }
    json!({ "selected": [], "custom": "" })
}

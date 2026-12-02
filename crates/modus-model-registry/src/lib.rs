//! Pure, side-effect-free parts of the Modus model registry, ported from
//! `apps/desktop/src/main/agent/model-service.ts`, `model-catalog-service.ts` and
//! `provider-limits-service.ts`. Nothing here owns live state, touches the filesystem
//! or the network, or is routed to an IPC channel yet: the live pi `ModelRegistry`
//! stays in Node until the whole registry moves (see docs/tauri-migration.md).

pub mod auth_status;
pub mod builtin;
pub mod catalog;
pub mod config_value;
pub mod custom_provider;
pub mod ipc_validation;
pub mod model_defaults;
pub mod model_id;
pub mod model_info;
pub mod models_json;
pub mod native_provider;
pub mod ordering;
pub mod provider_limits;
pub mod provider_oauth;
pub mod provider_writer;
pub mod registry;
pub mod thinking;

use serde_json::{Number, Value};

/// JSON number the way `JSON.stringify` would emit a JS number: integral values as integers.
pub(crate) fn js_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        Value::Number(Number::from(value as i64))
    } else {
        Number::from_f64(value).map_or(Value::Null, Value::Number)
    }
}

pub(crate) fn js_number_string(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
        format!("{}", value as i64)
    } else {
        value.to_string()
    }
}

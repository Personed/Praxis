use std::error::Error;
use std::fmt::{Display, Formatter};

pub type Result<T> = std::result::Result<T, PluginError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PluginError {
    Validation(String),
    Dependency(String),
    Lifecycle(String),
    Conflict(String),
    NoProvider {
        capability_id: String,
    },
    IncompatibleApiVersion {
        capability_id: String,
        expected: String,
        provided: String,
    },
    Execution(String),
    PoisonedState,
}

impl PluginError {
    pub fn validation(message: impl Into<String>) -> Self {
        Self::Validation(message.into())
    }

    pub fn dependency(message: impl Into<String>) -> Self {
        Self::Dependency(message.into())
    }

    pub fn lifecycle(message: impl Into<String>) -> Self {
        Self::Lifecycle(message.into())
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict(message.into())
    }

    pub fn execution(message: impl Into<String>) -> Self {
        Self::Execution(message.into())
    }
}

impl Display for PluginError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Validation(message) => write!(formatter, "plugin validation failed: {message}"),
            Self::Dependency(message) => write!(formatter, "plugin dependency failed: {message}"),
            Self::Lifecycle(message) => write!(formatter, "plugin lifecycle failed: {message}"),
            Self::Conflict(message) => write!(formatter, "capability conflict: {message}"),
            Self::NoProvider { capability_id } => {
                write!(
                    formatter,
                    "no active provider registered for capability \"{capability_id}\""
                )
            }
            Self::IncompatibleApiVersion {
                capability_id,
                expected,
                provided,
            } => write!(
                formatter,
                "provider for capability \"{capability_id}\" uses API version \"{provided}\", expected \"{expected}\""
            ),
            Self::Execution(message) => write!(formatter, "{message}"),
            Self::PoisonedState => write!(formatter, "plugin registry state is poisoned"),
        }
    }
}

impl Error for PluginError {}

//! Catalog-facing plugin artifact source contract.
//!
//! The dispatcher consumes catalog entries only through this interface. It
//! never discovers plugin artifacts by filesystem path or directory glob; a
//! future file-based catalog must adapt its storage into these owned entries.

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PluginCatalogEntry {
    pub plugin_id: String,
    pub manifest_json: String,
    pub artifact_bytes: Vec<u8>,
}

pub trait PluginCatalogSource {
    fn entries(&mut self) -> Vec<PluginCatalogEntry>;
}

/// Explicit synthetic catalog used by adapter tests. It is not an external
/// ingress path: callers construct every entry in memory.
#[derive(Default)]
pub struct InMemoryPluginCatalog {
    entries: Vec<PluginCatalogEntry>,
}

impl InMemoryPluginCatalog {
    pub fn new(entries: Vec<PluginCatalogEntry>) -> Self {
        Self { entries }
    }

    pub fn push(&mut self, entry: PluginCatalogEntry) {
        self.entries.push(entry);
    }
}

impl PluginCatalogSource for InMemoryPluginCatalog {
    fn entries(&mut self) -> Vec<PluginCatalogEntry> {
        self.entries.clone()
    }
}

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use once_cell::sync::Lazy;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub context_length: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CatalogEntry {
    pub id: String,
    pub name: String,
    pub alias: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub category_label: Option<String>,
    #[serde(default)]
    pub website: Option<String>,
    #[serde(default)]
    pub has_free: Option<bool>,
    #[serde(default)]
    pub free_note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub auth_hint: Option<String>,
    #[serde(default)]
    pub text_icon: Option<String>,
    pub format: String,       // "openai" | "claude"
    pub base_url: String,
    pub auth_type: String,
    pub auth_header: String,  // "bearer" | "x-api-key" | raw header name
    pub auth_prefix: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub models: Vec<CatalogModel>,
}

// Embedded at compile time — no runtime file dependency, keeps the
// "single binary, zero external files" property KeyKing already has.
const CATALOG_JSON: &str =
    include_str!("../../../../../packages/shared-types/providers.generated.json");

pub static CATALOG: Lazy<HashMap<String, CatalogEntry>> = Lazy::new(|| {
    serde_json::from_str(CATALOG_JSON).unwrap_or_default()
});

pub fn lookup(provider_id: &str) -> Option<&'static CatalogEntry> {
    // Check exact match first
    if let Some(entry) = CATALOG.get(provider_id) {
        return Some(entry);
    }
    // Check lowercase match
    let lower = provider_id.to_lowercase();
    if let Some(entry) = CATALOG.get(&lower) {
        return Some(entry);
    }
    // Check alias match
    CATALOG.values().find(|e| e.alias.eq_ignore_ascii_case(provider_id))
}

/// Builds the (header_name, header_value) pair for a given provider + raw key.
pub fn auth_header(entry: &CatalogEntry, key: &str) -> (String, String) {
    match entry.auth_header.as_str() {
        "x-api-key" => ("x-api-key".to_string(), key.to_string()),
        "bearer" => ("Authorization".to_string(), format!("Bearer {}", key)),
        other => (other.to_string(), key.to_string()),
    }
}

/// Best-effort derivation of a GET /models endpoint from a chat-completions
/// base URL, for key validation. Not all providers expose this; callers
/// must treat failures as "unknown" not "invalid".
pub fn models_probe_url(entry: &CatalogEntry) -> String {
    let base = entry.base_url.trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.replace("/chat/completions", "/models")
    } else if base.ends_with("/messages") {
        base.replace("/messages", "/models")
    } else {
        format!("{}/models", base)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_embedded_catalog_with_over_200_providers() {
        assert!(CATALOG.len() >= 200, "Catalog should have at least 200 providers, found {}", CATALOG.len());
    }

    #[test]
    fn looks_up_case_insensitively_and_by_alias() {
        let openai = lookup("openai").expect("openai should be present");
        assert_eq!(openai.id, "openai");
        assert_eq!(openai.format, "openai");

        let openai_pascal = lookup("OpenAI").expect("OpenAI should be resolved");
        assert_eq!(openai_pascal.id, "openai");

        let anthropic = lookup("anthropic").expect("anthropic should be present");
        assert_eq!(anthropic.format, "claude");
        assert_eq!(anthropic.auth_header, "x-api-key");

        let deepinfra = lookup("deepinfra").expect("deepinfra should be present");
        assert_eq!(deepinfra.format, "openai");

        let together = lookup("together").expect("together should be present");
        assert_eq!(together.format, "openai");

        let fireworks = lookup("fireworks").expect("fireworks should be present");
        assert_eq!(fireworks.format, "openai");
    }

    #[test]
    fn derives_auth_headers_and_models_urls() {
        let openai = lookup("openai").unwrap();
        let (header, val) = auth_header(openai, "sk-test123");
        assert_eq!(header, "Authorization");
        assert_eq!(val, "Bearer sk-test123");
        assert_eq!(models_probe_url(openai), "https://api.openai.com/v1/models");

        let anthropic = lookup("anthropic").unwrap();
        let (a_header, a_val) = auth_header(anthropic, "sk-ant-test");
        assert_eq!(a_header, "x-api-key");
        assert_eq!(a_val, "sk-ant-test");
        assert_eq!(models_probe_url(anthropic), "https://api.anthropic.com/v1/models");

        let bazaarlink = lookup("bazaarlink").unwrap();
        assert_eq!(bazaarlink.name, "BazaarLink");
        assert_eq!(bazaarlink.base_url, "https://api.bazaarlink.ai/v1/chat/completions");
        assert_eq!(models_probe_url(bazaarlink), "https://api.bazaarlink.ai/v1/models");
    }
}

use axum::{
    extract::{Json, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, Sse},
    response::IntoResponse,
    response::Response,
};
use futures::StreamExt;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use subtle::ConstantTimeEq;
use tauri::Emitter;
use uuid::Uuid;

use super::{NormalizedRequest, RoutingEvent};
use crate::adapters::{AdapterError, ProviderAdapter, OpenAIAdapter, GroqAdapter, AnthropicAdapter};
use crate::commands::VaultState;
use crate::quota::{CircuitBreaker, QuotaMap};

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn anthropic_completion_stream(
    response: super::NormalizedResponse,
) -> Option<impl futures::Stream<Item = Result<Event, std::convert::Infallible>>> {
    let choice = response.choices.first()?;
    let chunk = json!({
        "id": response.id,
        "object": "chat.completion.chunk",
        "created": response.created,
        "model": response.model,
        "choices": [{
            "index": choice.index,
            "delta": { "content": choice.message.content },
            "finish_reason": choice.finish_reason.as_deref().unwrap_or("stop")
        }]
    });
    Some(futures::stream::iter([
        Ok(Event::default().data(chunk.to_string())),
        Ok(Event::default().data("[DONE]")),
    ]))
}

fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let auth = headers.get("authorization")?.to_str().ok()?;
    auth.strip_prefix("Bearer ")
}

fn model_to_provider(model: &str) -> &'static str {
    let l = model.to_lowercase();
    if l.contains("lumos") || l.contains("claude-opus-4") || l.contains("claude-sonnet-4.5") || l.contains("claude-haiku-4") || l.contains("gpt-5.5") {
        "Lumos"
    } else if l.contains("glm") || l.contains("zai") || l.contains("z-ai") {
        "Zai"
    } else if l.contains("modelscope") {
        "ModelScope"
    } else if l.contains("siliconflow") {
        "SiliconFlow"
    } else if l.contains("requesty") {
        "Requesty"
    } else if l.contains("chutes") {
        "Chutes"
    } else if l.contains("ollama") {
        "OllamaCloud"
    } else if l.contains("gpt-5") || l.contains("zen") {
        "OpencodeZen"
    } else if l.contains("nvidia") || l.contains("nim") {
        "Nvidia"
    } else if l.contains("gpt") || l.contains("o1") || l.contains("o3") || l.contains("davinci") {
        "OpenAI"
    } else if l.contains("llama") || l.contains("groq") || l.contains("mixtral") || l.contains("gemma") {
        "Groq"
    } else if l.contains("gemini") {
        "Gemini"
    } else if l.contains("claude") {
        "Anthropic"
    } else if l.contains("mistral") || l.contains("codestral") {
        "Mistral"
    } else if l.contains("grok") {
        "xAI"
    } else if l.contains("deepseek") {
        "DeepSeek"
    } else if l.contains("command") || l.contains("cohere") {
        "Cohere"
    } else if l.contains("tokenrouter") || l.contains("kimi") || l.contains("moonshot") {
        "TokenRouter"
    } else {
        "OpenAI"
    }
}

fn map_groq_model(model: &str) -> &str {
    match model {
        "gpt-4o" => "llama-3.3-70b-versatile",
        "gpt-4" => "llama-3.3-70b-versatile",
        "gpt-4-turbo" => "llama-3.3-70b-versatile",
        "gpt-3.5-turbo" => "llama-3.1-8b-instant",
        _ => model,
    }
}

fn map_tokenrouter_model(model: &str) -> &str {
    match model {
        "kimi-k3" | "kimi" | "kimi-k3-free" => "moonshotai/kimi-k3-free",
        _ => model,
    }
}

/// Claude Code traffic arrives as `gpt-4o` via the Anthropic compatibility layer
/// (proxy/anthropic.rs). OpenCode Zen only serves its own curated catalog IDs, so
/// the implicit legacy alias must be remapped or Zen rejects the request.
///
/// The fallback model is overridable via the KEYKING_ZEN_DEFAULT_MODEL env var so
/// a Zen catalog change never requires a rebuild and redeploy. Models chosen
/// explicitly through routing rules pass through untouched. This is a pure string
/// match: no network calls, and no cost when Zen is not in the routing path.
fn map_opencode_zen_model(model: &str) -> String {
    const DEFAULT_ZEN_MODEL: &str = "big-pickle";
    match model {
        "gpt-4o" => std::env::var("KEYKING_ZEN_DEFAULT_MODEL")
            .ok()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_ZEN_MODEL.to_string()),
        other => other.to_string(),
    }
}

/// Z.ai serves the GLM family only, so the implicit `gpt-4o` alias coming from
/// the Anthropic compatibility layer must be remapped. Defaults to the
/// permanently-free coding-tuned Flash model, overridable via
/// KEYKING_ZAI_DEFAULT_MODEL so a catalog change needs no rebuild.
fn map_zai_model(model: &str) -> String {
    const DEFAULT_ZAI_MODEL: &str = "glm-4.7-flash";
    match model {
        "gpt-4o" => std::env::var("KEYKING_ZAI_DEFAULT_MODEL")
            .ok()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_ZAI_MODEL.to_string()),
        other => other.to_string(),
    }
}

/// GitHub Models (models.github.ai) requires publisher-prefixed model IDs such as
/// `openai/gpt-4o`, unlike the legacy Azure host which accepted bare names. Only
/// bare OpenAI-family names are prefixed; anything already containing a `/` is
/// passed through so explicitly-configured routing rules always win. A wrong
/// guess is harmless: the resulting deterministic 4xx fails over to the next
/// provider without burning circuit-breaker budget on the key.
fn map_github_model(model: &str) -> String {
    if model.contains('/') {
        return model.to_string();
    }
    let l = model.to_lowercase();
    if l.starts_with("gpt-") || l.starts_with("o1") || l.starts_with("o3") || l.starts_with("o4") {
        format!("openai/{}", model)
    } else {
        model.to_string()
    }
}

fn provider_url(provider: &str) -> String {
    if let Some(entry) = crate::proxy::catalog::lookup(provider) {
        return entry.base_url.clone();
    }
    let url = match provider {
        "Groq" => "https://api.groq.com/openai/v1/chat/completions",
        "Gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
        "Anthropic" => "https://api.anthropic.com/v1/messages",
        "Mistral" => "https://api.mistral.ai/v1",
        "xAI" => "https://api.x.ai/v1",
        "DeepSeek" => "https://api.deepseek.com/v1",
        "OpenRouter" => "https://openrouter.ai/api/v1",
        "Cohere" => "https://api.cohere.ai/v1",
        "Cerebras" => "https://api.cerebras.ai/v1",
        "Sambanova" => "https://api.sambanova.ai/v1",
        // GitHub Models moved off the legacy Azure host (models.inference.ai.azure.com).
        "Github" => "https://models.github.ai/inference",
        "Cloudflare" => "https://api.cloudflare.com/client/v4/accounts/default/ai/v1",
        "Nvidia" => "https://integrate.api.nvidia.com/v1",
        "OpencodeZen" => "https://opencode.ai/zen/v1",
        "Lumos" => "https://api.lumosel.vip/v1/messages",
        "TokenRouter" => "https://api.tokenrouter.com/v1/chat/completions",
        "Zai" => "https://api.z.ai/api/paas/v4",
        "ModelScope" => "https://api-inference.modelscope.cn/v1",
        "SiliconFlow" => "https://api.siliconflow.com/v1",
        "Requesty" => "https://router.requesty.ai/v1",
        "Chutes" => "https://llm.chutes.ai/v1",
        "OllamaCloud" => "https://ollama.com/v1",
        _ => "https://api.openai.com/v1/chat/completions",
    };
    url.to_string()
}

pub fn is_known_provider(provider: &str) -> bool {
    KNOWN_PROVIDERS.contains(&provider) || crate::proxy::catalog::lookup(provider).is_some()
}

/// Every provider name with a dedicated endpoint in provider_url(). Used as a
/// guard before dispatching: an unknown provider must never reach the catch-all
/// arm, because that would send its API key to the wrong host (credential leak)
/// and the resulting 401 would wrongly mark the key invalid.
const KNOWN_PROVIDERS: &[&str] = &[
    "OpenAI", "Groq", "Gemini", "Anthropic", "Mistral", "xAI", "DeepSeek",
    "OpenRouter", "Cohere", "Cerebras", "Sambanova", "Cloudflare", "Github",
    "Nvidia", "OpencodeZen", "Lumos", "TokenRouter", "Zai", "ModelScope",
    "SiliconFlow", "Requesty", "Chutes", "OllamaCloud",
];

/// Every provider the router will sweep through when no routing rules are set.
/// Kept in one place so handle_chat and get_raw_stream can never drift apart —
/// a provider missing from one of those lists is silently unreachable.
const ALL_PROVIDERS: &[&str] = KNOWN_PROVIDERS;

/// Fields Google's OpenAI-compatibility layer rejects outright with HTTP 400
/// ("Invalid JSON payload received. Unknown name ..."), plus the penalties that
/// Gemini 2.5+ models reject with INVALID_ARGUMENT ("Penalty is not enabled for
/// models/gemini-2.5-*"). Google returns these error bodies gzip-encoded, which
/// is why they often surfaced as opaque "400 (no body)" routing failures.
const GEMINI_UNSUPPORTED_FIELDS: &[&str] = &[
    "stream_options",
    "frequency_penalty",
    "presence_penalty",
    "store",
    "logprobs",
    "top_logprobs",
    "logit_bias",
    "n",
    "user",
    "parallel_tool_calls",
];

/// Providers whose OpenAI-compatible endpoint rejects unknown per-message fields
/// with a 400. `reasoning_content` (set by proxy/anthropic.rs so thinking-aware
/// upstreams can continue a tool-call turn) is meaningless to them, and a 400
/// here is deterministic: it would fail over through every provider before the
/// caller sees an error. Anthropic and Lumos are listed for clarity — their
/// adapter rebuilds native Anthropic blocks and ignores the field anyway.
const REASONING_UNSUPPORTED_PROVIDERS: &[&str] = &[
    "OpenAI", "Gemini", "Groq", "Github", "Cohere", "Mistral", "Anthropic", "Lumos",
];

/// Normalizes system messages for OpenAI-compatible providers:
/// 1. Merges all leading system messages into a single system message at index 0.
/// 2. If any system message appears after the conversation has begun (after non-system messages),
///    converts it to a user message with "[System Instructions]: ..." prefix so providers
///    like TokenRouter / Moonshot / Qwen (which strictly require system messages to be at index 0)
///    never reject the payload with HTTP 400 "System message must be at the beginning."
fn normalize_system_messages(messages: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut result = Vec::new();
    let mut initial_system_parts = Vec::new();
    let mut seen_non_system = false;

    for msg in messages {
        let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("user");
        if role == "system" {
            let content = match msg.get("content") {
                Some(serde_json::Value::String(s)) => s.clone(),
                Some(v) => {
                    if let Some(arr) = v.as_array() {
                        let mut text = String::new();
                        for item in arr {
                            if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
                                text.push_str(t);
                            }
                        }
                        text
                    } else {
                        v.to_string()
                    }
                }
                None => String::new(),
            };
            if !seen_non_system {
                if !content.trim().is_empty() {
                    initial_system_parts.push(content);
                }
            } else {
                let mut converted = msg.clone();
                if let Some(obj) = converted.as_object_mut() {
                    obj.insert("role".to_string(), serde_json::json!("user"));
                    obj.insert("content".to_string(), serde_json::json!(format!("[System Instructions]: {}", content)));
                }
                result.push(converted);
            }
        } else {
            seen_non_system = true;
            result.push(msg.clone());
        }
    }

    if !initial_system_parts.is_empty() {
        let merged_system = serde_json::json!({
            "role": "system",
            "content": initial_system_parts.join("\n\n")
        });
        result.insert(0, merged_system);
    }

    result
}

/// Sanitizes JSON Schema objects for OpenAI-compatible providers:
/// 1. Removes `{"type": "null"}` from `anyOf`/`oneOf`/`allOf` and flattens single-element unions.
/// 2. Converts array types like `["string", "null"]` to the primary non-null type.
/// 3. Normalizes `type: "null"` to `type: "string"`.
/// 4. Recursively cleans `properties`, `items`, `definitions`, `$defs`, `additionalProperties`.
pub fn sanitize_json_schema(schema: &mut serde_json::Value) {
    match schema {
        serde_json::Value::Object(obj) => {
            // 1. anyOf / oneOf / allOf - filter out {"type": "null"} and flatten single-element unions
            for key in ["anyOf", "oneOf", "allOf"] {
                if let Some(arr) = obj.get_mut(key).and_then(|v| v.as_array_mut()) {
                    arr.retain(|item| {
                        if let Some(item_obj) = item.as_object() {
                            if item_obj.get("type").and_then(|t| t.as_str()) == Some("null") && item_obj.len() == 1 {
                                return false;
                            }
                        }
                        true
                    });
                    for item in arr.iter_mut() {
                        sanitize_json_schema(item);
                    }
                    if arr.len() == 1 {
                        let single = arr.remove(0);
                        obj.remove(key);
                        if let Some(single_obj) = single.as_object() {
                            for (k, v) in single_obj {
                                if !obj.contains_key(k) {
                                    obj.insert(k.clone(), v.clone());
                                }
                            }
                        }
                    } else if arr.is_empty() {
                        obj.remove(key);
                    }
                }
            }

            // 2. Array type ["string", "null"] -> "string"
            if let Some(types) = obj.get("type").and_then(|t| t.as_array()) {
                let first_non_null = types.iter().find(|t| t.as_str() != Some("null"));
                if let Some(valid_type) = first_non_null {
                    obj.insert("type".to_string(), valid_type.clone());
                } else {
                    obj.insert("type".to_string(), serde_json::json!("string"));
                }
            } else if obj.get("type").and_then(|t| t.as_str()) == Some("null") {
                obj.insert("type".to_string(), serde_json::json!("string"));
            }

            // 3. properties
            if let Some(props) = obj.get_mut("properties").and_then(|p| p.as_object_mut()) {
                for (_, prop_schema) in props.iter_mut() {
                    sanitize_json_schema(prop_schema);
                }
            }

            // 4. definitions, $defs, patternProperties
            for sub_key in ["definitions", "$defs", "patternProperties"] {
                if let Some(sub_obj) = obj.get_mut(sub_key).and_then(|p| p.as_object_mut()) {
                    for (_, sub_schema) in sub_obj.iter_mut() {
                        sanitize_json_schema(sub_schema);
                    }
                }
            }

            // 5. items
            if let Some(items) = obj.get_mut("items") {
                sanitize_json_schema(items);
            }

            // 6. additionalProperties
            if let Some(add_props) = obj.get_mut("additionalProperties") {
                if add_props.is_object() {
                    sanitize_json_schema(add_props);
                }
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr.iter_mut() {
                sanitize_json_schema(item);
            }
        }
        _ => {}
    }
}

/// Drops `reasoning_content` from every message for providers that reject it.
/// Providers not on the deny list keep the field, which is what lets
/// thinking-capable upstreams resume a tool-call turn correctly.
fn sanitize_messages_for_provider(
    provider: &str,
    messages: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let normalized = normalize_system_messages(messages);

    if !REASONING_UNSUPPORTED_PROVIDERS.contains(&provider) {
        // Thinking-capable providers (TokenRouter, DeepSeek, SiliconFlow, ModelScope, Zai, etc.)
        // strictly require reasoning_content on ANY assistant message that contains tool_calls.
        return normalized
            .into_iter()
            .map(|mut msg| {
                if let Some(obj) = msg.as_object_mut() {
                    let role = obj.get("role").and_then(|r| r.as_str()).unwrap_or("");
                    let has_tool_calls = obj
                        .get("tool_calls")
                        .and_then(|t| t.as_array())
                        .map_or(false, |a| !a.is_empty());
                    if role == "assistant" && has_tool_calls && !obj.contains_key("reasoning_content") {
                        obj.insert("reasoning_content".to_string(), serde_json::Value::String(String::new()));
                    }
                }
                msg
            })
            .collect();
    }
    normalized
        .into_iter()
        .map(|mut msg| {
            if let Some(object) = msg.as_object_mut() {
                object.remove("reasoning_content");
            }
            msg
        })
        .collect()
}

/// How the router may proceed after a failed upstream attempt.
#[derive(Debug, Clone, Copy)]
enum FailAction {
    /// Try the next key for the same provider (401, 429, network errors, 5xx).
    NextKey,
    /// Skip the remaining keys for this provider — the request itself was
    /// rejected (400/404/422), so every key fails identically — but keep
    /// failing over to the next provider or routing rule.
    NextProvider,
}

/// A classified upstream failure with enough detail to explain it to the caller.
#[derive(Debug)]
struct UpstreamFailure {
    action: FailAction,
    summary: String,
}

impl UpstreamFailure {
    fn next_key(summary: String) -> Self {
        Self { action: FailAction::NextKey, summary }
    }
    fn next_provider(summary: String) -> Self {
        Self { action: FailAction::NextProvider, summary }
    }
}

/// 400/404/422 mean the request shape itself was rejected — deterministic for
/// every key on this provider, but another provider may still serve it.
fn is_deterministic_4xx(status: u16) -> bool {
    status == 400 || status == 404 || status == 422
}

pub struct ProxyRouter {
    client: reqwest::Client,
    openai: OpenAIAdapter,
    groq: GroqAdapter,
    anthropic: AnthropicAdapter,
    vault: Arc<VaultState>,
    pub system_key: Arc<String>,
    circuit_breaker: CircuitBreaker,
    quota_map: QuotaMap,
    pub app_handle: Option<tauri::AppHandle>,
    pub injected_sessions: Arc<tokio::sync::RwLock<std::collections::HashSet<String>>>,
    handoff_token: String,
    /// Sessions currently in flight, keyed by their full `kk-proj-*` session key.
    pub live_sessions: Arc<tokio::sync::RwLock<std::collections::HashMap<String, crate::proxy::handoff::LiveSession>>>,
    /// Port the gateway actually bound to, so self-directed calls survive the
    /// 8787 -> 8788 fallback.
    pub bound_port: Arc<std::sync::atomic::AtomicU16>,
}

impl ProxyRouter {
    pub fn new(vault: Arc<VaultState>, system_key: Arc<String>, app_handle: Option<tauri::AppHandle>) -> Self {
        Self {
            client: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .tcp_keepalive(Duration::from_secs(10))
                .pool_max_idle_per_host(32)
                .pool_idle_timeout(Duration::from_secs(300))
                .build()
                .expect("Failed to create HTTP client"),
            openai: OpenAIAdapter::new(),
            groq: GroqAdapter::new(),
            anthropic: AnthropicAdapter::new(),
            vault,
            system_key,
            circuit_breaker: CircuitBreaker::new(),
            quota_map: QuotaMap::new(),
            app_handle,
            injected_sessions: Arc::new(tokio::sync::RwLock::new(std::collections::HashSet::new())),
            handoff_token: Uuid::new_v4().simple().to_string(),
            live_sessions: Arc::new(tokio::sync::RwLock::new(std::collections::HashMap::new())),
            bound_port: Arc::new(std::sync::atomic::AtomicU16::new(8787)),
        }
    }

    pub fn is_authorized_key(&self, key: &str) -> bool {
        let clean = key.trim();
        bool::from(clean.as_bytes().ct_eq(self.system_key.as_bytes()))
            || matches!(clean, "kk-zero-config" | "kk-codex-session")
            || crate::proxy::context::parse_project_session_key(clean).is_some()
    }

    pub(crate) async fn publish_handoff_gateway(&self, port: u16) -> Result<(), String> {
        self.bound_port.store(port, std::sync::atomic::Ordering::Relaxed);
        let file = self.data_dir().await.join("handoff_gateway.json");
        crate::proxy::handoff::write_private_json(
            &file,
            &json!({"port": port, "token": self.handoff_token}),
        )
    }

    fn check_handoff_token(&self, headers: &HeaderMap) -> Result<(), StatusCode> {
        if extract_bearer(headers).is_some_and(|token| {
            bool::from(token.as_bytes().ct_eq(self.handoff_token.as_bytes()))
        }) {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }

    /// Resolve the vault data directory without holding the vault lock.
    pub async fn data_dir(&self) -> std::path::PathBuf {
        self.vault.vault.lock().await.data_dir.clone()
    }

    fn lookup_project(data_dir: &std::path::Path, project_id: &str) -> Option<crate::commands::ProjectRecord> {
        let file = data_dir.join("projects.json");
        let content = std::fs::read_to_string(file).ok()?;
        let projects: Vec<crate::commands::ProjectRecord> = serde_json::from_str(&content).ok()?;
        projects.into_iter().find(|p| p.id == project_id)
    }

    /// Pull the user-authored text out of the last user message. Handles both the
    /// plain-string form and the Anthropic-style content block array.
    fn last_user_text(normalized: &NormalizedRequest) -> Option<String> {
        for msg in normalized.messages.iter().rev() {
            if msg.get("role").and_then(|r| r.as_str()) != Some("user") {
                continue;
            }
            let content = msg.get("content")?;
            if let Some(text) = content.as_str() {
                return Some(text.to_string());
            }
            if let Some(blocks) = content.as_array() {
                let joined: Vec<String> = blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                    .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                    .map(|t| t.to_string())
                    .collect();
                if !joined.is_empty() {
                    return Some(joined.join("\n"));
                }
            }
            return None;
        }
        None
    }

    /// Register a session up front, from the CLI wrapper, before the agent's first
    /// request. This anchors the git delta at launch time and records which harness
    /// is running — neither of which is knowable from the API key alone.
    pub async fn open_session(&self, session_key: &str, harness: &str) -> bool {
        let clean = session_key.trim();
        let Some((project_id, _)) = crate::proxy::handoff::parse_project_session_key_owned(clean) else {
            return false;
        };

        let data_dir = self.data_dir().await;
        if !crate::proxy::handoff::load_settings(&data_dir).enabled {
            return false;
        }
        let Some(project) = Self::lookup_project(&data_dir, &project_id) else {
            return false;
        };

        let mut sessions = self.live_sessions.write().await;
        if sessions.contains_key(clean) {
            return true;
        }
        sessions.insert(
            clean.to_string(),
            crate::proxy::handoff::LiveSession::open(
                clean,
                &project.id,
                &project.name,
                std::path::Path::new(&project.path),
                harness,
            ),
        );
        eprintln!("[KeyKing:Handoff] Session opened for '{}' via {}", project.name, harness);
        true
    }

    /// Record one turn against the live session, opening it lazily for clients that
    /// reach the proxy without going through a KeyKing wrapper.
    async fn track_turn(
        &self,
        data_dir: &std::path::Path,
        settings: &crate::proxy::handoff::HandoffSettings,
        session_key: &str,
        project_id: &str,
        normalized: &NormalizedRequest,
    ) {
        if !settings.enabled {
            return;
        }

        let user_text = Self::last_user_text(normalized);
        let update = |live: &mut crate::proxy::handoff::LiveSession| {
            live.touch(Some(&normalized.model));
            live.observe_user_text(
                user_text.as_deref().unwrap_or_default(),
                settings.capture_objective,
                settings.llm_summary_enabled,
            );
        };

        {
            let mut sessions = self.live_sessions.write().await;
            if let Some(live) = sessions.get_mut(session_key) {
                update(live);
                return;
            }
        }

        // No wrapper announced this session — open it now from the project record.
        let Some(project) = Self::lookup_project(data_dir, project_id) else {
            return;
        };
        let live = crate::proxy::handoff::LiveSession::open(
            session_key,
            &project.id,
            &project.name,
            std::path::Path::new(&project.path),
            "unknown",
        );
        let mut sessions = self.live_sessions.write().await;
        update(sessions.entry(session_key.to_string()).or_insert(live));
    }

    /// Seal a live session into a durable handoff record. Returns None when the key
    /// is unknown or the session did nothing worth remembering.
    pub async fn seal_session(&self, session_key: &str, reason: &str) -> Option<crate::proxy::handoff::HandoffRecord> {
        let clean = session_key.trim();
        let data_dir = self.data_dir().await;
        let settings = crate::proxy::handoff::load_settings(&data_dir);
        let file = data_dir.join("handoffs.json");

        // Complete the deterministic save before removing the live record.
        let (mut stored, live) = {
            let mut sessions = self.live_sessions.write().await;
            if !settings.enabled {
                sessions.remove(clean);
                return None;
            }
            let live = sessions.get_mut(clean)?;
            if reason == "idle_timeout" && !live.is_idle(settings.idle_timeout_secs, crate::proxy::handoff::now_secs()) {
                return None;
            }
            if !settings.capture_objective {
                live.objective = None;
                live.last_user_message = None;
            }
            let record = crate::proxy::handoff::seal_session(live, reason);
            if !record.is_substantive() {
                sessions.remove(clean);
                return None;
            }
            let stored = match crate::proxy::handoff::persist_handoff(&file, record) {
                Ok(record) => record,
                Err(error) => {
                    eprintln!("[KeyKing:Handoff] Failed to persist handoff: {error}");
                    return None;
                }
            };
            (stored, sessions.remove(clean)?)
        };

        if settings.llm_summary_enabled {
            let mut enriched = stored.clone();
            crate::proxy::handoff::enrich_with_narrative(
                &mut enriched,
                live.last_user_message.as_deref(),
                &settings.summary_model,
                self.local_port(),
            )
            .await;
            if enriched != stored {
                match crate::proxy::handoff::persist_narrative(&file, stored.clone(), enriched) {
                    Ok(Some(updated)) => stored = updated,
                    Ok(None) => {}
                    Err(error) => eprintln!("[KeyKing:Handoff] Failed to save narrative: {error}"),
                }
            }
        }

        eprintln!(
            "[KeyKing:Handoff] Sealed session for '{}' — {} commits, {} files, {} turns",
            live.project_name, stored.commits.len(), stored.files_touched.len(), stored.turn_count
        );
        if let Some(handle) = &self.app_handle {
            handle.emit("handoff-sealed", &stored).ok();
        }
        Some(stored)
    }

    /// Port the local gateway actually bound to, for self-directed calls.
    fn local_port(&self) -> u16 {
        self.bound_port.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Seal every session that has gone quiet. Backstop for crashes, `kill -9`, and
    /// clients that were never launched through a KeyKing wrapper.
    pub async fn sweep_idle_sessions(&self) {
        let data_dir = self.data_dir().await;
        let settings = crate::proxy::handoff::load_settings(&data_dir);
        if !settings.enabled {
            return;
        }

        let now = crate::proxy::handoff::now_secs();
        let stale: Vec<String> = self
            .live_sessions
            .read()
            .await
            .iter()
            .filter(|(_, live)| live.is_idle(settings.idle_timeout_secs, now))
            .map(|(key, _)| key.clone())
            .collect();

        for key in stale {
            self.seal_session(&key, "idle_timeout").await;
        }
    }

    /// Snapshot of in-flight sessions, for the desktop UI.
    pub async fn live_session_list(&self) -> Vec<crate::proxy::handoff::LiveSession> {
        self.live_sessions.read().await.values().cloned().collect()
    }

    /// Tracks the session and, on its first turn, injects the project context
    /// (§3 of design spec) plus the replayed handoffs from previous sessions.
    pub async fn maybe_inject_context(&self, client_key: &str, normalized: &mut NormalizedRequest) {
        let clean_key = client_key.trim();
        let Some((project_id, _nonce)) = crate::proxy::context::parse_project_session_key(clean_key) else {
            return;
        };
        let project_id = project_id.to_string();

        // Every turn is tracked, not just the injected one — the handoff needs the
        // full turn count and the latest user intent, not a snapshot of turn 1.
        let data_dir = self.data_dir().await;
        let settings = crate::proxy::handoff::load_settings(&data_dir);
        self.track_turn(&data_dir, &settings, clean_key, &project_id, normalized).await;

        if !self.injected_sessions.write().await.insert(clean_key.to_string()) {
            return;
        }

        let artifacts_file = data_dir.join("artifacts.json");
        let handoffs_file = data_dir.join("handoffs.json");

        let Some(project) = Self::lookup_project(&data_dir, &project_id) else {
            return;
        };

        let p_path = std::path::PathBuf::from(&project.path);
        let Ok(assembled) = crate::proxy::context::assemble_project_context(
            &p_path,
            &project.name,
            Some(&project.id),
            Some(&artifacts_file),
            settings.replay(&handoffs_file),
        ) else {
            return;
        };

        let context_block = assembled.wrapped_context;
        let mut injected_into_system = false;

        for msg in &mut normalized.messages {
            if msg.get("role").and_then(|r| r.as_str()) == Some("system") {
                if let Some(existing) = msg.get("content").and_then(|c| c.as_str()) {
                    let merged = format!("{}{}", context_block, existing);
                    msg["content"] = serde_json::Value::String(merged);
                    injected_into_system = true;
                    break;
                }
            }
        }

        if !injected_into_system {
            normalized.messages.insert(
                0,
                serde_json::json!({
                    "role": "system",
                    "content": context_block.trim()
                }),
            );
        }

        eprintln!(
            "[KeyKing:Context] Injected automatic workspace context for project '{}'",
            project.name
        );
    }

    async fn update_quota_from_headers(&self, key_id: &str, provider: &str, headers: &reqwest::header::HeaderMap) {
        let remaining_req = headers.get("x-ratelimit-remaining-requests")
            .or_else(|| headers.get("ratelimit-remaining"))
            .or_else(|| headers.get("modelscope-ratelimit-remaining-requests"))
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok());
            
        let remaining_tokens = headers.get("x-ratelimit-remaining-tokens")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok());
            
        let reset_at = headers.get("x-ratelimit-reset-requests")
            .or_else(|| headers.get("ratelimit-reset"))
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<f64>().ok())
            .map(|f| now_secs() + f as u64);

        let prov = match provider {
            "Groq" => crate::quota::Provider::Groq,
            _ => crate::quota::Provider::OpenAI,
        };

        let state = crate::quota::QuotaState {
            provider: prov,
            remaining_requests: remaining_req,
            remaining_tokens,
            reset_at,
            last_updated: now_secs(),
        };

        self.quota_map.update(key_id, state).await;
    }

    fn emit_event(&self, event: RoutingEvent) {
        if let Some(ref handle) = self.app_handle {
            handle.emit("routing-event", &event).ok();
        }
        
        let vault_state = self.vault.clone();
        tauri::async_runtime::spawn(async move {
            let vault = vault_state.vault.lock().await;
            let path = vault.data_dir.join("routing_log.json");
            let mut logs: Vec<RoutingEvent> = if path.exists() {
                let content = std::fs::read_to_string(&path).unwrap_or_default();
                serde_json::from_str(&content).unwrap_or_default()
            } else {
                vec![]
            };
            logs.insert(0, event);
            if logs.len() > 200 {
                logs.truncate(200);
            }
            if let Ok(json) = serde_json::to_string_pretty(&logs) {
                let _ = std::fs::write(&path, json);
            }
        });
    }

    pub fn update_event_tokens_static(vault: Arc<VaultState>, app_handle: Option<tauri::AppHandle>, event_id: &str, tokens: u32) {
        if let Some(ref handle) = app_handle {
            handle.emit("routing-event-update", serde_json::json!({
                "id": event_id,
                "tokens_used": tokens
            })).ok();
        }
        
        let id_clone = event_id.to_string();
        tauri::async_runtime::spawn(async move {
            let vault_lock = vault.vault.lock().await;
            let path = vault_lock.data_dir.join("routing_log.json");
            if path.exists() {
                if let Ok(content) = std::fs::read_to_string(&path) {
                    if let Ok(mut logs) = serde_json::from_str::<Vec<RoutingEvent>>(&content) {
                        for log in logs.iter_mut() {
                            if log.id == id_clone {
                                log.tokens_used = tokens;
                                break;
                            }
                        }
                        if let Ok(json) = serde_json::to_string_pretty(&logs) {
                            let _ = std::fs::write(&path, json);
                        }
                    }
                }
            }
        });
    }

    pub fn update_event_tokens(&self, event_id: &str, tokens: u32) {
        Self::update_event_tokens_static(self.vault.clone(), self.app_handle.clone(), event_id, tokens);
    }

    /// Removes keys whose value is JSON null from a request body built with
    /// serde_json::json!(). json!() serializes Option::None as explicit null,
    /// bypassing the skip_serializing_if attributes on NormalizedRequest, and
    /// strict OpenAI-compatible upstreams (e.g. SGLang) reject null numeric
    /// params like frequency_penalty/presence_penalty with a 400.
    fn strip_null_fields(body: &mut serde_json::Value) {
        if let Some(obj) = body.as_object_mut() {
            obj.retain(|_, v| !v.is_null());
        }
    }

    /// Drops fields providers reject with 400/422.
    /// MUST run after the `extra` passthrough merge, because clients (Claude Code,
    /// Codex, OpenClaw, Continue) inject `store`, `logprobs`, `parallel_tool_calls`,
    /// `strict`, etc.
    fn sanitize_provider_body(provider: &str, body: &mut serde_json::Value) {
        if provider == "Gemini" {
            if let Some(obj) = body.as_object_mut() {
                obj.retain(|k, _| !GEMINI_UNSUPPORTED_FIELDS.contains(&k.as_str()));
            }
        } else if provider == "TokenRouter" || provider == "Groq" {
            if let Some(obj) = body.as_object_mut() {
                obj.remove("parallel_tool_calls");
                if let Some(tc) = obj.get("tool_choice") {
                    if tc == "required" || tc.is_object() {
                        obj.insert("tool_choice".to_string(), serde_json::json!("auto"));
                    }
                }
                if let Some(tools) = obj.get_mut("tools").and_then(|t| t.as_array_mut()) {
                    for tool in tools {
                        if let Some(func) = tool.get_mut("function").and_then(|f| f.as_object_mut()) {
                            func.remove("strict");
                            if let Some(params) = func.get_mut("parameters") {
                                sanitize_json_schema(params);
                            }
                        }
                    }
                }
            }
        }

        // Clamp max_tokens for providers with strict output limits (e.g. Inception maxOutputTokens: 50000)
        if provider.eq_ignore_ascii_case("inception") {
            if let Some(obj) = body.as_object_mut() {
                if let Some(mt) = obj.get("max_tokens").and_then(|v| v.as_u64()) {
                    if mt > 50000 {
                        obj.insert("max_tokens".to_string(), serde_json::json!(50000));
                    }
                }
                if let Some(mct) = obj.get("max_completion_tokens").and_then(|v| v.as_u64()) {
                    if mct > 50000 {
                        obj.insert("max_completion_tokens".to_string(), serde_json::json!(50000));
                    }
                }
            }
        }

        if let Some(obj) = body.as_object_mut() {
            if let Some(tools) = obj.get_mut("tools").and_then(|t| t.as_array_mut()) {
                for tool in tools {
                    if let Some(func) = tool.get_mut("function").and_then(|f| f.as_object_mut()) {
                        if let Some(params) = func.get_mut("parameters") {
                            sanitize_json_schema(params);
                        }
                    }
                }
            }
        }
    }

    /// Same sanitization for the non-streaming path, which sends a typed
    /// NormalizedRequest through the OpenAI adapter rather than a json! body.
    fn sanitize_provider_request(provider: &str, req: &mut NormalizedRequest) {
        if provider == "Gemini" {
            req.frequency_penalty = None;
            req.presence_penalty = None;
            req.extra.retain(|k, _| !GEMINI_UNSUPPORTED_FIELDS.contains(&k.as_str()));
        } else if provider == "TokenRouter" || provider == "Groq" {
            req.extra.remove("parallel_tool_calls");
            if let Some(tc) = req.extra.get("tool_choice") {
                if tc == "required" || tc.is_object() {
                    req.extra.insert("tool_choice".to_string(), serde_json::json!("auto"));
                }
            }
        }

        if provider.eq_ignore_ascii_case("inception") {
            if let Some(mt) = req.max_tokens {
                if mt > 50000 {
                    req.max_tokens = Some(50000);
                }
            }
            if let Some(mct) = req.extra.get("max_completion_tokens").and_then(|v| v.as_u64()) {
                if mct > 50000 {
                    req.extra.insert("max_completion_tokens".to_string(), serde_json::json!(50000));
                }
            }
        }
        if let Some(tools) = req.extra.get_mut("tools").and_then(|t| t.as_array_mut()) {
            for tool in tools {
                if let Some(func) = tool.get_mut("function").and_then(|f| f.as_object_mut()) {
                    if provider == "TokenRouter" || provider == "Groq" {
                        func.remove("strict");
                    }
                    if let Some(params) = func.get_mut("parameters") {
                        sanitize_json_schema(params);
                    }
                }
            }
        }
    }

    /// Resolves the model ID a specific provider expects for this request.
    fn effective_model_for(provider: &str, model: &str) -> String {
        match provider {
            "Groq" => map_groq_model(model).to_string(),
            "TokenRouter" => map_tokenrouter_model(model).to_string(),
            "OpencodeZen" => map_opencode_zen_model(model),
            "Zai" => map_zai_model(model),
            "Github" => map_github_model(model),
            _ => model.to_string(),
        }
    }

    /// Reads up to 500 chars of an upstream error body so the routing log and
    /// the caller see the provider's actual message (e.g. quota exhausted vs
    /// unknown model) instead of a bare status code.
    async fn upstream_error_detail(upstream: reqwest::Response, prefix: String) -> String {
        let body = upstream.text().await.unwrap_or_default();
        if body.is_empty() {
            prefix
        } else {
            format!("{}: {}", prefix, body.chars().take(500).collect::<String>())
        }
    }

    async fn try_key(
        &self,
        key_entry: &crate::vault::StoredKeyEntry,
        provider: &str,
        req: &NormalizedRequest,
        is_stream: bool,
        start: std::time::Instant,
    ) -> Result<Response, UpstreamFailure> {
        if !self.circuit_breaker.is_available(&key_entry.id).await {
            return Err(UpstreamFailure::next_key("circuit breaker open".to_string()));
        }

        // Guard: never send a provider's key to the catch-all endpoint in
        // provider_url(). An unknown provider name would leak the credential to
        // the wrong host and get the key wrongly invalidated on the 401.
        if !is_known_provider(&provider) {
            return Err(UpstreamFailure::next_provider(format!("unknown provider '{}'", provider)));
        }

        let plaintext = {
            let vault = self.vault.vault.lock().await;
            match vault.get_plaintext_key(&key_entry.id) {
                Some(Ok(k)) => k,
                _ => return Err(UpstreamFailure::next_key("could not decrypt key".to_string())),
            }
        };

        let base_url = provider_url(provider);
        let url = if base_url.ends_with("/chat/completions") || base_url.ends_with("/messages") {
            base_url.clone()
        } else {
            format!("{}/chat/completions", base_url)
        };

        let is_anthropic_format = provider == "Anthropic" || provider == "Lumos" || crate::proxy::catalog::lookup(provider).map_or(false, |e| e.format == "claude");

        if is_stream {
            if is_anthropic_format {
                // Fetch non-streaming Anthropic response and stream it as a single chunk
                let ant_result = self.anthropic.chat_custom(&self.client, req, &plaintext, &provider_url(provider)).await;
                match ant_result {
                    Ok(resp) => {
                        let total_tokens = resp.usage.total_tokens;
                        let Some(stream) = anthropic_completion_stream(resp) else {
                            self.circuit_breaker.record_failure(&key_entry.id).await;
                            return Err(UpstreamFailure::next_key("Anthropic returned no choices".to_string()));
                        };
                        let latency = start.elapsed().as_millis() as u64;
                        self.circuit_breaker.record_success(&key_entry.id).await;
                        self.emit_event(RoutingEvent {
                            id: Uuid::new_v4().to_string(),
                            timestamp: now_secs(),
                            provider: provider.to_string(),
                            latency_ms: latency,
                            tokens_used: total_tokens,
                            success: true,
                            error_msg: None,
                        });
                        return Ok(Sse::new(stream).into_response());
                    }
                    Err(e) => {
                        let summary = e.to_string();
                        let failure = match &e {
                            // Deterministic request error: not the key's fault, don't
                            // burn breaker budget — but this provider+model can never
                            // serve this request shape, so move to the next provider.
                            AdapterError::ApiError { status, .. } if is_deterministic_4xx(*status) => {
                                UpstreamFailure::next_provider(summary)
                            }
                            _ => {
                                self.circuit_breaker.record_failure(&key_entry.id).await;
                                UpstreamFailure::next_key(summary)
                            }
                        };
                        return Err(failure);
                    }
                }
            }

            let effective_model = Self::effective_model_for(provider, &req.model);
            let mut effective_max_tokens = req.max_tokens;
            if provider == "Groq" {
                if let Some(tokens) = effective_max_tokens {
                    effective_max_tokens = Some(tokens.min(4096));
                }
            }

            // Providers that reject unknown per-message fields must not receive
            // reasoning_content; a 400 here is deterministic for every key.
            let effective_messages = sanitize_messages_for_provider(provider, &req.messages);

            let mut stream_req = serde_json::json!({
                "model": effective_model,
                "messages": effective_messages,
                "stream": true,
                "stream_options": { "include_usage": true },
                "temperature": req.temperature,
                "max_tokens": effective_max_tokens,
                "top_p": req.top_p,
                "frequency_penalty": req.frequency_penalty,
                "presence_penalty": req.presence_penalty,
            });

            // Drop optional fields the client never set instead of sending null.
            Self::strip_null_fields(&mut stream_req);

            if let Some(obj) = stream_req.as_object_mut() {
                for (k, v) in &req.extra {
                    if provider == "Groq" && k == "tool_choice" && v == "required" {
                        obj.insert(k.clone(), serde_json::json!("auto"));
                    } else {
                        obj.insert(k.clone(), v.clone());
                    }
                }
            }

            // Runs last: clients inject provider-hostile fields via `extra`.
            Self::sanitize_provider_body(provider, &mut stream_req);

            let upstream = match self.client.post(&url)
                .header("Authorization", format!("Bearer {}", plaintext))
                .header("Content-Type", "application/json")
                .header("HTTP-Referer", "https://keyking.ledgion.in")
                .header("X-Title", "KeyKing")
                .json(&stream_req)
                .send().await
            {
                Ok(r) => r,
                Err(e) => {
                    self.circuit_breaker.record_failure(&key_entry.id).await;
                    self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(e.to_string()) });
                    return Err(UpstreamFailure::next_key(e.to_string()));
                }
            };

            let status = upstream.status().as_u16();
            if status == 401 {
                self.vault.vault.lock().await.set_key_validity(&key_entry.id, false);
                self.circuit_breaker.trip(&key_entry.id, Duration::from_secs(300)).await;
                self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(format!("HTTP 401 Unauthorized")) });
                return Err(UpstreamFailure::next_key("HTTP 401 Unauthorized".to_string()));
            }
            if status == 429 {
                self.circuit_breaker.record_failure(&key_entry.id).await;
                let detail = Self::upstream_error_detail(upstream, "HTTP 429 Rate Limited".to_string()).await;
                self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                return Err(UpstreamFailure::next_key(detail));
            }
            if is_deterministic_4xx(status) {
                // The request shape itself was rejected; every key on this provider
                // would fail identically. Don't burn circuit-breaker budget on the
                // key — just move to the next provider / routing rule.
                let detail = Self::upstream_error_detail(upstream, format!("HTTP {}", status)).await;
                self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                return Err(UpstreamFailure::next_provider(detail));
            }
            if !upstream.status().is_success() {
                self.circuit_breaker.record_failure(&key_entry.id).await;
                let detail = Self::upstream_error_detail(upstream, format!("HTTP {}", status)).await;
                self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                return Err(UpstreamFailure::next_key(detail));
            }

            // Extract and update rate limit quota from headers
            self.update_quota_from_headers(&key_entry.id, provider, upstream.headers()).await;

            let latency = start.elapsed().as_millis() as u64;
            let event_id = Uuid::new_v4().to_string();
            let event_id_clone = event_id.clone();
            let vault_clone = self.vault.clone();
            let app_clone = self.app_handle.clone();

            let stream = upstream.bytes_stream().map(move |chunk_result| {
                chunk_result
                    .map(|bytes| {
                        let text = String::from_utf8_lossy(&bytes);
                        if text.contains("\"usage\"") && text.contains("\"total_tokens\":") {
                            if let Some(idx) = text.find("\"total_tokens\":") {
                                let start = idx + 15;
                                let remaining = &text[start..];
                                let end_idx = remaining.find(|c: char| !c.is_ascii_digit()).unwrap_or(remaining.len());
                                if let Ok(tokens) = remaining[..end_idx].trim().parse::<u32>() {
                                    ProxyRouter::update_event_tokens_static(vault_clone.clone(), app_clone.clone(), &event_id_clone, tokens);
                                }
                            }
                        }
                        Event::default().data(text.as_ref())
                    })
                    .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { e.into() })
            });

            self.circuit_breaker.record_success(&key_entry.id).await;
            self.emit_event(RoutingEvent {
                id: event_id,
                timestamp: now_secs(),
                provider: provider.to_string(),
                latency_ms: latency,
                tokens_used: 0,
                success: true,
                error_msg: None,
            });

            Ok(Sse::new(stream).into_response())
        } else {
            // Remap the implicit legacy model alias for providers with their own
            // catalog (Zen, Z.ai, GitHub Models); explicit routing-rule models
            // pass through effective_model_for untouched.
            let mut effective_req = req.clone();
            effective_req.model = Self::effective_model_for(provider, &req.model);
            // Strip fields Gemini's compatibility layer rejects with a 400.
            Self::sanitize_provider_request(provider, &mut effective_req);
            // Strip reasoning_content for providers that reject unknown
            // per-message fields.
            let sanitized_messages = sanitize_messages_for_provider(provider, &effective_req.messages);
            effective_req.messages = sanitized_messages;
            let is_anthropic_format = provider == "Anthropic" || provider == "Lumos" || crate::proxy::catalog::lookup(provider).map_or(false, |e| e.format == "claude");
            let result = if provider == "Groq" {
                self.groq.chat(&self.client, &effective_req, &plaintext).await
            } else if is_anthropic_format {
                self.anthropic.chat_custom(&self.client, &effective_req, &plaintext, &provider_url(provider)).await
            } else {
                self.openai.chat_custom(&self.client, &effective_req, &plaintext, &url).await
            };

            match result {
                Ok(resp) => {
                    let latency = start.elapsed().as_millis() as u64;
                    self.circuit_breaker.record_success(&key_entry.id).await;
                    self.emit_event(RoutingEvent {
                        id: Uuid::new_v4().to_string(),
                        timestamp: now_secs(),
                        provider: provider.to_string(),
                        latency_ms: latency,
                        tokens_used: resp.usage.total_tokens,
                        success: true,
                        error_msg: None,
                    });
                    let body = serde_json::to_string(&resp).unwrap_or_default();
                    Ok(([("Content-Type", "application/json"), ("x-keyking-latency-ms", &latency.to_string())], body).into_response())
                }
                Err(AdapterError::ApiError { status, message }) => {
                    let summary = format!("API Error {}: {}", status, message);
                    if status == 401 {
                        self.vault.vault.lock().await.set_key_validity(&key_entry.id, false);
                        self.circuit_breaker.trip(&key_entry.id, Duration::from_secs(300)).await;
                        self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(summary.clone()) });
                        return Err(UpstreamFailure::next_key(summary));
                    }
                    if is_deterministic_4xx(status) {
                        // Deterministic request error: skip remaining keys for this
                        // provider, but keep failing over to the next one.
                        self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(summary.clone()) });
                        return Err(UpstreamFailure::next_provider(summary));
                    }
                    self.circuit_breaker.record_failure(&key_entry.id).await;
                    self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(summary.clone()) });
                    Err(UpstreamFailure::next_key(summary))
                }
                Err(e) => {
                    self.circuit_breaker.record_failure(&key_entry.id).await;
                    self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(e.to_string()) });
                    Err(UpstreamFailure::next_key(e.to_string()))
                }
            }
        }
    }

    async fn try_provider(
        &self,
        provider: &str,
        req: &NormalizedRequest,
        is_stream: bool,
        start: std::time::Instant,
    ) -> Result<Response, UpstreamFailure> {
        let keys = {
            let vault = self.vault.vault.lock().await;
            vault.keys_by_provider(provider)
        };

        if keys.is_empty() {
            return Err(UpstreamFailure::next_provider(format!("no keys configured for {}", provider)));
        }

        let mut key_ids: Vec<String> = keys.iter().filter(|k| k.is_valid).map(|k| k.id.clone()).collect();
        let mut ordered_keys = Vec::new();

        while !key_ids.is_empty() {
            if let Some(best) = self.quota_map.best_key(&key_ids).await {
                if let Some(pos) = key_ids.iter().position(|id| id == &best) {
                    key_ids.remove(pos);
                    if let Some(key_entry) = keys.iter().find(|k| k.id == best) {
                        ordered_keys.push(key_entry.clone());
                    }
                }
            } else {
                for id in key_ids {
                    if let Some(key_entry) = keys.iter().find(|k| k.id == id) {
                        ordered_keys.push(key_entry.clone());
                    }
                }
                break;
            }
        }

        let mut last_failure: Option<UpstreamFailure> = None;
        for key_entry in &ordered_keys {
            match self.try_key(key_entry, provider, req, is_stream, start).await {
                Ok(response) => return Ok(response),
                Err(f) => {
                    // Deterministic 4xx: the same request fails on every key for
                    // this provider — skip the rest and let the caller move on.
                    let skip_remaining_keys = matches!(f.action, FailAction::NextProvider);
                    last_failure = Some(f);
                    if skip_remaining_keys {
                        break;
                    }
                }
            }
        }
        Err(last_failure.unwrap_or_else(|| UpstreamFailure::next_key("all keys failed".to_string())))
    }

    /// Returns the raw upstream reqwest::Response for streaming requests.
    /// Used by the Anthropic proxy handler to bypass the SSE double-wrapping issue.
    pub async fn get_raw_stream(
        &self,
        req: &NormalizedRequest,
    ) -> Result<(reqwest::Response, String, String), String> {
        let start = std::time::Instant::now();

        let rules_path = self.vault.vault.lock().await.data_dir.join("routing_rules.json");
        let mut custom_rules: Vec<crate::commands::RoutingRule> = vec![];
        if rules_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&rules_path) {
                custom_rules = serde_json::from_str(&content).unwrap_or_default();
            }
        }

        let providers_to_try: Vec<(String, String)> = if !custom_rules.is_empty() {
            custom_rules.iter().map(|r| (r.provider.clone(), r.model.clone())).collect()
        } else {
            let primary = model_to_provider(&req.model);
            let mut list = vec![(primary.to_string(), req.model.clone())];
            for &p in ALL_PROVIDERS {
                if p != primary {
                    list.push((p.to_string(), req.model.clone()));
                }
            }
            list
        };

        // Per-attempt outcomes, surfaced in the final error if everything fails
        // so the caller can see exactly why each provider+model was rejected.
        let mut failures: Vec<String> = Vec::new();

        for (provider, model) in &providers_to_try {
            // Guard: never send a provider's key to the catch-all endpoint in
            // provider_url() — that leaks the credential to the wrong host.
            if !is_known_provider(provider.as_str()) {
                failures.push(format!("{}:{} — skipped (unknown provider)", provider, model));
                continue;
            }

            let keys = {
                let vault = self.vault.vault.lock().await;
                vault.keys_by_provider(provider)
            };
            let valid_keys: Vec<_> = keys.iter().filter(|k| k.is_valid).collect();
            if valid_keys.is_empty() {
                failures.push(format!("{}:{} — skipped (no valid keys)", provider, model));
                continue;
            }

            for key_entry in &valid_keys {
                if !self.circuit_breaker.is_available(&key_entry.id).await {
                    failures.push(format!("{}:{} — skipped (circuit breaker open)", provider, model));
                    continue;
                }

                let plaintext = {
                    let vault = self.vault.vault.lock().await;
                    match vault.get_plaintext_key(&key_entry.id) {
                        Some(Ok(k)) => k,
                        _ => {
                            failures.push(format!("{}:{} — could not decrypt key", provider, model));
                            continue;
                        }
                    }
                };

                let base_url = provider_url(provider);
                let url = if base_url.ends_with("/chat/completions") || base_url.ends_with("/messages") {
                    base_url.clone()
                } else {
                    format!("{}/chat/completions", base_url)
                };

                let effective_model = Self::effective_model_for(provider, model);
                let is_anthropic_format = provider == "Anthropic" || provider == "Lumos" || crate::proxy::catalog::lookup(provider).map_or(false, |e| e.format == "claude");

                let stream_req = if is_anthropic_format {
                    // Use the model from routing rules, not the original request model
                    let mut override_req = req.clone();
                    override_req.model = effective_model.clone();
                    let mut req_val = self.anthropic.build_request(&override_req, &url);
                    if let Some(obj) = req_val.as_object_mut() {
                        obj.insert("stream".to_string(), serde_json::json!(true));
                    }
                    req_val
                } else {
                    // Providers that reject unknown per-message fields must not
                    // receive reasoning_content.
                    let effective_messages = sanitize_messages_for_provider(provider.as_str(), &req.messages);

                    let mut req_val = serde_json::json!({
                        "model": effective_model,
                        "messages": effective_messages,
                        "stream": true,
                        "temperature": req.temperature,
                        "max_tokens": req.max_tokens,
                        "top_p": req.top_p,
                        "frequency_penalty": req.frequency_penalty,
                        "presence_penalty": req.presence_penalty,
                    });

                    // Drop optional fields the client never set instead of sending null.
                    Self::strip_null_fields(&mut req_val);

                    if let Some(obj) = req_val.as_object_mut() {
                        for (k, v) in &req.extra {
                            if (provider == "Groq" || provider == "TokenRouter") && k == "tool_choice" && v == "required" {
                                obj.insert(k.clone(), serde_json::json!("auto"));
                            } else {
                                obj.insert(k.clone(), v.clone());
                            }
                        }
                    }

                    // Runs last: Claude Code and other clients inject fields
                    // (store, logprobs, ...) that Gemini rejects with a 400.
                    Self::sanitize_provider_body(provider, &mut req_val);
                    req_val
                };

                let mut req_builder = self.client.post(&url);
                if is_anthropic_format {
                    req_builder = req_builder
                        .header("x-api-key", &plaintext)
                        .header("Authorization", format!("Bearer {}", &plaintext))
                        .header("anthropic-version", "2023-06-01")
                        .header("anthropic-beta", "claude-code-20250219,interleaved-thinking-2025-05-14,effort-2025-11-24")
                        .header("anthropic-dangerous-direct-browser-access", "true")
                        .header("x-app", "cli")
                        .header("User-Agent", "claude-cli/2.1.219 (external, sdk-cli)")
                        .header("Content-Type", "application/json");
                    if let Some(entry) = crate::proxy::catalog::lookup(provider) {
                        for (k, v) in &entry.headers {
                            req_builder = req_builder.header(k.as_str(), v.as_str());
                        }
                    }
                } else if let Some(entry) = crate::proxy::catalog::lookup(provider) {
                    let (h_name, h_val) = crate::proxy::catalog::auth_header(entry, &plaintext);
                    req_builder = req_builder
                        .header(h_name.as_str(), h_val)
                        .header("Content-Type", "application/json")
                        .header("HTTP-Referer", "https://keyking.ledgion.in")
                        .header("X-Title", "KeyKing");
                    for (k, v) in &entry.headers {
                        req_builder = req_builder.header(k.as_str(), v.as_str());
                    }
                } else {
                    req_builder = req_builder
                        .header("Authorization", format!("Bearer {}", plaintext))
                        .header("Content-Type", "application/json")
                        .header("HTTP-Referer", "https://keyking.ledgion.in")
                        .header("X-Title", "KeyKing");
                }

                eprintln!("[KEYKING DEBUG] Sending to provider={} url={}", provider, url);
                eprintln!("[KEYKING DEBUG] Body: {}", serde_json::to_string_pretty(&stream_req).unwrap_or_default());

                let upstream = match req_builder
                    .json(&stream_req)
                    .send().await
                {
                    Ok(r) => r,
                    Err(e) => {
                        self.circuit_breaker.record_failure(&key_entry.id).await;
                        self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(e.to_string()) });
                        failures.push(format!("{}:{} — {}", provider, model, e));
                        continue;
                    }
                };

                let status = upstream.status().as_u16();
                if status == 401 || status == 429 || !upstream.status().is_success() {
                    let detail = Self::upstream_error_detail(upstream, format!("HTTP {}", status)).await;
                    if status == 401 {
                        // Unify 401 handling with try_key: mark the key invalid and
                        // trip the breaker so a dead key stops being retried.
                        self.vault.vault.lock().await.set_key_validity(&key_entry.id, false);
                        self.circuit_breaker.trip(&key_entry.id, Duration::from_secs(300)).await;
                        self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                        failures.push(format!("{}:{} — {}", provider, model, detail));
                        continue;
                    }
                    if is_deterministic_4xx(status) {
                        // The request shape itself was rejected: skip the remaining
                        // keys for this provider (every key fails identically) but
                        // keep failing over to the next provider / routing rule.
                        // Don't burn circuit-breaker budget — it's not the key's fault.
                        self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                        failures.push(format!("{}:{} — {}", provider, model, detail));
                        break;
                    }
                    self.circuit_breaker.record_failure(&key_entry.id).await;
                    self.emit_event(RoutingEvent { id: Uuid::new_v4().to_string(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: start.elapsed().as_millis() as u64, tokens_used: 0, success: false, error_msg: Some(detail.clone()) });
                    failures.push(format!("{}:{} — {}", provider, model, detail));
                    continue;
                }

                self.update_quota_from_headers(&key_entry.id, provider, upstream.headers()).await;
                let latency = start.elapsed().as_millis() as u64;
                self.circuit_breaker.record_success(&key_entry.id).await;
                let event_id = Uuid::new_v4().to_string();
                self.emit_event(RoutingEvent { id: event_id.clone(), timestamp: now_secs(), provider: provider.to_string(), latency_ms: latency, tokens_used: 0, success: true, error_msg: None });

                return Ok((upstream, event_id, provider.to_string()));
            }
        }

        if failures.is_empty() {
            Err("All providers/keys exhausted (no provider had usable keys)".to_string())
        } else {
            Err(format!("All providers/keys exhausted. Attempts: {}", failures.join(" | ")))
        }
    }

    pub async fn handle_chat(
        State(router): State<Arc<Self>>,
        headers: HeaderMap,
        Json(req): Json<NormalizedRequest>,
    ) -> Response {
        let provided_key = extract_bearer(&headers)
            .or_else(|| headers.get("x-api-key").and_then(|v| v.to_str().ok()))
            .unwrap_or("");

        if !router.is_authorized_key(provided_key) {
            return (StatusCode::UNAUTHORIZED, Json(json!({
                "error": "Invalid or missing API key. Use KeyKing system key or kk-zero-config."
            }))).into_response();
        }

        let mut req = req;
        router.maybe_inject_context(provided_key, &mut req).await;
        Self::route_chat(router, req).await
    }

    pub(super) async fn route_chat(router: Arc<Self>, req: NormalizedRequest) -> Response {
        let is_stream = req.stream.unwrap_or(false);
        let start = std::time::Instant::now();
        
        let rules_path = router.vault.vault.lock().await.data_dir.join("routing_rules.json");
        let mut custom_rules: Vec<crate::commands::RoutingRule> = vec![];
        if rules_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&rules_path) {
                custom_rules = serde_json::from_str(&content).unwrap_or_default();
            }
        }

        // Per-attempt outcomes, surfaced in the final response if everything
        // fails so the caller can see exactly why each provider+model was
        // rejected instead of a misleading "No valid API keys available".
        let mut attempts: Vec<String> = Vec::new();

        if !custom_rules.is_empty() {
            for rule in &custom_rules {
                let mut modified_req = req.clone();
                modified_req.model = rule.model.clone();
                match router.try_provider(&rule.provider, &modified_req, is_stream, start).await {
                    Ok(response) => return response,
                    Err(f) => attempts.push(format!("{}:{} — {}", rule.provider, rule.model, f.summary)),
                }
            }
        } else {
            let primary_provider = model_to_provider(&req.model);

            // Try primary provider first
            match router.try_provider(primary_provider, &req, is_stream, start).await {
                Ok(response) => return response,
                Err(f) => attempts.push(format!("{}:{} — {}", primary_provider, req.model, f.summary)),
            }

            // Fallback: try all other providers that have valid keys in vault
            let vault_providers: Vec<String> = {
                let vault = router.vault.vault.lock().await;
                vault.list_keys().into_iter().filter(|k| k.is_valid).map(|k| k.provider).collect()
            };
            let mut tried = std::collections::HashSet::new();
            tried.insert(primary_provider.to_string());
            for provider in &vault_providers {
                if tried.insert(provider.clone()) {
                    match router.try_provider(provider, &req, is_stream, start).await {
                        Ok(response) => return response,
                        Err(f) => attempts.push(format!("{}:{} — {}", provider, req.model, f.summary)),
                    }
                }
            }
            // Also try any legacy providers not yet tried
            for &provider in ALL_PROVIDERS {
                if tried.insert(provider.to_string()) {
                    match router.try_provider(provider, &req, is_stream, start).await {
                        Ok(response) => return response,
                        Err(f) => attempts.push(format!("{}:{} — {}", provider, req.model, f.summary)),
                    }
                }
            }
        }

        let primary_provider = if !custom_rules.is_empty() {
            &custom_rules[0].provider
        } else {
            model_to_provider(&req.model)
        };

        // Check KEYKING_DEV_KEY env var as last resort
        let env_key = std::env::var("KEYKING_DEV_KEY").unwrap_or_default();
        if !env_key.is_empty() {
            let base_url = provider_url(primary_provider);
            let url = if base_url.ends_with("/chat/completions") || base_url.ends_with("/messages") {
                base_url.clone()
            } else {
                format!("{}/chat/completions", base_url)
            };

            if is_stream {
                if primary_provider == "Anthropic" {
                    let ant_result = router.anthropic.chat(&router.client, &req, &env_key).await;
                    return match ant_result {
                        Ok(resp) => match anthropic_completion_stream(resp) {
                            Some(stream) => Sse::new(stream).into_response(),
                            None => (
                                StatusCode::BAD_GATEWAY,
                                Json(json!({"error": "Anthropic returned no choices"})),
                            ).into_response(),
                        },
                        Err(e) => {
                            let status = match &e { AdapterError::ApiError { status, .. } => *status, _ => 500 };
                            (StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(json!({"error": format!("{}", e)}))).into_response()
                        }
                    };
                }

                let env_model = Self::effective_model_for(primary_provider, &req.model);
                let mut effective_max_tokens = req.max_tokens;
                if primary_provider == "Groq" {
                    if let Some(tokens) = effective_max_tokens {
                        effective_max_tokens = Some(tokens.min(4096));
                    }
                }

                // Providers that reject unknown per-message fields must not
                // receive reasoning_content.
                let effective_messages = sanitize_messages_for_provider(primary_provider, &req.messages);

                let mut stream_req = serde_json::json!({
                    "model": env_model,
                    "messages": effective_messages,
                    "stream": true,
                    "temperature": req.temperature,
                    "max_tokens": effective_max_tokens,
                    "top_p": req.top_p,
                    "frequency_penalty": req.frequency_penalty,
                    "presence_penalty": req.presence_penalty,
                });

                // Drop optional fields the client never set instead of sending null.
                Self::strip_null_fields(&mut stream_req);

                if let Some(obj) = stream_req.as_object_mut() {
                    for (k, v) in &req.extra {
                        if primary_provider == "Groq" && k == "tool_choice" && v == "required" {
                            obj.insert(k.clone(), serde_json::json!("auto"));
                        } else {
                            obj.insert(k.clone(), v.clone());
                        }
                    }
                }

                // Runs last: strip fields Gemini rejects with a 400.
                Self::sanitize_provider_body(primary_provider, &mut stream_req);

                return match router.client.post(&url)
                    .header("Authorization", format!("Bearer {}", env_key))
                    .header("Content-Type", "application/json")
                    .json(&stream_req)
                    .send().await
                {
                    Ok(upstream) if upstream.status().is_success() => {
                        let stream = upstream.bytes_stream().map(|c| c
                            .map(|b| Event::default().data(String::from_utf8_lossy(&b).as_ref()))
                            .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { e.into() }));
                        Sse::new(stream).into_response()
                    }
                    Ok(upstream) => {
                        let status = upstream.status().as_u16();
                        let msg = upstream.text().await.unwrap_or_default();
                        (StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY), Json(json!({"error": msg}))).into_response()
                    }
                    Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({"error": format!("Upstream failed: {}", e)}))).into_response()
                };
            } else {
                let mut env_req = req.clone();
                env_req.model = Self::effective_model_for(primary_provider, &req.model);
                Self::sanitize_provider_request(primary_provider, &mut env_req);
                let sanitized_messages = sanitize_messages_for_provider(primary_provider, &env_req.messages);
                env_req.messages = sanitized_messages;
                let result = match primary_provider {
                    "Groq" => router.groq.chat(&router.client, &env_req, &env_key).await,
                    "Anthropic" => router.anthropic.chat(&router.client, &env_req, &env_key).await,
                    _ => router.openai.chat_custom(&router.client, &env_req, &env_key, &url).await,
                };
                return match result {
                    Ok(resp) => {
                        let body = serde_json::to_string(&resp).unwrap_or_default();
                        ([("Content-Type", "application/json")], body).into_response()
                    }
                    Err(e) => {
                        let s = match &e { AdapterError::ApiError { status, .. } => *status, _ => 500 };
                        (StatusCode::from_u16(s).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(json!({"error": format!("{}", e)}))).into_response()
                    }
                };
            }
        }

        if attempts.is_empty() {
            router.emit_event(RoutingEvent {
                id: Uuid::new_v4().to_string(),
                timestamp: now_secs(),
                provider: primary_provider.to_string(),
                latency_ms: start.elapsed().as_millis() as u64,
                tokens_used: 0,
                success: false,
                error_msg: Some("No valid API keys available".to_string()),
            });

            (StatusCode::UNAUTHORIZED, Json(json!({
                "error": "No valid API keys available for any provider. Open the Key King app and add provider keys (e.g., OpenAI) in the Keys page."
            }))).into_response()
        } else {
            router.emit_event(RoutingEvent {
                id: Uuid::new_v4().to_string(),
                timestamp: now_secs(),
                provider: primary_provider.to_string(),
                latency_ms: start.elapsed().as_millis() as u64,
                tokens_used: 0,
                success: false,
                error_msg: Some(format!("All {} routing targets failed", attempts.len())),
            });

            (StatusCode::BAD_GATEWAY, Json(json!({
                "error": "All routing targets failed",
                "attempts": attempts,
            }))).into_response()
        }
    }

    /// A KeyKing wrapper announcing an agent launch.
    pub async fn handle_session_open(
        State(router): State<Arc<Self>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Response {
        if let Err(status) = router.check_handoff_token(&headers) {
            return status.into_response();
        }
        let session_key = body.get("session_key").and_then(|v| v.as_str()).unwrap_or("");
        let harness = body.get("harness").and_then(|v| v.as_str()).unwrap_or("unknown");

        if session_key.is_empty() {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": "session_key is required"}))).into_response();
        }

        let opened = router.open_session(session_key, harness).await;
        Json(json!({ "opened": opened })).into_response()
    }

    /// Seal by the key held by the wrapper, or the public session ID shown by the CLI.
    pub async fn handle_session_seal(
        State(router): State<Arc<Self>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Response {
        if let Err(status) = router.check_handoff_token(&headers) {
            return status.into_response();
        }
        let (session_key, reason);
        if let Some(id) = body.get("session_id").and_then(|v| v.as_str()).filter(|id| !id.is_empty()) {
            let sessions = router.live_sessions.read().await;
            let Some(live) = sessions.values().find(|live| live.id == id) else {
                return Json(json!({ "sealed": false })).into_response();
            };
            session_key = live.session_key.clone();
            reason = "manual";
        } else if let Some(key) = body.get("session_key").and_then(|v| v.as_str()).filter(|key| !key.is_empty()) {
            session_key = key.to_string();
            reason = "wrapper_exit";
        } else {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": "session_id or session_key is required"}))).into_response();
        }

        match router.seal_session(&session_key, reason).await {
            Some(record) => Json(json!({
                "sealed": true,
                "handoff": {
                    "commit_count": record.commits.len(),
                    "file_count": record.files_touched.len(),
                    "turn_count": record.turn_count,
                    "has_uncommitted_work": !record.uncommitted.is_empty()
                }
            })).into_response(),
            None => Json(json!({ "sealed": false })).into_response(),
        }
    }

    /// Show only the fields the authenticated CLI needs to display and seal sessions.
    pub async fn handle_session_live(State(router): State<Arc<Self>>, headers: HeaderMap) -> Response {
        if let Err(status) = router.check_handoff_token(&headers) {
            return status.into_response();
        }
        let sessions: Vec<_> = router.live_session_list().await.iter().map(|live| json!({
            "id": live.id,
            "project_id": live.project_id,
            "harness": live.harness,
            "started_at": live.started_at,
            "turn_count": live.turn_count
        })).collect();
        Json(json!({ "sessions": sessions })).into_response()
    }

    pub async fn handle_models(State(_router): State<Arc<Self>>) -> impl IntoResponse {
        let models = serde_json::json!({
            "object": "list",
            "data": [
                {"id": "gpt-4o", "object": "model", "owned_by": "openai"},
                {"id": "gpt-3.5-turbo", "object": "model", "owned_by": "openai"},
                {"id": "gpt-4", "object": "model", "owned_by": "openai"},
                {"id": "o1", "object": "model", "owned_by": "openai"},
                {"id": "llama-3.3-70b-versatile", "object": "model", "owned_by": "groq"},
                {"id": "llama-3.1-8b-instant", "object": "model", "owned_by": "groq"},
                {"id": "mixtral-8x7b-32768", "object": "model", "owned_by": "groq"},
                {"id": "gemma2-9b-it", "object": "model", "owned_by": "groq"},
                {"id": "glm-4.7-flash", "object": "model", "owned_by": "zai"},
                {"id": "glm-4.5-flash", "object": "model", "owned_by": "zai"},
            ]
        });
        ([("Content-Type", "application/json")], models.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn anthropic_completion_requires_a_choice() {
        assert!(anthropic_completion_stream(crate::proxy::NormalizedResponse::default()).is_none());

        let response = serde_json::from_value(json!({
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "hello"}}]
        })).unwrap();
        let stream = anthropic_completion_stream(response).unwrap();
        assert_eq!(stream.count().await, 2);
    }

    #[test]
    fn strips_reasoning_content_for_providers_that_reject_unknown_fields() {
        let messages = vec![json!({
            "role": "assistant",
            "content": "hi",
            "reasoning_content": "because"
        })];

        let sanitized = sanitize_messages_for_provider("OpenAI", &messages);

        assert!(sanitized[0].get("reasoning_content").is_none());
        assert_eq!(sanitized[0]["content"], "hi");
    }

    #[test]
    fn keeps_reasoning_content_for_thinking_capable_providers() {
        let messages = vec![json!({
            "role": "assistant",
            "content": "hi",
            "reasoning_content": "because"
        })];

        let sanitized = sanitize_messages_for_provider("Chutes", &messages);

        assert_eq!(sanitized[0]["reasoning_content"], "because");
    }

    #[test]
    fn populates_empty_reasoning_content_for_assistant_tool_calls_on_thinking_providers() {
        let messages = vec![json!({
            "role": "assistant",
            "content": null,
            "tool_calls": [{"id": "call_1", "type": "function", "function": {"name": "read", "arguments": "{}"}}]
        })];

        let sanitized = sanitize_messages_for_provider("TokenRouter", &messages);

        assert_eq!(sanitized[0]["reasoning_content"], "");
    }

    #[test]
    fn merges_multiple_initial_system_messages_and_converts_mid_conversation_system_messages() {
        let messages = vec![
            json!({"role": "system", "content": "Instruction 1"}),
            json!({"role": "system", "content": "Instruction 2"}),
            json!({"role": "user", "content": "Hello"}),
            json!({"role": "assistant", "content": "Hi"}),
            json!({"role": "system", "content": "Subagent directive"}),
            json!({"role": "user", "content": "Do task"}),
        ];

        let sanitized = sanitize_messages_for_provider("TokenRouter", &messages);

        assert_eq!(sanitized.len(), 5);
        assert_eq!(sanitized[0]["role"], "system");
        assert_eq!(sanitized[0]["content"], "Instruction 1\n\nInstruction 2");
        assert_eq!(sanitized[1]["role"], "user");
        assert_eq!(sanitized[2]["role"], "assistant");
        assert_eq!(sanitized[3]["role"], "user");
        assert_eq!(sanitized[3]["content"], "[System Instructions]: Subagent directive");
        assert_eq!(sanitized[4]["role"], "user");
    }

    #[test]
    fn sanitizes_nullable_and_anyof_in_json_schema() {
        use super::sanitize_json_schema;

        let mut schema = json!({
            "type": "object",
            "properties": {
                "start_time": {
                    "anyOf": [
                        {"type": "string"},
                        {"type": "null"}
                    ]
                },
                "status": {
                    "type": ["string", "null"]
                }
            }
        });

        sanitize_json_schema(&mut schema);

        assert_eq!(schema["properties"]["start_time"]["type"], "string");
        assert!(schema["properties"]["start_time"].get("anyOf").is_none());
        assert_eq!(schema["properties"]["status"]["type"], "string");
    }

    #[test]
    fn clamps_inception_max_tokens_to_50000() {
        let mut body = json!({
            "model": "mercury-2",
            "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 64000,
            "max_completion_tokens": 64000
        });

        ProxyRouter::sanitize_provider_body("inception", &mut body);

        assert_eq!(body["max_tokens"], 50000);
        assert_eq!(body["max_completion_tokens"], 50000);
    }

    #[test]
    fn validates_authorized_system_and_project_keys() {
        let vault_state = Arc::new(crate::commands::VaultState::new(crate::vault::Vault::new(std::path::PathBuf::from("/tmp"))));
        let system_key = Arc::new("kk-secret-system-key-123".to_string());
        let router = ProxyRouter::new(vault_state, system_key, None);

        assert!(router.is_authorized_key("kk-secret-system-key-123"));
        assert!(router.is_authorized_key("kk-zero-config"));
        assert!(router.is_authorized_key("kk-proj-prj123-nonce123"));
        assert!(router.is_authorized_key("kk-codex-session"));
        assert!(!router.is_authorized_key("invalid-key-xyz"));
        assert!(!router.is_authorized_key("Bearer fake"));
        assert!(!router.is_authorized_key("kk-secret-system-key-124"));
        assert!(!router.is_authorized_key("kk-proj-"));
        assert!(!router.is_authorized_key("kk-unknown"));
    }

    #[tokio::test]
    async fn injects_context_once_per_session_key() {
        let dir = tempfile::tempdir().unwrap();
        let projects_file = dir.path().join("projects.json");
        let project_dir = dir.path().join("my_proj");
        std::fs::create_dir(&project_dir).unwrap();
        std::fs::write(project_dir.join("Cargo.toml"), "[package]\nname=\"my_proj\"").unwrap();

        let projects = vec![
            crate::commands::ProjectRecord {
                id: "prj_test_123".to_string(),
                name: "My Project".to_string(),
                path: project_dir.to_string_lossy().to_string(),
                tech_stack: "Rust".to_string(),
                default_harness: "claude".to_string(),
                preferred_model: "claude-3-7-sonnet".to_string(),
                active_goal: "Build things".to_string(),
                created_at: 100,
                updated_at: 100,
            }
        ];
        std::fs::write(&projects_file, serde_json::to_string(&projects).unwrap()).unwrap();

        let vault_state = Arc::new(crate::commands::VaultState::new(crate::vault::Vault::new(dir.path().to_path_buf())));
        let router = ProxyRouter::new(vault_state, Arc::new("kk-system".to_string()), None);

        let mut req1 = NormalizedRequest {
            model: "claude-3-7-sonnet".to_string(),
            messages: vec![
                serde_json::json!({"role": "user", "content": "hello agent"}),
            ],
            temperature: None,
            max_tokens: None,
            stream: None,
            top_p: None,
            frequency_penalty: None,
            presence_penalty: None,
            extra: std::collections::HashMap::new(),
        };

        let session_key = "kk-proj-prj_test_123-nonce1234";

        // Turn 1: First request with this session key gets context injected
        router.maybe_inject_context(session_key, &mut req1).await;
        assert_eq!(req1.messages.len(), 2);
        assert_eq!(req1.messages[0]["role"], "system");
        let sys_content = req1.messages[0]["content"].as_str().unwrap();
        assert!(sys_content.contains("[KeyKing Project Context]"));
        assert!(sys_content.contains("My Project"));
        assert!(sys_content.contains("Rust / Cargo"));

        // Turn 2: Second request with the same session key is unmodified
        let mut req2 = NormalizedRequest {
            model: "claude-3-7-sonnet".to_string(),
            messages: vec![
                serde_json::json!({"role": "user", "content": "turn 2 message"}),
            ],
            temperature: None,
            max_tokens: None,
            stream: None,
            top_p: None,
            frequency_penalty: None,
            presence_penalty: None,
            extra: std::collections::HashMap::new(),
        };

        router.maybe_inject_context(session_key, &mut req2).await;
        assert_eq!(req2.messages.len(), 1); // Not injected again!
        assert_eq!(req2.messages[0]["role"], "user");
    }

    // -----------------------------------------------------------------------
    // Session handoff lifecycle
    // -----------------------------------------------------------------------

    /// Build a router over a temp vault containing one registered git project.
    fn handoff_fixture() -> (tempfile::TempDir, std::path::PathBuf, Arc<ProxyRouter>) {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("wsp");
        std::fs::create_dir(&project_dir).unwrap();
        std::fs::write(project_dir.join("Cargo.toml"), "[package]\nname=\"wsp\"").unwrap();

        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(&project_dir)
                .output()
                .expect("git available");
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@keyking.local"]);
        run(&["config", "user.name", "T"]);
        run(&["config", "commit.gpgsign", "false"]);
        run(&["add", "."]);
        run(&["commit", "-q", "-m", "chore: base"]);

        let projects = vec![crate::commands::ProjectRecord {
            id: "prj_h1".to_string(),
            name: "Handoff WS".to_string(),
            path: project_dir.to_string_lossy().to_string(),
            tech_stack: "Rust".to_string(),
            default_harness: "claude".to_string(),
            preferred_model: "claude-3-7-sonnet".to_string(),
            active_goal: "Ship".to_string(),
            created_at: 100,
            updated_at: 100,
        }];
        std::fs::write(
            dir.path().join("projects.json"),
            serde_json::to_string(&projects).unwrap(),
        )
        .unwrap();

        let vault_state = Arc::new(crate::commands::VaultState::new(crate::vault::Vault::new(
            dir.path().to_path_buf(),
        )));
        let router = Arc::new(ProxyRouter::new(
            vault_state,
            Arc::new("kk-system".to_string()),
            None,
        ));
        (dir, project_dir, router)
    }

    fn req_with(messages: Vec<serde_json::Value>) -> NormalizedRequest {
        NormalizedRequest {
            model: "claude-3-7-sonnet".to_string(),
            messages,
            temperature: None,
            max_tokens: None,
            stream: None,
            top_p: None,
            frequency_penalty: None,
            presence_penalty: None,
            extra: std::collections::HashMap::new(),
        }
    }

    #[tokio::test]
    async fn tracks_every_turn_not_just_the_injected_one() {
        let (dir, _proj, router) = handoff_fixture();
        crate::proxy::handoff::save_settings(
            dir.path(),
            &crate::proxy::handoff::HandoffSettings {
                llm_summary_enabled: true,
                ..Default::default()
            },
        ).unwrap();
        let key = "kk-proj-prj_h1-sess0001";

        for i in 0..3 {
            let mut req = req_with(vec![json!({"role": "user", "content": format!("turn {}", i)})]);
            router.maybe_inject_context(key, &mut req).await;
        }

        let live = router.live_session_list().await;
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].turn_count, 3, "all three turns must be counted");
        assert_eq!(live[0].objective.as_deref(), Some("turn 0"), "first turn is the objective");
        assert_eq!(live[0].last_user_message.as_deref(), Some("turn 2"));
    }

    #[tokio::test]
    async fn open_session_records_the_harness_the_key_cannot_carry() {
        let (_dir, _proj, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-sess0002";

        assert!(router.open_session(key, "aider").await);

        let mut req = req_with(vec![json!({"role": "user", "content": "hi"})]);
        router.maybe_inject_context(key, &mut req).await;

        let live = router.live_session_list().await;
        assert_eq!(live[0].harness, "aider", "wrapper-declared harness must survive the first turn");
        assert_eq!(live[0].turn_count, 1);
    }

    #[tokio::test]
    async fn lazily_opens_sessions_for_clients_without_a_wrapper() {
        let (_dir, _proj, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-sess0003";

        let mut req = req_with(vec![json!({"role": "user", "content": "no wrapper here"})]);
        router.maybe_inject_context(key, &mut req).await;

        let live = router.live_session_list().await;
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].harness, "unknown");
    }

    #[tokio::test]
    async fn seal_persists_a_handoff_and_clears_the_live_session() {
        let (dir, project_dir, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-sess0004";

        router.open_session(key, "claude").await;
        let mut req = req_with(vec![json!({"role": "user", "content": "add a feature"})]);
        router.maybe_inject_context(key, &mut req).await;

        // Work happens during the session.
        std::fs::write(project_dir.join("feature.rs"), "fn f() {}").unwrap();
        for args in [
            vec!["add", "."],
            vec!["commit", "-q", "-m", "feat: add feature"],
        ] {
            std::process::Command::new("git").args(&args).current_dir(&project_dir).output().unwrap();
        }

        let sealed = router.seal_session(key, "wrapper_exit").await.expect("session should seal");
        assert_eq!(sealed.harness, "claude");
        assert_eq!(sealed.objective.as_deref(), Some("add a feature"));
        assert_eq!(sealed.commits.len(), 1);
        assert!(sealed.commits[0].contains("feat: add feature"));

        assert!(router.live_session_list().await.is_empty(), "sealed session must leave the ledger");

        let stored = crate::proxy::handoff::load_handoffs(&dir.path().join("handoffs.json")).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].project_id, "prj_h1");
    }

    #[tokio::test]
    async fn a_failed_save_keeps_the_session_available_for_retry() {
        let (dir, _project, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-retryseal";
        let mut req = req_with(vec![json!({"role": "user", "content": "save this"})]);
        router.maybe_inject_context(key, &mut req).await;

        let file = dir.path().join("handoffs.json");
        std::fs::write(&file, b"invalid record").unwrap();
        assert!(router.seal_session(key, "manual").await.is_none());
        assert_eq!(router.live_session_list().await.len(), 1);

        std::fs::remove_file(file).unwrap();
        assert!(router.seal_session(key, "manual").await.is_some());
        assert!(router.live_session_list().await.is_empty());
    }

    #[tokio::test]
    async fn sealing_an_unknown_key_is_a_no_op() {
        let (_dir, _proj, router) = handoff_fixture();
        assert!(router.seal_session("kk-proj-prj_h1-neverseen", "wrapper_exit").await.is_none());
        assert!(router.seal_session("kk-zero-config", "wrapper_exit").await.is_none());
    }

    #[tokio::test]
    async fn a_sealed_handoff_is_replayed_into_the_next_session() {
        let (dir, project_dir, router) = handoff_fixture();

        // Session one does some work and seals.
        let first = "kk-proj-prj_h1-sessaaa1";
        router.open_session(first, "claude").await;
        let mut req = req_with(vec![json!({"role": "user", "content": "wire the seal endpoint"})]);
        router.maybe_inject_context(first, &mut req).await;
        std::fs::write(project_dir.join("seal.rs"), "fn seal() {}").unwrap();
        for args in [vec!["add", "."], vec!["commit", "-q", "-m", "feat: seal endpoint"]] {
            std::process::Command::new("git").args(&args).current_dir(&project_dir).output().unwrap();
        }
        router.seal_session(first, "wrapper_exit").await.expect("seals");

        // Session two must be told about it on its very first turn.
        let second = "kk-proj-prj_h1-sessbbb2";
        let mut local_only = req_with(vec![json!({"role": "user", "content": "continue"})]);
        router.maybe_inject_context("kk-proj-prj_h1-localonly", &mut local_only).await;
        let private = local_only.messages[0]["content"].as_str().unwrap();
        assert!(!private.contains("Session Handoff"));
        assert!(!private.contains("wire the seal endpoint"));

        crate::proxy::handoff::save_settings(
            dir.path(),
            &crate::proxy::handoff::HandoffSettings { replay_enabled: true, ..Default::default() },
        ).unwrap();

        let mut req2 = req_with(vec![json!({"role": "user", "content": "continue"})]);
        router.maybe_inject_context(second, &mut req2).await;

        let sys = req2.messages[0]["content"].as_str().unwrap();
        assert!(sys.contains("Session Handoff"), "handoff section must be present");
        assert!(sys.contains("feat: seal endpoint"), "previous commits must be replayed");
        assert!(sys.contains("wire the seal endpoint"), "previous objective must be replayed");
    }

    #[tokio::test]
    async fn first_ever_session_is_told_there_is_no_history() {
        let (dir, _proj, router) = handoff_fixture();
        crate::proxy::handoff::save_settings(
            dir.path(),
            &crate::proxy::handoff::HandoffSettings { replay_enabled: true, ..Default::default() },
        ).unwrap();
        let mut req = req_with(vec![json!({"role": "user", "content": "start"})]);
        router.maybe_inject_context("kk-proj-prj_h1-sessfirst", &mut req).await;

        let sys = req.messages[0]["content"].as_str().unwrap();
        assert!(sys.contains("this is the first one"));
    }

    #[tokio::test]
    async fn idle_sweeper_seals_only_stale_sessions() {
        let (dir, project_dir, router) = handoff_fixture();

        let stale = "kk-proj-prj_h1-sessold01";
        let fresh = "kk-proj-prj_h1-sessnew01";
        router.open_session(stale, "claude").await;
        router.open_session(fresh, "aider").await;

        // Give the stale session something worth sealing, then age it out.
        std::fs::write(project_dir.join("stale.rs"), "fn s() {}").unwrap();
        {
            let mut sessions = router.live_sessions.write().await;
            let s = sessions.get_mut(stale).unwrap();
            s.turn_count = 5;
            s.last_seen_at = crate::proxy::handoff::now_secs() - 99_999;
        }

        router.sweep_idle_sessions().await;

        let live = router.live_session_list().await;
        assert_eq!(live.len(), 1, "only the stale session should be swept");
        assert_eq!(live[0].session_key, fresh);

        let stored = crate::proxy::handoff::load_handoffs(&dir.path().join("handoffs.json")).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].seal_reason, "idle_timeout");
    }

    #[tokio::test]
    async fn disabling_handoffs_stops_capture_entirely() {
        let (dir, _proj, router) = handoff_fixture();
        let settings = crate::proxy::handoff::HandoffSettings {
            enabled: false,
            ..Default::default()
        };
        crate::proxy::handoff::save_settings(dir.path(), &settings).unwrap();

        let key = "kk-proj-prj_h1-sessoff01";
        assert!(!router.open_session(key, "claude").await);

        let mut req = req_with(vec![json!({"role": "user", "content": "hi"})]);
        router.maybe_inject_context(key, &mut req).await;

        assert!(router.live_session_list().await.is_empty(), "nothing tracked when disabled");
    }

    #[tokio::test]
    async fn objective_capture_can_be_turned_off() {
        let (dir, _proj, router) = handoff_fixture();
        let settings = crate::proxy::handoff::HandoffSettings {
            capture_objective: false,
            ..Default::default()
        };
        crate::proxy::handoff::save_settings(dir.path(), &settings).unwrap();

        let key = "kk-proj-prj_h1-sessnoobj";
        let mut req = req_with(vec![json!({"role": "user", "content": "sensitive prompt"})]);
        router.maybe_inject_context(key, &mut req).await;

        let live = router.live_session_list().await;
        assert!(live[0].objective.is_none(), "objective must not be stored when disabled");
    }

    #[tokio::test]
    async fn reads_user_text_from_anthropic_content_blocks() {
        let (_dir, _proj, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-sessblock";

        let mut req = req_with(vec![json!({
            "role": "user",
            "content": [
                {"type": "text", "text": "block form intent"},
                {"type": "image", "source": {}}
            ]
        })]);
        router.maybe_inject_context(key, &mut req).await;

        let live = router.live_session_list().await;
        assert_eq!(live[0].objective.as_deref(), Some("block form intent"));
    }

    #[tokio::test]
    async fn non_project_keys_are_never_tracked() {
        let (_dir, _proj, router) = handoff_fixture();
        let mut req = req_with(vec![json!({"role": "user", "content": "hello"})]);

        router.maybe_inject_context("kk-zero-config", &mut req).await;

        assert_eq!(req.messages.len(), 1, "zero-config traffic is untouched");
        assert!(router.live_session_list().await.is_empty());
    }


    // The CLI wrapper (apps/cli/src/handoff.js) speaks to these handlers over
    // HTTP. These tests pin the exact JSON field names both sides rely on — a
    // silent rename here would break sealing with no other test noticing.

    async fn body_of(resp: Response) -> serde_json::Value {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn handoff_headers(router: &ProxyRouter) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", format!("Bearer {}", router.handoff_token).parse().unwrap());
        headers
    }

    #[tokio::test]
    async fn session_endpoints_require_the_dedicated_credential() {
        let (_dir, _project, router) = handoff_fixture();
        for credential in ["", "Bearer kk-zero-config", "Bearer wrong"] {
            let mut headers = HeaderMap::new();
            headers.insert("authorization", credential.parse().unwrap());
            let open = ProxyRouter::handle_session_open(
                State(router.clone()), headers.clone(), Json(json!({})),
            ).await;
            let seal = ProxyRouter::handle_session_seal(
                State(router.clone()), headers.clone(), Json(json!({})),
            ).await;
            let live = ProxyRouter::handle_session_live(State(router.clone()), headers).await;
            for response in [open, seal, live] {
                assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            }
        }
    }

    #[tokio::test]
    async fn session_open_endpoint_matches_the_cli_payload_shape() {
        let (_dir, _proj, router) = handoff_fixture();

        // Exactly what handoff.js posts to /session/open.
        let resp = ProxyRouter::handle_session_open(
            State(router.clone()),
            handoff_headers(&router),
            Json(json!({ "session_key": "kk-proj-prj_h1-httpopen", "harness": "claude" })),
        )
        .await;

        assert_eq!(body_of(resp).await["opened"], json!(true));
        let live = router.live_session_list().await;
        assert_eq!(live[0].harness, "claude");
    }

    #[tokio::test]
    async fn session_endpoints_reject_a_missing_session_key() {
        let (_dir, _proj, router) = handoff_fixture();

        let opened = ProxyRouter::handle_session_open(State(router.clone()), handoff_headers(&router), Json(json!({}))).await;
        assert_eq!(opened.status(), StatusCode::BAD_REQUEST);

        let sealed = ProxyRouter::handle_session_seal(State(router.clone()), handoff_headers(&router), Json(json!({}))).await;
        assert_eq!(sealed.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn session_seal_endpoint_returns_the_record_the_cli_renders() {
        let (_dir, project_dir, router) = handoff_fixture();
        let key = "kk-proj-prj_h1-httpseal";

        ProxyRouter::handle_session_open(
            State(router.clone()),
            handoff_headers(&router),
            Json(json!({ "session_key": key, "harness": "aider" })),
        )
        .await;

        let mut req = req_with(vec![json!({"role": "user", "content": "do work"})]);
        router.maybe_inject_context(key, &mut req).await;
        std::fs::write(project_dir.join("http.rs"), "fn h() {}").unwrap();
        for args in [vec!["add", "."], vec!["commit", "-q", "-m", "feat: http"]] {
            std::process::Command::new("git").args(&args).current_dir(&project_dir).output().unwrap();
        }

        let resp = ProxyRouter::handle_session_seal(
            State(router.clone()),
            handoff_headers(&router),
            Json(json!({ "session_id": router.live_session_list().await[0].id })),
        )
        .await;

        let body = body_of(resp).await;
        assert_eq!(body["sealed"], json!(true));
        // Fields handoff.js reads off the returned record.
        assert_eq!(body["handoff"]["commit_count"], 1);
        assert!(body["handoff"]["file_count"].is_number());
        assert!(body["handoff"]["turn_count"].is_number());
        assert!(body["handoff"]["has_uncommitted_work"].is_boolean());
    }

    #[tokio::test]
    async fn sealing_a_session_with_nothing_to_say_reports_sealed_false() {
        let (_dir, _proj, router) = handoff_fixture();

        let resp = ProxyRouter::handle_session_seal(
            State(router.clone()),
            handoff_headers(&router),
            Json(json!({ "session_key": "kk-proj-prj_h1-nothinghere" })),
        )
        .await;

        let body = body_of(resp).await;
        assert_eq!(body["sealed"], json!(false), "CLI relies on this to stay quiet");
    }

    #[tokio::test]
    async fn live_endpoint_exposes_the_fields_the_cli_lists() {
        let (_dir, _proj, router) = handoff_fixture();
        router.open_session("kk-proj-prj_h1-httplive", "opencode").await;

        let resp = ProxyRouter::handle_session_live(State(router.clone()), handoff_headers(&router)).await;
        let body = body_of(resp).await;

        let sessions = body["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["harness"], json!("opencode"));
        assert_eq!(sessions[0]["project_id"], json!("prj_h1"));
        assert!(sessions[0]["id"].is_string());
        for field in ["session_key", "project_path", "objective", "last_user_message"] {
            assert!(sessions[0].get(field).is_none());
        }
        assert!(sessions[0]["started_at"].is_number());
        assert!(sessions[0]["turn_count"].is_number());
    }

}

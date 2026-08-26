use crate::vault::{Vault, StoredKeyEntry};
use std::sync::Arc;
use tokio::sync::Mutex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingRule {
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSession {
    pub session_id: String,
    pub user_id: String,
}

pub struct VaultState {
    pub vault: Mutex<Vault>,
}

impl VaultState {
    pub fn new(vault: Vault) -> Self {
        Self { vault: Mutex::new(vault) }
    }
}

pub struct SystemKey(pub Arc<String>);

type SharedVault = Arc<VaultState>;

async fn check_key(provider: &str, key: &str) -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    match provider {
        "OpenAI" => {
            let resp = client.get("https://api.openai.com/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Groq" => {
            let resp = client.get("https://api.groq.com/openai/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Nvidia" => {
            let resp = client.get("https://integrate.api.nvidia.com/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "OpencodeZen" => {
            let resp = client.get("https://opencode.ai/zen/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Lumos" => {
            let resp = client.get("https://api.lumosel.vip/v1/models")
                .header("x-api-key", key)
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "TokenRouter" => {
            let resp = client.get("https://api.tokenrouter.com/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Zai" => {
            let resp = client.get("https://api.z.ai/api/paas/v4/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "ModelScope" => {
            let resp = client.get("https://api-inference.modelscope.cn/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "SiliconFlow" => {
            let resp = client.get("https://api.siliconflow.com/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Requesty" => {
            let resp = client.get("https://router.requesty.ai/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Chutes" => {
            let resp = client.get("https://llm.chutes.ai/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "OllamaCloud" => {
            let resp = client.get("https://ollama.com/v1/models")
                .header("Authorization", format!("Bearer {}", key))
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "Github" => {
            // GitHub Models now serves its catalog from models.github.ai; a
            // classic PAT authenticates with no extra scopes.
            let resp = client.get("https://models.github.ai/catalog/models")
                .header("Authorization", format!("Bearer {}", key))
                .header("Accept", "application/vnd.github+json")
                .send().await.map_err(|e| e.to_string())?;
            Ok(resp.status().is_success())
        }
        "agentrouter" => {
            let test_body = serde_json::json!({
                "model": "claude-3-5-sonnet-20241022",
                "max_tokens": 1,
                "messages": [{"role": "user", "content": "test"}]
            });
            let resp = client.post("https://agentrouter.org/v1/messages")
                .header("x-api-key", key)
                .header("Authorization", format!("Bearer {}", key))
                .header("anthropic-version", "2023-06-01")
                .header("anthropic-beta", "claude-code-20250219,interleaved-thinking-2025-05-14,effort-2025-11-24")
                .header("anthropic-dangerous-direct-browser-access", "true")
                .header("x-app", "cli")
                .header("User-Agent", "claude-cli/2.1.219 (external, sdk-cli)")
                .header("Content-Type", "application/json")
                .json(&test_body)
                .send().await;
            match resp {
                Ok(r) => {
                    let status = r.status().as_u16();
                    if status == 401 {
                        let body = r.text().await.unwrap_or_default();
                        if body.contains("无效的令牌") || body.contains("invalid_api_key") || body.contains("authentication_error") {
                            Ok(false)
                        } else if body.contains("unauthorized client detected") {
                            Ok(true)
                        } else {
                            Ok(false)
                        }
                    } else if status == 403 {
                        let body = r.text().await.unwrap_or_default();
                        if body.contains("unauthorized client detected") {
                            Ok(true)
                        } else {
                            Ok(false)
                        }
                    } else {
                        Ok(true)
                    }
                }
                Err(_) => Ok(true),
            }
        }
        _ => {
            if let Some(entry) = crate::proxy::catalog::lookup(provider) {
                if entry.format == "claude" {
                    let test_body = serde_json::json!({
                        "model": entry.models.first().map(|m| m.id.as_str()).unwrap_or("claude-3-5-sonnet-20241022"),
                        "max_tokens": 1,
                        "messages": [{"role": "user", "content": "test"}]
                    });
                    let mut req = client.post(&entry.base_url)
                        .header("x-api-key", key)
                        .header("Authorization", format!("Bearer {}", key))
                        .header("anthropic-version", "2023-06-01")
                        .header("anthropic-beta", "claude-code-20250219,interleaved-thinking-2025-05-14,effort-2025-11-24")
                        .header("anthropic-dangerous-direct-browser-access", "true")
                        .header("x-app", "cli")
                        .header("User-Agent", "claude-cli/2.1.219 (external, sdk-cli)")
                        .header("Content-Type", "application/json")
                        .json(&test_body);
                    for (k, v) in &entry.headers {
                        req = req.header(k.as_str(), v.as_str());
                    }
                    let resp = req.send().await;
                    return match resp {
                        Ok(r) => {
                            let status = r.status().as_u16();
                            if status == 401 {
                                let body = r.text().await.unwrap_or_default();
                                if body.contains("无效的令牌") || body.contains("invalid_api_key") || body.contains("authentication_error") {
                                    Ok(false)
                                } else if body.contains("unauthorized client detected") {
                                    Ok(true)
                                } else {
                                    Ok(false)
                                }
                            } else if status == 403 {
                                let body = r.text().await.unwrap_or_default();
                                if body.contains("unauthorized client detected") {
                                    Ok(true)
                                } else {
                                    Ok(false)
                                }
                            } else {
                                Ok(true)
                            }
                        }
                        Err(_) => Ok(true),
                    };
                }

                let url = crate::proxy::catalog::models_probe_url(entry);
                let (header_name, header_val) = crate::proxy::catalog::auth_header(entry, key);
                let mut req = client.get(&url)
                    .header(header_name.as_str(), header_val)
                    .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
                for (k, v) in &entry.headers {
                    req = req.header(k.as_str(), v.as_str());
                }
                let resp = req.send().await;
                return match resp {
                    Ok(r) => {
                        let status = r.status().as_u16();
                        if status == 401 || status == 403 {
                            Ok(false)
                        } else {
                            Ok(true)
                        }
                    }
                    Err(_) => Ok(true),
                };
            }
            Ok(true)
        }
    }
}

#[tauri::command]
pub async fn list_provider_catalog() -> Result<Vec<crate::proxy::catalog::CatalogEntry>, String> {
    Ok(crate::proxy::catalog::CATALOG.values().cloned().collect())
}

#[tauri::command]
pub async fn get_api_key(
    state: tauri::State<'_, SystemKey>,
) -> Result<String, String> {
    Ok(state.0.to_string())
}

#[tauri::command]
pub async fn get_routing_rules(state: tauri::State<'_, SharedVault>) -> Result<Vec<RoutingRule>, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("routing_rules.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let rules: Vec<RoutingRule> = serde_json::from_str(&content).unwrap_or_default();
        Ok(rules)
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn save_routing_rules(state: tauri::State<'_, SharedVault>, rules: Vec<RoutingRule>) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("routing_rules.json");
    let content = serde_json::to_string_pretty(&rules).map_err(|e| e.to_string())?;
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
pub struct ModelInfo {
    id: String,
    provider: String,
}

#[derive(serde::Deserialize)]
struct OpenAiModel {
    id: String,
}

#[derive(serde::Deserialize)]
struct OpenAiModelsResponse {
    data: Vec<OpenAiModel>,
}

/// Static fallback catalog, used only when a provider's live /models endpoint
/// is unreachable, errors, or returns an unparsable body — the model popup
/// should never be empty just because the network is flaky. Live results always
/// win when available, so provider catalog changes are picked up automatically.
fn static_catalog(provider: &str) -> Vec<&'static str> {
    match provider {
        "Anthropic" => vec![
            "claude-opus-4-8",
            "claude-opus-4.5",
            "claude-sonnet-4.5",
            "claude-haiku-4.5",
            "claude-3-5-sonnet-latest",
            "claude-3-5-haiku-latest",
        ],
        "Cerebras" => vec![
            "llama3.1-8b",
            "llama-3.3-70b",
        ],
        "Sambanova" => vec![
            "Meta-Llama-3.1-8B-Instruct",
            "Meta-Llama-3.1-70B-Instruct",
            "Meta-Llama-3.3-70B-Instruct",
            "Qwen2.5-72B-Instruct",
            "DeepSeek-R1-Distill-Llama-70B",
        ],
        "Cloudflare" => vec![
            "@cf/meta/llama-3.1-8b-instruct",
            "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
            "@cf/qwen/qwen1.5-14b-chat-awq",
        ],
        // models.github.ai requires publisher-prefixed IDs, unlike the legacy
        // Azure host which accepted bare names like "gpt-4o".
        "Github" => vec![
            "openai/gpt-4o",
            "openai/gpt-4o-mini",
            "openai/gpt-4.1",
            "openai/gpt-4.1-mini",
            "microsoft/Phi-3.5-mini-instruct",
            "meta/Llama-3.3-70B-Instruct",
        ],
        "Lumos" => vec![
            "claude-opus-4-8",
            "claude-opus-4.5",
            "claude-sonnet-4.5",
            "claude-sonnet-4-5-20250929",
            "claude-haiku-4.5",
            "claude-haiku-4-5-20251001",
            "gpt-5.5",
        ],
        "TokenRouter" => vec![
            "qwen/qwen3.8-max-free",
            "deepseek/deepseek-v4-pro-0813-free",
            "moonshotai/kimi-k3-free",
            "kimi-k3-free",
        ],
        // GLM Flash models are permanently free on Z.ai.
        "Zai" => vec![
            "glm-4.7-flash",
            "glm-4.5-flash",
            "glm-4.6",
            "glm-4.7",
            "glm-5.2",
        ],
        "ModelScope" => vec![
            "Qwen/Qwen3-32B",
            "Qwen/Qwen3-Coder-480B-A35B-Instruct",
            "deepseek-ai/DeepSeek-V3.2-Exp",
            "ZhipuAI/GLM-4.5",
        ],
        "SiliconFlow" => vec![
            "Qwen/Qwen3-8B",
            "deepseek-ai/DeepSeek-R1-Distill-Qwen-7B",
            "THUDM/glm-4-9b-chat",
        ],
        "Chutes" => vec![
            "deepseek-ai/DeepSeek-V3-0324",
            "deepseek-ai/DeepSeek-R1",
        ],
        _ => {
            if let Some(entry) = crate::proxy::catalog::lookup(provider) {
                entry.models.iter().map(|m| m.id.as_str()).collect()
            } else {
                vec![]
            }
        }
    }
}

#[tauri::command]
pub async fn get_available_models(state: tauri::State<'_, SharedVault>) -> Result<Vec<ModelInfo>, String> {
    let vault = state.vault.lock().await;
    let keys = vault.list_keys();
    let mut provider_keys: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    
    for k in &keys {
        if let Some(Ok(pk)) = vault.get_decrypted_key(&k.provider) {
            provider_keys.insert(k.provider.clone(), pk);
        }
    }
    // Drop the lock before making HTTP requests!
    drop(vault);
    
    let mut all_models = Vec::new();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let mut futures = Vec::new();

    for (provider, key) in provider_keys {
        // Live catalog endpoints. Previously Anthropic, Cerebras, Sambanova,
        // Cloudflare, Github, Lumos and TokenRouter were hardcoded static lists
        // that went stale as providers rotated their catalogs; now every
        // provider with an OpenAI-shaped models endpoint is fetched live and the
        // static list is only a fallback.
        let url = match provider.as_str() {
            "OpenAI" => Some("https://api.openai.com/v1/models".to_string()),
            "Groq" => Some("https://api.groq.com/openai/v1/models".to_string()),
            "OpenRouter" => Some("https://openrouter.ai/api/v1/models".to_string()),
            "Gemini" => Some("https://generativelanguage.googleapis.com/v1beta/openai/models".to_string()),
            "Mistral" => Some("https://api.mistral.ai/v1/models".to_string()),
            "xAI" => Some("https://api.x.ai/v1/models".to_string()),
            "DeepSeek" => Some("https://api.deepseek.com/models".to_string()),
            "Nvidia" => Some("https://integrate.api.nvidia.com/v1/models".to_string()),
            "OpencodeZen" => Some("https://opencode.ai/zen/v1/models".to_string()),
            "Lumos" => Some("https://api.lumosel.vip/v1/models".to_string()),
            "TokenRouter" => Some("https://api.tokenrouter.com/v1/models".to_string()),
            "Anthropic" => Some("https://api.anthropic.com/v1/models".to_string()),
            "Cerebras" => Some("https://api.cerebras.ai/v1/models".to_string()),
            "Sambanova" => Some("https://api.sambanova.ai/v1/models".to_string()),
            "Zai" => Some("https://api.z.ai/api/paas/v4/models".to_string()),
            "ModelScope" => Some("https://api-inference.modelscope.cn/v1/models".to_string()),
            "SiliconFlow" => Some("https://api.siliconflow.com/v1/models".to_string()),
            "Requesty" => Some("https://router.requesty.ai/v1/models".to_string()),
            "Chutes" => Some("https://llm.chutes.ai/v1/models".to_string()),
            "OllamaCloud" => Some("https://ollama.com/v1/models".to_string()),
            // Github's catalog endpoint returns a bare JSON array rather than
            // the OpenAI {"data": [...]} envelope, so it stays on the static
            // list until a dedicated parser is added.
            "Github" => None,
            _ => crate::proxy::catalog::lookup(&provider).map(crate::proxy::catalog::models_probe_url),
        };

        if let Some(u) = url {
            let client_clone = client.clone();
            let p_clone = provider.clone();
            let k_clone = key.clone();
            let fut = async move {
                let req = if let Some(entry) = crate::proxy::catalog::lookup(&p_clone) {
                    let (header_name, header_val) = crate::proxy::catalog::auth_header(entry, &k_clone);
                    let mut r = client_clone.get(&u).header(header_name.as_str(), header_val);
                    if entry.format == "claude" {
                        r = r.header("anthropic-version", "2023-06-01");
                    }
                    r
                } else {
                    match p_clone.as_str() {
                        "Anthropic" | "Lumos" => client_clone.get(&u)
                            .header("x-api-key", k_clone.as_str())
                            .header("anthropic-version", "2023-06-01")
                            .header("Authorization", format!("Bearer {}", k_clone)),
                        _ => client_clone.get(&u)
                            .header("Authorization", format!("Bearer {}", k_clone)),
                    }
                };
                let req = if p_clone == "OpenRouter" {
                    req.header("HTTP-Referer", "https://keyking.ledgion.in")
                       .header("X-Title", "KeyKing")
                } else {
                    req
                };
                let mut results = Vec::new();
                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        match resp.json::<OpenAiModelsResponse>().await {
                            Ok(data) => {
                                for m in data.data {
                                    results.push(ModelInfo {
                                        id: m.id,
                                        provider: p_clone.clone(),
                                    });
                                }
                            }
                            Err(e) => eprintln!("[keyking] {} /models parse failed: {}", p_clone, e),
                        }
                    }
                    Ok(resp) => eprintln!("[keyking] {} /models returned HTTP {}", p_clone, resp.status()),
                    Err(e) => eprintln!("[keyking] {} /models request failed: {}", p_clone, e),
                }
                if results.is_empty() {
                    // Live catalog failed — fall back to the static list so the
                    // popup is never empty just because the network is flaky.
                    for id in static_catalog(&p_clone) {
                        results.push(ModelInfo {
                            id: id.to_string(),
                            provider: p_clone.clone(),
                        });
                    }
                }
                results
            };
            futures.push(fut);
        } else {
            // No usable live catalog endpoint (Cloudflare, Github) — static only.
            for id in static_catalog(&provider) {
                all_models.push(ModelInfo { id: id.to_string(), provider: provider.clone() });
            }
        }
    }
    
    let results = futures::future::join_all(futures).await;
    for mut res in results {
        all_models.append(&mut res);
    }
    
    all_models.sort_by(|a, b| a.id.cmp(&b.id));
    all_models.dedup_by(|a, b| a.id == b.id && a.provider == b.provider);

    Ok(all_models)
}

#[tauri::command]
pub async fn add_key(
    state: tauri::State<'_, SharedVault>,
    provider: String,
    plaintext_key: String,
) -> Result<StoredKeyEntry, String> {
    let mut vault = state.vault.lock().await;
    let mut entry = vault.add_key(&provider, &plaintext_key).map_err(|e| e.to_string())?;
    drop(vault);

    let is_valid = check_key(&provider, &plaintext_key).await.unwrap_or(false);

    let mut vault = state.vault.lock().await;
    vault.set_key_validity(&entry.id, is_valid);
    entry.is_valid = is_valid;
    Ok(entry)
}

#[tauri::command]
pub async fn remove_key(
    state: tauri::State<'_, SharedVault>,
    id: String,
) -> Result<(), String> {
    let mut vault = state.vault.lock().await;
    vault.remove_key(&id);
    Ok(())
}

#[tauri::command]
pub async fn list_keys(
    state: tauri::State<'_, SharedVault>,
) -> Result<Vec<StoredKeyEntry>, String> {
    let vault = state.vault.lock().await;
    Ok(vault.list_keys())
}

#[tauri::command]
pub async fn validate_key(
    state: tauri::State<'_, SharedVault>,
    id: String,
) -> Result<bool, String> {
    let vault = state.vault.lock().await;
    let plaintext = vault.get_plaintext_key(&id)
        .ok_or_else(|| "Key not found".to_string())?
        .map_err(|e| e.to_string())?;
    let provider = vault.list_keys().into_iter()
        .find(|k| k.id == id)
        .map(|k| k.provider)
        .ok_or_else(|| "Key not found".to_string())?;
    drop(vault);

    let is_valid = check_key(&provider, &plaintext).await?;

    let mut vault = state.vault.lock().await;
    vault.set_key_validity(&id, is_valid);
    Ok(is_valid)
}

#[tauri::command]
pub async fn list_routing_events(
    state: tauri::State<'_, SharedVault>,
) -> Result<Vec<crate::proxy::RoutingEvent>, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("routing_log.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let logs: Vec<crate::proxy::RoutingEvent> = serde_json::from_str(&content).unwrap_or_default();
        Ok(logs)
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn clear_routing_events(
    state: tauri::State<'_, SharedVault>,
) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("routing_log.json");
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
pub async fn export_vault(
    state: tauri::State<'_, SharedVault>,
    passphrase: String,
) -> Result<String, String> {
    use aes_gcm::aead::{Aead, KeyInit, OsRng};
    use aes_gcm::aead::rand_core::RngCore;
    use aes_gcm::{Aes256Gcm, Key, Nonce};
    use base64::Engine;
    use pbkdf2::pbkdf2_hmac;
    use sha2::Sha256;

    let vault = state.vault.lock().await;
    let entries = vault.list_keys();

    // Build the JSON array of {provider, key} objects
    let mut key_objects: Vec<serde_json::Value> = Vec::new();
    for entry in &entries {
        let plaintext = vault
            .get_plaintext_key(&entry.id)
            .ok_or_else(|| format!("Key {} not found", entry.id))?
            .map_err(|e| e.to_string())?;
        key_objects.push(serde_json::json!({
            "provider": entry.provider,
            "key": plaintext
        }));
    }
    drop(vault);

    let json_payload = serde_json::to_string(&key_objects)
        .map_err(|e| e.to_string())?;

    // Generate 32-byte random salt
    let mut salt = [0u8; 32];
    OsRng.fill_bytes(&mut salt);

    // Derive 32-byte key from passphrase using PBKDF2-HMAC-SHA256
    let mut derived_key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, 100_000, &mut derived_key);

    // Generate 12-byte random nonce
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);

    // Encrypt the payload with AES-256-GCM (ciphertext includes the auth tag).
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&derived_key));
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, json_payload.as_bytes())
        .map_err(|e| format!("Vault encryption failed: {}", e))?;

    // Wire format: salt[32] + nonce[12] + ciphertext_with_tag
    let mut wire = Vec::with_capacity(32 + 12 + ciphertext.len());
    wire.extend_from_slice(&salt);
    wire.extend_from_slice(&nonce_bytes);
    wire.extend_from_slice(&ciphertext);

    let b64 = base64::engine::general_purpose::STANDARD.encode(&wire);
    Ok(format!("KK_VAULT_{}", b64))
}

#[tauri::command]
pub fn open_browser(url: String) {
    #[cfg(target_os = "windows")]
    std::process::Command::new("cmd").args(["/C", "start", &url]).spawn().ok();

    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(&url).spawn().ok();

    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(&url).spawn().ok();
}

#[tauri::command]
pub async fn save_session(state: tauri::State<'_, SharedVault>, session: AuthSession) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("auth_session.json");
    let content = serde_json::to_string(&session).map_err(|e| e.to_string())?;
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_session(state: tauri::State<'_, SharedVault>) -> Result<Option<AuthSession>, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("auth_session.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let session: AuthSession = serde_json::from_str(&content).map_err(|e| e.to_string())?;
        Ok(Some(session))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn clear_session(state: tauri::State<'_, SharedVault>) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("auth_session.json");
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
pub async fn update_lease(state: tauri::State<'_, SharedVault>) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("offline_lease.json");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let content = serde_json::json!({ "last_verified_online": now });
    std::fs::write(&path, content.to_string()).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn check_lease(state: tauri::State<'_, SharedVault>) -> Result<bool, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("offline_lease.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
            if let Some(last) = json.get("last_verified_online").and_then(|v| v.as_u64()) {
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
                // 7 days = 7 * 24 * 60 * 60 = 604800 seconds
                return Ok(now - last <= 604800);
            }
        }
        // Lease file exists but is corrupt — allow through
        return Ok(true);
    }
    // No lease file = fresh install, never been online-verified yet.
    // Allow through so the user can sign in for the first time.
    Ok(true)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    pub tech_stack: String,
    pub default_harness: String,
    pub preferred_model: String,
    pub active_goal: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectArtifactRecord {
    pub id: String,
    pub project_id: String,
    pub artifact_type: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub distilled_content: Option<String>,
    #[serde(default)]
    pub priority: Option<String>, // "HIGH", "MEDIUM", "LOW"
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub bloat_reduction_pct: Option<u32>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedProjectContext {
    pub project_id: String,
    pub name: String,
    pub path: String,
    pub tech_stack: String,
    pub git_branch: String,
    pub file_tree: Vec<String>,
    pub git_status: String,
    pub synthesized_markdown: String,
    pub priming_prompt: String,
}

#[tauri::command]
pub async fn list_projects(state: tauri::State<'_, SharedVault>) -> Result<Vec<ProjectRecord>, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("projects.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let projects: Vec<ProjectRecord> = serde_json::from_str(&content).unwrap_or_default();
        Ok(projects)
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn save_project(state: tauri::State<'_, SharedVault>, project: ProjectRecord) -> Result<ProjectRecord, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("projects.json");
    let mut projects: Vec<ProjectRecord> = if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        serde_json::from_str(&content).unwrap_or_default()
    } else {
        vec![]
    };

    let mut updated = project.clone();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    updated.updated_at = now;
    if updated.created_at == 0 {
        updated.created_at = now;
    }
    if updated.id.is_empty() {
        updated.id = uuid::Uuid::new_v4().to_string();
    }

    if let Some(pos) = projects.iter().position(|p| p.id == updated.id || p.path == updated.path) {
        projects[pos] = updated.clone();
    } else {
        projects.push(updated.clone());
    }

    std::fs::write(&path, serde_json::to_string_pretty(&projects).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub async fn delete_project(state: tauri::State<'_, SharedVault>, id: String) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("projects.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let mut projects: Vec<ProjectRecord> = serde_json::from_str(&content).unwrap_or_default();
        projects.retain(|p| p.id != id);
        let _ = std::fs::write(&path, serde_json::to_string_pretty(&projects).unwrap_or_default());
    }
    Ok(())
}

#[tauri::command]
pub async fn list_project_artifacts(state: tauri::State<'_, SharedVault>, project_id: String) -> Result<Vec<ProjectArtifactRecord>, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("artifacts.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let artifacts: Vec<ProjectArtifactRecord> = serde_json::from_str(&content).unwrap_or_default();
        Ok(artifacts.into_iter().filter(|a| a.project_id == project_id).collect())
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn save_project_artifact(state: tauri::State<'_, SharedVault>, artifact: ProjectArtifactRecord) -> Result<ProjectArtifactRecord, String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("artifacts.json");
    let mut artifacts: Vec<ProjectArtifactRecord> = if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        serde_json::from_str(&content).unwrap_or_default()
    } else {
        vec![]
    };

    let mut updated = artifact.clone();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    updated.updated_at = now;
    if updated.created_at == 0 {
        updated.created_at = now;
    }
    if updated.id.is_empty() {
        updated.id = uuid::Uuid::new_v4().to_string();
    }

    if let Some(pos) = artifacts.iter().position(|a| a.id == updated.id) {
        artifacts[pos] = updated.clone();
    } else {
        artifacts.push(updated.clone());
    }

    std::fs::write(&path, serde_json::to_string_pretty(&artifacts).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub async fn delete_project_artifact(state: tauri::State<'_, SharedVault>, id: String) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("artifacts.json");
    if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let mut artifacts: Vec<ProjectArtifactRecord> = serde_json::from_str(&content).unwrap_or_default();
        artifacts.retain(|a| a.id != id);
        let _ = std::fs::write(&path, serde_json::to_string_pretty(&artifacts).unwrap_or_default());
    }
    Ok(())
}

#[tauri::command]
pub async fn scan_project_context(state: tauri::State<'_, SharedVault>, project_id: String, project_path: String) -> Result<ScannedProjectContext, String> {
    let p_path = std::path::Path::new(&project_path);
    if !p_path.exists() {
        return Err(format!("Directory does not exist: {}", project_path));
    }

    let mut tech_stack = Vec::new();
    if p_path.join("package.json").exists() {
        tech_stack.push("Node.js / TypeScript");
    }
    if p_path.join("Cargo.toml").exists() {
        tech_stack.push("Rust / Cargo");
    }
    if p_path.join("pyproject.toml").exists() || p_path.join("requirements.txt").exists() {
        tech_stack.push("Python");
    }
    if p_path.join("go.mod").exists() {
        tech_stack.push("Go");
    }
    let detected_stack = if tech_stack.is_empty() {
        "General Codebase".to_string()
    } else {
        tech_stack.join(", ")
    };

    let name = p_path.file_name().and_then(|n| n.to_str()).unwrap_or("project").to_string();

    let mut file_tree = Vec::new();
    let ignored = ["node_modules", ".git", "target", "dist", ".next", ".turbo", ".cache", "build"];
    if let Ok(entries) = std::fs::read_dir(p_path) {
        for entry in entries.flatten() {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if ignored.contains(&file_name.as_str()) || file_name.starts_with('.') {
                continue;
            }
            if entry.path().is_dir() {
                file_tree.push(format!("📁 {}/", file_name));
            } else {
                file_tree.push(format!("📄 {}", file_name));
            }
        }
    }

    let branch_output = std::process::Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(p_path)
        .output()
        .ok();
    let git_branch = branch_output
        .and_then(|o| if o.status.success() { String::from_utf8(o.stdout).ok() } else { None })
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "main".to_string());

    let status_output = std::process::Command::new("git")
        .args(["status", "--short"])
        .current_dir(p_path)
        .output()
        .ok();
    let git_status = status_output
        .and_then(|o| if o.status.success() { String::from_utf8(o.stdout).ok() } else { None })
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "Clean working tree".to_string());

    let vault = state.vault.lock().await;
    let artifacts_path = vault.data_dir.join("artifacts.json");
    let mut artifacts_summary = String::from("No persistent artifacts.");
    if artifacts_path.exists() {
        let content = std::fs::read_to_string(&artifacts_path).unwrap_or_default();
        if let Ok(artifacts) = serde_json::from_str::<Vec<ProjectArtifactRecord>>(&content) {
            let mut project_arts: Vec<_> = artifacts.into_iter().filter(|a| a.project_id == project_id).collect();
            // Sort: HIGH priority first, then MEDIUM, then LOW
            project_arts.sort_by(|a, b| {
                let rank = |p: &Option<String>| match p.as_deref() {
                    Some("HIGH") => 0,
                    Some("MEDIUM") => 1,
                    Some("LOW") => 2,
                    _ => 1,
                };
                rank(&a.priority).cmp(&rank(&b.priority))
            });

            if !project_arts.is_empty() {
                artifacts_summary = project_arts
                    .iter()
                    .map(|a| {
                        let pri = a.priority.as_deref().unwrap_or("HIGH");
                        let red = a.bloat_reduction_pct.map(|r| format!(" (-{}% bloat)", r)).unwrap_or_default();
                        let body = a.distilled_content.as_deref().unwrap_or(&a.content);
                        let snippet = if body.len() > 180 {
                            format!("{}...", &body[..180])
                        } else {
                            body.to_string()
                        };
                        format!("### 📄 {} [{} PRIORITY{}]\n{}\n", a.title, pri, red, snippet)
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
            }
        }
    }

    let synthesized_markdown = format!(
        "# 👑 KeyKing Context: {}\n\n> **Stack**: {}\n> **Workspace**: `{}`\n> **Branch**: `{}`\n> **Gateway**: `http://127.0.0.1:8787` (255+ Providers Ready)\n\n## 📂 Codebase Layout\n```\n{}\n```\n\n## 🌿 Git Changes\n```\n{}\n```\n\n## 📜 Stored Artifacts (AI Prioritized & Debloated)\n{}\n",
        name,
        detected_stack,
        project_path,
        git_branch,
        file_tree.join("\n"),
        git_status,
        artifacts_summary
    );

    let priming_prompt = format!(
        "[KEYKING WORKSPACE CONTEXT LOADED]\nProject: {} ({})\nGateway: http://127.0.0.1:8787\nBranch: {}\n\nReady to assist with project tasks.",
        name,
        detected_stack,
        git_branch
    );

    Ok(ScannedProjectContext {
        project_id,
        name,
        path: project_path,
        tech_stack: detected_stack,
        git_branch,
        file_tree,
        git_status,
        synthesized_markdown,
        priming_prompt,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactReviewResult {
    pub priority: String, // "HIGH", "MEDIUM", "LOW"
    pub distilled_content: String,
    pub key_decisions: Vec<String>,
    pub tags: Vec<String>,
    pub original_tokens: usize,
    pub distilled_tokens: usize,
    pub bloat_reduction_pct: u32,
    pub rationale: String,
}

fn run_heuristic_distillation(title: &str, content: &str) -> ArtifactReviewResult {
    let lower_title = title.to_lowercase();
    let lower_content = content.to_lowercase();
    let est_orig_tokens = (content.len() / 4).max(1);

    let priority = if lower_title.contains("adr") || lower_title.contains("architecture") || lower_title.contains("spec") || lower_title.contains("schema") || lower_title.contains("contract") || lower_content.contains("invariants") || lower_content.contains("api endpoints") {
        "HIGH".to_string()
    } else if lower_title.contains("plan") || lower_title.contains("todo") || lower_title.contains("guide") || lower_title.contains("workflow") {
        "MEDIUM".to_string()
    } else {
        "LOW".to_string()
    };

    let mut distilled_lines = Vec::new();
    let mut key_decisions = Vec::new();
    let mut tags = Vec::new();

    if priority == "HIGH" {
        tags.push("#Architecture".to_string());
        tags.push("#CoreSpec".to_string());
    } else if priority == "MEDIUM" {
        tags.push("#SprintPlan".to_string());
        tags.push("#Workflow".to_string());
    } else {
        tags.push("#Notes".to_string());
    }

    let mut in_code_block = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_code_block = !in_code_block;
            distilled_lines.push(line.to_string());
            continue;
        }
        if in_code_block {
            distilled_lines.push(line.to_string());
            continue;
        }
        if trimmed.starts_with('#') || trimmed.starts_with('-') || trimmed.starts_with('*') || trimmed.starts_with('>') || trimmed.contains(':') {
            if trimmed.to_lowercase().contains("decision") || trimmed.to_lowercase().contains("require") || trimmed.to_lowercase().contains("must") || trimmed.to_lowercase().contains("goal") {
                if key_decisions.len() < 3 {
                    key_decisions.push(trimmed.trim_start_matches(|c| c == '#' || c == '-' || c == '*' || c == ' ').to_string());
                }
            }
            distilled_lines.push(line.to_string());
        }
    }

    let mut distilled_content = distilled_lines.join("\n");
    if distilled_content.trim().is_empty() {
        distilled_content = content.to_string();
    }

    let dist_tokens = (distilled_content.len() / 4).max(1);
    let reduction = if est_orig_tokens > dist_tokens {
        (((est_orig_tokens - dist_tokens) as f64 / est_orig_tokens as f64) * 100.0) as u32
    } else {
        0
    };

    let rationale = format!("Debloated based on content density ({})", priority);

    ArtifactReviewResult {
        priority,
        distilled_content,
        key_decisions,
        tags,
        original_tokens: est_orig_tokens,
        distilled_tokens: dist_tokens,
        bloat_reduction_pct: reduction,
        rationale,
    }
}

#[tauri::command]
pub async fn ai_review_and_distill_artifact(
    title: String,
    content: String,
    tech_stack: Option<String>,
    active_goal: Option<String>,
) -> Result<ArtifactReviewResult, String> {
    let original_len = content.len();
    let est_orig_tokens = (original_len / 4).max(1);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;

    let prompt = format!(
        "You are KeyKing's Zero-Bloat Context Distillation Engine.\nAnalyze the following project artifact:\n- Title: {}\n- Project Stack: {}\n- Active Goal: {}\n\nTASK:\n1. Assign priority: 'HIGH' (Architecture, API contracts, DB schemas, constraints), 'MEDIUM' (Plans, workflows), 'LOW' (Verbose logs, marketing, raw dumps).\n2. Distill the content to remove ALL bloat/fluff while preserving all technical invariants, interfaces, and rules in dense Markdown.\n3. Extract 2-3 key decisions.\n4. Extract 2-3 tags.\n\nOutput valid JSON only:\n{{\n  \"priority\": \"HIGH\" | \"MEDIUM\" | \"LOW\",\n  \"distilled_content\": \"...\",\n  \"key_decisions\": [\"...\"],\n  \"tags\": [\"#Tag1\", \"#Tag2\"],\n  \"rationale\": \"...\"\n}}\n\nDOCUMENT:\n{}",
        title,
        tech_stack.unwrap_or_else(|| "General".to_string()),
        active_goal.unwrap_or_else(|| "General development".to_string()),
        content
    );

    let body = serde_json::json!({
        "model": "gpt-4o",
        "messages": [
            { "role": "system", "content": "You are a developer context debloater. Return JSON only without backticks." },
            { "role": "user", "content": prompt }
        ],
        "temperature": 0.1
    });

    let res = client
        .post("http://127.0.0.1:8787/v1/chat/completions")
        .header("Authorization", "Bearer kk-zero-config")
        .json(&body)
        .send()
        .await;

    if let Ok(resp) = res {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(msg_content) = json["choices"][0]["message"]["content"].as_str() {
                    let clean = msg_content.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(clean) {
                        let priority = parsed["priority"].as_str().unwrap_or("HIGH").to_uppercase();
                        let valid_priority = if ["HIGH", "MEDIUM", "LOW"].contains(&priority.as_str()) {
                            priority
                        } else {
                            "HIGH".to_string()
                        };
                        let distilled = parsed["distilled_content"].as_str().unwrap_or(&content).to_string();
                        let decisions = parsed["key_decisions"]
                            .as_array()
                            .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                            .unwrap_or_default();
                        let tags = parsed["tags"]
                            .as_array()
                            .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                            .unwrap_or_default();
                        let rationale = parsed["rationale"].as_str().unwrap_or("AI Distilled").to_string();

                        let dist_tokens = (distilled.len() / 4).max(1);
                        let reduction = if est_orig_tokens > dist_tokens {
                            (((est_orig_tokens - dist_tokens) as f64 / est_orig_tokens as f64) * 100.0) as u32
                        } else {
                            0
                        };

                        return Ok(ArtifactReviewResult {
                            priority: valid_priority,
                            distilled_content: distilled,
                            key_decisions: decisions,
                            tags,
                            original_tokens: est_orig_tokens,
                            distilled_tokens: dist_tokens,
                            bloat_reduction_pct: reduction,
                            rationale,
                        });
                    }
                }
            }
        }
    }

    Ok(run_heuristic_distillation(&title, &content))
}

#[tauri::command]
pub async fn pick_folder() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            let output = std::process::Command::new("osascript")
                .args(["-e", "POSIX path of (choose folder with prompt \"Select Project Directory\")"])
                .output();
            if let Ok(out) = output {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !path.is_empty() {
                        return Ok(Some(path));
                    }
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            let script = r#"
                Add-Type -AssemblyName System.Windows.Forms
                $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
                $dialog.Description = "Select Project Directory"
                if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
                    Write-Output $dialog.SelectedPath
                }
            "#;
            let output = std::process::Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .output();
            if let Ok(out) = output {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !path.is_empty() {
                        return Ok(Some(path));
                    }
                }
            }
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            // Linux: Try zenity, then kdialog
            let zenity_output = std::process::Command::new("zenity")
                .args(["--file-selection", "--directory", "--title=Select Project Directory"])
                .output();
            if let Ok(out) = zenity_output {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !path.is_empty() {
                        return Ok(Some(path));
                    }
                }
            }

            let kdialog_output = std::process::Command::new("kdialog")
                .args(["--getexistingdirectory", "."])
                .output();
            if let Ok(out) = kdialog_output {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !path.is_empty() {
                        return Ok(Some(path));
                    }
                }
            }
        }

        Ok(None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DerivedCodebaseContextResult {
    pub artifacts_created: Vec<ProjectArtifactRecord>,
    pub analyzed_files_count: usize,
    pub architecture_summary: String,
    pub detected_frameworks: Vec<String>,
}

#[tauri::command]
pub async fn derive_codebase_context(
    state: tauri::State<'_, SharedVault>,
    project_id: String,
    project_path: String,
) -> Result<DerivedCodebaseContextResult, String> {
    let p_path = std::path::Path::new(&project_path);
    if !p_path.exists() {
        return Err(format!("Directory does not exist: {}", project_path));
    }

    let mut high_signal_files: Vec<(String, String)> = Vec::new();
    let ignored_dirs = [
        "node_modules", ".git", "target", "dist", ".next", ".turbo",
        ".cache", "build", ".venv", "venv", "coverage", "__pycache__",
        "tmp", "vendor", "bin", "obj"
    ];

    let mut scanned_count = 0;
    fn collect_code_signals(
        dir: &std::path::Path,
        root: &std::path::Path,
        depth: usize,
        out: &mut Vec<(String, String)>,
        scanned: &mut usize,
        ignored: &[&str],
    ) {
        if depth > 4 || out.len() >= 25 {
            return;
        }
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let file_name = entry.file_name().to_string_lossy().to_string();

                if file_name.starts_with('.') || ignored.contains(&file_name.as_str()) {
                    continue;
                }

                if path.is_dir() {
                    collect_code_signals(&path, root, depth + 1, out, scanned, ignored);
                } else if path.is_file() {
                    *scanned += 1;
                    let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().to_string();
                    let lower = rel.to_lowercase();

                    let is_high_signal = lower.ends_with("package.json")
                        || lower.ends_with("cargo.toml")
                        || lower.ends_with("pyproject.toml")
                        || lower.ends_with("go.mod")
                        || lower.ends_with("schema.prisma")
                        || lower.ends_with(".sql")
                        || lower.contains("routes")
                        || lower.contains("models")
                        || lower.contains("entities")
                        || lower.contains("schema")
                        || lower.contains("types")
                        || lower.contains("interface")
                        || lower.ends_with("main.rs")
                        || lower.ends_with("server.ts")
                        || lower.ends_with("app.tsx")
                        || lower.ends_with("app.py");

                    if is_high_signal {
                        if let Ok(content) = std::fs::read_to_string(&path) {
                            let truncated = if content.len() > 1200 {
                                format!("{}\n...[truncated]", &content[..1200])
                            } else {
                                content
                            };
                            out.push((rel, truncated));
                        }
                    }
                }
            }
        }
    }

    collect_code_signals(p_path, p_path, 0, &mut high_signal_files, &mut scanned_count, &ignored_dirs);

    let mut code_digest = String::new();
    let mut frameworks = Vec::new();

    for (file, snippet) in &high_signal_files {
        code_digest.push_str(&format!("\n--- FILE: {} ---\n{}\n", file, snippet));
        if file.contains("package.json") && !frameworks.iter().any(|f: &String| f == "Node.js") { frameworks.push("Node.js".to_string()); }
        if file.contains("Cargo.toml") && !frameworks.iter().any(|f: &String| f == "Rust") { frameworks.push("Rust".to_string()); }
        if file.contains("pyproject.toml") && !frameworks.iter().any(|f: &String| f == "Python") { frameworks.push("Python".to_string()); }
        if file.contains("go.mod") && !frameworks.iter().any(|f: &String| f == "Go") { frameworks.push("Go".to_string()); }
    }

    let project_name = p_path.file_name().and_then(|n| n.to_str()).unwrap_or("Project").to_string();

    let prompt = format!(
        "You are KeyKing's Senior Lead Software Architect.\nI am registering a raw codebase called '{}' with zero documentation.\nHere are the key structural configuration and source code files discovered:\n\n{}\n\nTASK:\nDerive 3 distinct, high-density, zero-bloat architectural artifacts in valid JSON:\n1. 'architecture': System Architecture Blueprint (Tech stack, directory conventions, state management, core flow)\n2. 'models': Core Data Models & Schemas (Database structures, key types, entities)\n3. 'apis': API Endpoints & Service Surface (Routes, endpoints, RPC/IPC commands)\n\nOutput JSON only in this exact format:\n{{\n  \"architecture_title\": \"Architecture & System Blueprint\",\n  \"architecture_content\": \"# System Architecture\\n...\",\n  \"models_title\": \"Data Models & Schemas\",\n  \"models_content\": \"# Core Data Models\\n...\",\n  \"apis_title\": \"API Surface & Service Boundaries\",\n  \"apis_content\": \"# API & Service Map\\n...\",\n  \"summary\": \"1-sentence summary of codebase architecture\"\n}}",
        project_name,
        code_digest
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": "gpt-4o",
        "messages": [
            { "role": "system", "content": "You are a senior codebase reverse-engineering assistant. Output valid JSON only without markdown code fences." },
            { "role": "user", "content": prompt }
        ],
        "temperature": 0.1
    });

    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let mut created_artifacts = Vec::new();
    let mut arch_summary = format!("Codebase structure analyzed across {} files.", scanned_count);

    let ai_response = client
        .post("http://127.0.0.1:8787/v1/chat/completions")
        .header("Authorization", "Bearer kk-zero-config")
        .json(&body)
        .send()
        .await;

    let mut generated_items = Vec::new();

    if let Ok(resp) = ai_response {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(msg) = json["choices"][0]["message"]["content"].as_str() {
                    let clean = msg.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(clean) {
                        if let Some(s) = parsed["summary"].as_str() {
                            arch_summary = s.to_string();
                        }
                        if let (Some(t), Some(c)) = (parsed["architecture_title"].as_str(), parsed["architecture_content"].as_str()) {
                            generated_items.push((t.to_string(), c.to_string(), "architecture", vec!["#Architecture".to_string(), "#AI-Derived".to_string()]));
                        }
                        if let (Some(t), Some(c)) = (parsed["models_title"].as_str(), parsed["models_content"].as_str()) {
                            generated_items.push((t.to_string(), c.to_string(), "spec", vec!["#Schema".to_string(), "#DataModel".to_string(), "#AI-Derived".to_string()]));
                        }
                        if let (Some(t), Some(c)) = (parsed["apis_title"].as_str(), parsed["apis_content"].as_str()) {
                            generated_items.push((t.to_string(), c.to_string(), "spec", vec!["#API".to_string(), "#Endpoints".to_string(), "#AI-Derived".to_string()]));
                        }
                    }
                }
            }
        }
    }

    if generated_items.is_empty() {
        let frameworks_str = if frameworks.is_empty() {
            "General Codebase".to_string()
        } else {
            frameworks.join(", ")
        };
        let arch_content = format!(
            "# 🧠 System Architecture Blueprint: {}\n\n- **Project Path**: `{}`\n- **Analyzed Key Files**: {}\n- **Primary Frameworks**: {}\n\n## 📂 Key Source Map\n{}\n\n## ⚡ Zero-Footprint Guidelines\n- Local Proxy at `http://127.0.0.1:8787` handles all AI agent routing.\n- Context is maintained centrally in user app data.",
            project_name,
            project_path,
            high_signal_files.len(),
            frameworks_str,
            high_signal_files.iter().map(|(f, _)| format!("- `{}`", f)).collect::<Vec<_>>().join("\n")
        );
        generated_items.push(("🧠 AI Derived: System Architecture".to_string(), arch_content, "architecture", vec!["#Architecture".to_string(), "#AI-Derived".to_string()]));

        if !high_signal_files.is_empty() {
            let files_summary = high_signal_files.iter().take(6).map(|(f, s)| format!("### 📄 `{}`\n```\n{}\n```\n", f, s)).collect::<Vec<_>>().join("\n");
            generated_items.push(("📊 AI Derived: Key Source Contracts & Schemas".to_string(), files_summary, "spec", vec!["#Schema".to_string(), "#AI-Derived".to_string()]));
        }
    }

    let vault = state.vault.lock().await;
    let path = vault.data_dir.join("artifacts.json");
    let mut all_artifacts: Vec<ProjectArtifactRecord> = if path.exists() {
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        serde_json::from_str::<Vec<ProjectArtifactRecord>>(&content).unwrap_or_default()
    } else {
        vec![]
    };

    for (title, content, art_type, tags) in generated_items {
        let record = ProjectArtifactRecord {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: project_id.clone(),
            artifact_type: art_type.to_string(),
            title,
            content: content.clone(),
            distilled_content: Some(content),
            priority: Some("HIGH".to_string()),
            tags: Some(tags),
            bloat_reduction_pct: Some(0),
            created_at: now,
            updated_at: now,
        };
        all_artifacts.push(record.clone());
        created_artifacts.push(record);
    }

    let _ = std::fs::write(&path, serde_json::to_string_pretty(&all_artifacts).unwrap_or_default());

    Ok(DerivedCodebaseContextResult {
        artifacts_created: created_artifacts,
        analyzed_files_count: high_signal_files.len(),
        architecture_summary: arch_summary,
        detected_frameworks: frameworks,
    })
}

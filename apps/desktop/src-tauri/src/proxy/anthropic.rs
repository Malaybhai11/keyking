use axum::response::sse::{Event, Sse};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    response::Response,
};
use futures::stream::StreamExt;
use serde_json::json;
use std::sync::Arc;

use crate::proxy::{NormalizedRequest, router::ProxyRouter};

/// Anthropic `tool_result.content` is either a plain string or an array of
/// content blocks. Claude Code sends the array form, so reading it with
/// `as_str()` alone silently turned every tool result into an empty string and
/// the model never saw what the tool returned.
fn stringify_tool_result_content(content: Option<&serde_json::Value>) -> String {
    match content {
        None | Some(serde_json::Value::Null) => String::new(),
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Array(blocks)) => {
            let mut out = String::new();
            for block in blocks {
                if block.get("type").and_then(|t| t.as_str()) == Some("text") {
                    if let Some(text) = block.get("text").and_then(|t| t.as_str()) {
                        out.push_str(text);
                    }
                } else {
                    // Images and other non-text results have no OpenAI
                    // tool-message equivalent. Keep the raw JSON so the model
                    // still sees that something came back.
                    out.push_str(&block.to_string());
                }
            }
            out
        }
        Some(other) => other.to_string(),
    }
}

/// Thinking-capable providers expect reasoning history on tool-call turns or on the most recent
/// assistant turn. Non-tool assistant turns can have reasoning dropped from earlier turns,
/// but tool-call turns MUST retain reasoning_content or providers like TokenRouter / Moonshot / DeepSeek
/// reject the payload with HTTP 400 ("messages[i].reasoning_content is required for thinking tool-call history").
fn retain_latest_reasoning_only(messages: &mut [serde_json::Value]) {
    let latest = messages
        .iter()
        .rposition(|message| message.get("reasoning_content").is_some());

    for (index, message) in messages.iter_mut().enumerate() {
        let has_tool_calls = message
            .get("tool_calls")
            .and_then(|tc| tc.as_array())
            .map_or(false, |a| !a.is_empty());
        if index == latest.unwrap_or(usize::MAX) || has_tool_calls {
            continue;
        }
        if let Some(object) = message.as_object_mut() {
            object.remove("reasoning_content");
        }
    }
}

fn openai_tool_id(id: &str) -> &str {
    match id.strip_prefix("toolu_") {
        Some(openai_id) if openai_id.starts_with("call_") => openai_id,
        _ => id,
    }
}

/// Converts Anthropic message content blocks into OpenAI-compatible chat
/// messages. Thinking-capable providers require their reasoning from an
/// assistant tool-call turn to be included when its tool result is submitted.
/// Keep that data as `reasoning_content` instead of treating it as display-only
/// Anthropic content.
fn translate_anthropic_messages(msgs: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut messages = Vec::new();

    for msg in msgs {
        let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("user");
        if let Some(content_arr) = msg.get("content").and_then(|c| c.as_array()) {
            let mut text_content = String::new();
            let mut reasoning_parts: Vec<String> = Vec::new();
            let mut tool_calls = Vec::new();
            let mut is_tool_result = false;

            for item in content_arr {
                let ctype = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
                if ctype == "text" {
                    if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
                        text_content.push_str(t);
                    }
                } else if ctype == "thinking" {
                    if let Some(t) = item.get("thinking").and_then(|t| t.as_str()) {
                        if !t.is_empty() {
                            reasoning_parts.push(t.to_string());
                        }
                    }
                } else if ctype == "redacted_thinking" {
                    // Encrypted provider-owned payload with no OpenAI equivalent.
                    // Dropping it is safe: the native Anthropic route rebuilds its
                    // own blocks from text/tool_calls and never reads this field,
                    // so no unsigned thinking is ever forwarded upstream.
                } else if ctype == "tool_use" {
                    let id = item.get("id").and_then(|i| i.as_str()).unwrap_or("");
                    let id = openai_tool_id(id);
                    let name = item.get("name").cloned().unwrap_or_default();
                    let input = item.get("input").cloned().unwrap_or(json!({}));
                    tool_calls.push(json!({
                        "id": id,
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": input.to_string()
                        }
                    }));
                } else if ctype == "tool_result" {
                    is_tool_result = true;
                    let tool_use_id = item.get("tool_use_id").and_then(|t| t.as_str()).unwrap_or("");
                    let tool_use_id = openai_tool_id(tool_use_id);
                    let content = stringify_tool_result_content(item.get("content"));
                    messages.push(json!({
                        "role": "tool",
                        "tool_call_id": tool_use_id,
                        "content": content
                    }));
                }
            }

            if is_tool_result {
                continue;
            }

            // An assistant turn that is only a tool call has no text. The OpenAI
            // schema wants null there, and strict upstreams reject "".
            let mut final_msg = if role == "assistant" && text_content.is_empty() && !tool_calls.is_empty() {
                json!({
                    "role": role,
                    "content": serde_json::Value::Null
                })
            } else {
                json!({
                    "role": role,
                    "content": text_content
                })
            };

            if role == "assistant" && !reasoning_parts.is_empty() {
                final_msg.as_object_mut().unwrap().insert(
                    "reasoning_content".to_string(),
                    serde_json::Value::String(reasoning_parts.join("\n\n")),
                );
            } else if role == "assistant" && !tool_calls.is_empty() {
                final_msg.as_object_mut().unwrap().insert(
                    "reasoning_content".to_string(),
                    serde_json::Value::String(String::new()),
                );
            }
            if !tool_calls.is_empty() {
                final_msg.as_object_mut().unwrap().insert("tool_calls".to_string(), serde_json::Value::Array(tool_calls));
            }
            messages.push(final_msg);
        } else if let Some(content_str) = msg.get("content").and_then(|c| c.as_str()) {
            messages.push(json!({
                "role": role,
                "content": content_str
            }));
        }
    }

    retain_latest_reasoning_only(&mut messages);

    messages
}

pub async fn handle_anthropic_messages(
    State(router): State<Arc<ProxyRouter>>,
    headers: HeaderMap,
    req_body: axum::extract::Json<serde_json::Value>,
) -> Response {
    let client_key = headers
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .or_else(|| {
            headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .and_then(|a| a.strip_prefix("Bearer "))
        })
        .unwrap_or("");

    if !router.is_authorized_key(client_key) {
        return (
            StatusCode::UNAUTHORIZED,
            axum::Json(json!({
                "type": "error",
                "error": {
                    "type": "authentication_error",
                    "message": "Invalid or missing API key. Use KeyKing system key or kk-zero-config."
                }
            })),
        )
            .into_response();
    }

    let raw = req_body.0;
    
    let mut messages: Vec<serde_json::Value> = Vec::new();
    
    if let Some(system) = raw.get("system") {
        if let Some(s) = system.as_str() {
            messages.push(json!({"role": "system", "content": s}));
        } else if let Some(arr) = system.as_array() {
            let mut text = String::new();
            for item in arr {
                if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                    if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
                        text.push_str(t);
                    }
                }
            }
            if !text.is_empty() {
                messages.push(json!({"role": "system", "content": text}));
            }
        }
    }
    
    if let Some(msgs) = raw.get("messages").and_then(|m| m.as_array()) {
        messages.extend(translate_anthropic_messages(msgs));
    }
    
    let original_model = raw.get("model").and_then(|m| m.as_str()).unwrap_or("claude-3-7-sonnet-20250219").to_string();
    let target_model = if original_model.starts_with("claude-") {
        "gpt-4o"
    } else {
        &original_model
    };

    let stream = raw.get("stream").and_then(|s| s.as_bool()).unwrap_or(false);
    
    let mut normalized = NormalizedRequest {
        model: target_model.to_string(),
        messages,
        temperature: raw.get("temperature").and_then(|t| t.as_f64()).map(|f| f as f32),
        max_tokens: raw.get("max_tokens").and_then(|t| t.as_u64()).map(|u| u as u32),
        stream: Some(stream),
        top_p: raw.get("top_p").and_then(|t| t.as_f64()).map(|f| f as f32),
        frequency_penalty: None,
        presence_penalty: None,
        extra: std::collections::HashMap::new(),
    };

    router.maybe_inject_context(client_key, &mut normalized).await;
    
    if let Some(tools) = raw.get("tools").and_then(|t| t.as_array()) {
        let mut mapped_tools = Vec::new();
        for tool in tools {
            let name = tool.get("name").cloned().unwrap_or_default();
            let description = tool.get("description").cloned().unwrap_or_default();
            let mut input_schema = tool.get("input_schema").cloned().unwrap_or(json!({"type": "object"}));
            crate::proxy::router::sanitize_json_schema(&mut input_schema);
            
            mapped_tools.push(json!({
                "type": "function",
                "function": {
                    "name": name,
                    "description": description,
                    "parameters": input_schema
                }
            }));
        }
        normalized.extra.insert("tools".to_string(), serde_json::Value::Array(mapped_tools));
    }
    
    if let Some(tool_choice) = raw.get("tool_choice").and_then(|tc| tc.as_object()) {
        if let Some(tc_type) = tool_choice.get("type").and_then(|t| t.as_str()) {
            if tc_type == "tool" {
                let name = tool_choice.get("name").cloned().unwrap_or_default();
                normalized.extra.insert("tool_choice".to_string(), json!({
                    "type": "function",
                    "function": {"name": name}
                }));
            } else if tc_type == "any" {
                normalized.extra.insert("tool_choice".to_string(), json!("required"));
            } else if tc_type == "auto" {
                normalized.extra.insert("tool_choice".to_string(), json!("auto"));
            }
        }
    }

    if !stream {
        let response = ProxyRouter::route_chat(router, normalized).await;
        if !response.status().is_success() {
            return response;
        }

        let openai_resp: serde_json::Value = match axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok())
        {
            Some(response) => response,
            None => return (StatusCode::BAD_GATEWAY, "Invalid response from the chat router").into_response(),
        };
        let upstream_message = &openai_resp["choices"][0]["message"];
        let content = upstream_message["content"].as_str().unwrap_or("");
        
        let mut anthropic_content = Vec::new();
        if let Some(reasoning) = upstream_message.get("reasoning_content")
            .or_else(|| upstream_message.get("thinking"))
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
        {
            anthropic_content.push(json!({
                "type": "thinking",
                "thinking": reasoning
            }));
        }
        if !content.is_empty() {
            anthropic_content.push(json!({
                "type": "text",
                "text": content
            }));
        }
        
        if let Some(tool_calls) = openai_resp["choices"][0]["message"].get("tool_calls").and_then(|t| t.as_array()) {
            for tc in tool_calls {
                let raw_id = tc.get("id").and_then(|i| i.as_str()).unwrap_or("");
                let id = if raw_id.starts_with("toolu_") {
                    raw_id.to_string()
                } else {
                    format!("toolu_{}", raw_id)
                };
                let name = tc["function"].get("name").cloned().unwrap_or_default();
                let args_str = tc["function"].get("arguments").and_then(|a| a.as_str()).unwrap_or("{}");
                let args_json: serde_json::Value = serde_json::from_str(args_str).unwrap_or(json!({}));
                anthropic_content.push(json!({
                    "type": "tool_use",
                    "id": id,
                    "name": name,
                    "input": args_json
                }));
            }
        }
        
        let anthropic_resp = json!({
            "id": openai_resp["id"],
            "type": "message",
            "role": "assistant",
            "model": original_model,
            "content": anthropic_content,
            "stop_reason": if openai_resp["choices"][0]["finish_reason"].as_str() == Some("tool_calls") { "tool_use" } else { "end_turn" },
            "stop_sequence": null,
            "usage": {
                "input_tokens": openai_resp["usage"]["prompt_tokens"],
                "output_tokens": openai_resp["usage"]["completion_tokens"]
            }
        });
        return axum::Json(anthropic_resp).into_response();
    }

    // For streaming, use the raw stream to bypass axum SSE double-wrapping
    let (response, event_id, provider) = match router.get_raw_stream(&normalized).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("Routing failed: {}", e)).into_response(),
    };
    
    // If the provider natively speaks Anthropic protocol (Anthropic, Lumos, AgentRouter, etc.), pass through raw bytes directly!
    let is_anthropic_format = provider == "Anthropic" || provider == "Lumos" || crate::proxy::catalog::lookup(&provider).map_or(false, |e| e.format == "claude");
    if is_anthropic_format {
        let mut byte_stream = response.bytes_stream();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Result<axum::body::Bytes, std::convert::Infallible>>();
        let router_clone = router.clone();

        tokio::spawn(async move {
            let mut total_tokens = 0u32;
            let mut buffer = String::new();

            while let Some(chunk_result) = byte_stream.next().await {
                match chunk_result {
                    Ok(chunk) => {
                        let text = String::from_utf8_lossy(&chunk);
                        buffer.push_str(&text);

                        while let Some(pos) = buffer.find("\n\n") {
                            let event_str = buffer[..pos].to_string();
                            buffer = buffer[pos + 2..].to_string();

                            for line in event_str.lines() {
                                let l = line.trim();
                                let json_str = if l.starts_with("data: ") {
                                    &l[6..]
                                } else if l.starts_with("data:") {
                                    &l[5..]
                                } else {
                                    ""
                                };
                                if !json_str.is_empty() {
                                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(json_str) {
                                        if let Some(usage) = val.get("usage") {
                                            let input = usage.get("input_tokens").and_then(|t| t.as_u64()).unwrap_or(0);
                                            let output = usage.get("output_tokens").and_then(|t| t.as_u64()).unwrap_or(0);
                                            if input + output > 0 {
                                                total_tokens += (input + output) as u32;
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if tx.send(Ok(chunk)).is_err() {
                            eprintln!("[keyking:anthropic] Downstream disconnected during native passthrough");
                            break;
                        }
                    }
                    Err(e) => {
                        eprintln!("[keyking:anthropic] Stream read error: {}", e);
                        break;
                    }
                }
            }

            if total_tokens > 0 {
                router_clone.update_event_tokens(&event_id, total_tokens);
            }
        });

        let body_stream = futures::stream::unfold(rx, |mut rx| async move {
            match rx.recv().await {
                Some(chunk_res) => Some((chunk_res, rx)),
                None => None,
            }
        });

        return (
            [
                ("Content-Type", "text/event-stream"),
                ("Cache-Control", "no-cache"),
                ("Connection", "keep-alive"),
            ],
            axum::body::Body::from_stream(body_stream),
        ).into_response();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // OpenAI-format SSE → Anthropic-format SSE translation
    // Designed for long-running reasoning models (Kimi k3, DeepSeek R1, QwQ)
    // that can think for 5+ minutes with 100k+ reasoning tokens.
    // ═══════════════════════════════════════════════════════════════════════════

    let mut byte_stream = response.bytes_stream();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    
    let router_clone = router.clone();
    tokio::spawn(async move {
        let msg_id = format!("msg_{}", uuid::Uuid::new_v4().to_string().replace("-", "")[..24].to_string());
        
        // ── Helper: send an SSE event, returning false if downstream disconnected ──
        let send = |tx: &tokio::sync::mpsc::UnboundedSender<Event>, event: Event| -> bool {
            tx.send(event).is_ok()
        };
        
        // ── 1. message_start ──
        if !send(&tx, Event::default().event("message_start").data(json!({
            "type": "message_start",
            "message": {
                "id": msg_id,
                "type": "message",
                "role": "assistant",
                "model": original_model,
                "content": [],
                "stop_reason": null,
                "stop_sequence": null,
                "usage": {
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0
                }
            }
        }).to_string())) {
            eprintln!("[keyking:anthropic] Downstream gone before message_start");
            return;
        }
        
        // ── 2. Initial ping ──
        let _ = send(&tx, Event::default().event("ping").data(json!({"type": "ping"}).to_string()));

        // ── 3. Pre-emit text block at index 0 ──
        // Immediately tell Claude Code we have content coming. This prevents
        // any "empty response" detection from kicking in during long waits.
        // For reasoning models (Kimi k3, DeepSeek R1), we'll lazily open a
        // thinking block when reasoning_content actually starts flowing.
        let _ = send(&tx, Event::default().event("content_block_start").data(json!({
            "type": "content_block_start",
            "index": 0,
            "content_block": {
                "type": "text",
                "text": ""
            }
        }).to_string()));

        // ── State machine ──
        let mut buffer = String::new();
        let mut current_block_index: Option<u64> = Some(0); // Pre-opened text block
        let mut current_block_type: &str = "text";           // "thinking" | "text" | "tool_use"
        let mut next_block_index: u64 = 1;
        let mut has_emitted_thinking: bool = false;           // Did we emit any thinking content?
        let mut has_emitted_text: bool = false;               // Did we emit any text content?
        let mut has_tool_calls: bool = false;
        let mut received_done: bool = false;
        let mut final_stop_reason = "end_turn".to_string();
        let mut output_tokens: u64 = 0;
        let mut input_tokens: u64 = 0;
        let mut tool_arg_buffers: std::collections::HashMap<u64, String> = std::collections::HashMap::new();
        let mut total_chunks: u64 = 0;

        // ── 3-second keepalive ticker ──
        // Claude Code's stall detector triggers at ~30-60s of silence.
        // 3s pings give us a comfortable margin even with network jitter.
        let mut ping_interval = tokio::time::interval(std::time::Duration::from_secs(3));
        ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        
        // ── Helper: extract data payload from SSE event ──
        fn extract_data_line(event_str: &str) -> Option<String> {
            for line in event_str.lines() {
                let mut trimmed = line.trim();
                loop {
                    if trimmed.starts_with("data: ") {
                        trimmed = &trimmed[6..];
                    } else if trimmed.starts_with("data:") {
                        trimmed = &trimmed[5..];
                    } else {
                        break;
                    }
                }
                let trimmed = trimmed.trim();
                if trimmed.is_empty() || trimmed.starts_with("event:") || trimmed.starts_with(":") {
                    continue;
                }
                return Some(trimmed.to_string());
            }
            None
        }

        // ── Helper: close the current block and open a new one ──
        // Returns the new block index.
        macro_rules! open_block {
            ($tx:expr, $current_block_index:expr, $next_block_index:expr, $block_type:expr, $block_data:expr) => {{
                // Close whatever block is currently open
                if let Some(idx) = $current_block_index {
                    if !send($tx, Event::default().event("content_block_stop").data(json!({
                        "type": "content_block_stop",
                        "index": idx
                    }).to_string())) {
                        eprintln!("[keyking:anthropic] Downstream disconnected during block close");
                    }
                }
                let idx = $next_block_index;
                $next_block_index += 1;
                $current_block_index = Some(idx);
                let _ = send($tx, Event::default().event("content_block_start").data(json!({
                    "type": "content_block_start",
                    "index": idx,
                    "content_block": $block_data
                }).to_string()));
                idx
            }};
        }
        
        eprintln!("[keyking:anthropic] Starting stream translation for model={}", original_model);
        
        // ═══════════════ Main stream loop ═══════════════
        loop {
            let chunk = tokio::select! {
                biased; // Prefer data over pings when both are ready
                
                chunk_opt = byte_stream.next() => {
                    match chunk_opt {
                        Some(Ok(c)) => c,
                        Some(Err(e)) => {
                            eprintln!("[keyking:anthropic] Stream read error after {} chunks: {}", total_chunks, e);
                            // DON'T silently break — log the error clearly
                            break;
                        }
                        None => {
                            if !received_done {
                                eprintln!("[keyking:anthropic] Stream ended without [DONE] after {} chunks (abnormal)", total_chunks);
                            } else {
                                eprintln!("[keyking:anthropic] Stream finished normally after {} chunks", total_chunks);
                            }
                            break;
                        }
                    }
                }
                _ = ping_interval.tick() => {
                    if !send(&tx, Event::default().event("ping").data(json!({"type": "ping"}).to_string())) {
                        eprintln!("[keyking:anthropic] Downstream disconnected during ping");
                        return; // Downstream is gone, stop everything
                    }
                    continue;
                }
            };
            
            total_chunks += 1;
            buffer.push_str(&String::from_utf8_lossy(&chunk));
            
            // Process all complete SSE events (separated by \n\n)
            while let Some(pos) = buffer.find("\n\n") {
                let event_str = buffer[..pos].to_string();
                buffer = buffer[pos+2..].to_string();
                
                let data = match extract_data_line(&event_str) {
                    Some(d) => d,
                    None => continue,
                };
                
                if data == "[DONE]" {
                    received_done = true;
                    continue;
                }
                
                let json: serde_json::Value = match serde_json::from_str(&data) {
                    Ok(j) => j,
                    Err(e) => {
                        eprintln!("[keyking:anthropic] JSON parse error: {} — data: {}", e, &data[..data.len().min(200)]);
                        continue;
                    }
                };
                
                // Track usage if present
                if let Some(usage) = json.get("usage") {
                    if let Some(ct) = usage.get("completion_tokens").and_then(|t| t.as_u64()) {
                        output_tokens = ct;
                    }
                    if let Some(pt) = usage.get("prompt_tokens").and_then(|t| t.as_u64()) {
                        input_tokens = pt;
                    }
                }
                
                let choices = match json.get("choices").and_then(|c| c.as_array()) {
                    Some(c) => c.clone(),
                    None => continue,
                };
                
                let choice = match choices.get(0) {
                    Some(c) => c.clone(),
                    None => continue,
                };
                
                // Track finish_reason
                if let Some(fr) = choice.get("finish_reason").and_then(|f| f.as_str()) {
                    final_stop_reason = match fr {
                        "tool_calls" => "tool_use".to_string(),
                        "stop" => "end_turn".to_string(),
                        "length" => "max_tokens".to_string(),
                        other => other.to_string(),
                    };
                }
                
                let delta = match choice.get("delta") {
                    Some(d) => d.clone(),
                    None => continue,
                };
                
                // ── Reasoning/thinking content ──
                // Kimi k3: "reasoning_content", DeepSeek R1: "reasoning_content", QwQ: "thinking"
                let reasoning_delta = delta.get("reasoning_content")
                    .and_then(|c| c.as_str())
                    .filter(|s| !s.is_empty())
                    .or_else(|| delta.get("thinking")
                        .and_then(|c| c.as_str())
                        .filter(|s| !s.is_empty()));

                if let Some(thinking_text) = reasoning_delta {
                    has_emitted_thinking = true;
                    output_tokens += 1;
                    
                    // If we're not in a thinking block, open one
                    if current_block_type != "thinking" {
                        open_block!(&tx, current_block_index, next_block_index, "thinking", json!({
                            "type": "thinking",
                            "thinking": ""
                        }));
                        current_block_type = "thinking";
                    }

                    let active_idx = current_block_index.unwrap();
                    if !send(&tx, Event::default().event("content_block_delta").data(json!({
                        "type": "content_block_delta",
                        "index": active_idx,
                        "delta": {
                            "type": "thinking_delta",
                            "thinking": thinking_text
                        }
                    }).to_string())) {
                        eprintln!("[keyking:anthropic] Downstream disconnected during thinking_delta");
                        return;
                    }
                    // Don't fall through to text handling — reasoning is separate
                    // BUT if content is also present in same delta, we handle it below
                }

                // ── Text content ──
                let text_delta = delta.get("content")
                    .and_then(|c| c.as_str())
                    .filter(|s| !s.is_empty());

                if let Some(content) = text_delta {
                    has_emitted_text = true;
                    output_tokens += 1;
                    
                    // If we're not in a text block, open one (closing thinking/tool block if needed)
                    if current_block_type != "text" {
                        open_block!(&tx, current_block_index, next_block_index, "text", json!({
                            "type": "text",
                            "text": ""
                        }));
                        current_block_type = "text";
                    }

                    let active_idx = current_block_index.unwrap();
                    if !send(&tx, Event::default().event("content_block_delta").data(json!({
                        "type": "content_block_delta",
                        "index": active_idx,
                        "delta": {
                            "type": "text_delta",
                            "text": content
                        }
                    }).to_string())) {
                        eprintln!("[keyking:anthropic] Downstream disconnected during text_delta");
                        return;
                    }
                }
                
                // ── Tool calls ──
                if let Some(tool_calls) = delta.get("tool_calls").and_then(|t| t.as_array()) {
                    for tc in tool_calls {
                        if let Some(raw_id) = tc.get("id").and_then(|i| i.as_str()) {
                            has_tool_calls = true;
                            let tool_id = if raw_id.starts_with("toolu_") {
                                raw_id.to_string()
                            } else {
                                format!("toolu_{}", raw_id)
                            };
                            
                            let name = tc.get("function")
                                .and_then(|f| f.get("name"))
                                .and_then(|n| n.as_str())
                                .unwrap_or("");
                            
                            open_block!(&tx, current_block_index, next_block_index, "tool_use", json!({
                                "type": "tool_use",
                                "id": tool_id,
                                "name": name,
                                "input": {}
                            }));
                            current_block_type = "tool_use";
                            tool_arg_buffers.insert(current_block_index.unwrap(), String::new());
                        }
                        
                        // Stream tool call arguments as input_json_delta
                        if let Some(args) = tc.get("function")
                            .and_then(|f| f.get("arguments"))
                            .and_then(|a| a.as_str())
                        {
                            if !args.is_empty() {
                                if let Some(active_idx) = current_block_index {
                                    if !send(&tx, Event::default().event("content_block_delta").data(json!({
                                        "type": "content_block_delta",
                                        "index": active_idx,
                                        "delta": {
                                            "type": "input_json_delta",
                                            "partial_json": args
                                        }
                                    }).to_string())) {
                                        eprintln!("[keyking:anthropic] Downstream disconnected during tool args");
                                        return;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        
        // ═══════════════ Stream ended — finalize ═══════════════

        // If we never emitted any text and there were no tool calls,
        // open a text block with a fallback message
        if !has_emitted_text && !has_tool_calls {
            // Close current block first
            if let Some(idx) = current_block_index {
                let _ = send(&tx, Event::default().event("content_block_stop").data(json!({
                    "type": "content_block_stop",
                    "index": idx
                }).to_string()));
            }
            let idx = next_block_index;
            current_block_index = Some(idx);
            let _ = send(&tx, Event::default().event("content_block_start").data(json!({
                "type": "content_block_start",
                "index": idx,
                "content_block": {
                    "type": "text",
                    "text": ""
                }
            }).to_string()));
            
            if !received_done {
                // Stream died abnormally — tell the user
                let _ = send(&tx, Event::default().event("content_block_delta").data(json!({
                    "type": "content_block_delta",
                    "index": idx,
                    "delta": {
                        "type": "text_delta",
                        "text": "[KeyKing: upstream stream ended unexpectedly. The model may have hit a generation limit or the connection was interrupted. Please retry.]"
                    }
                }).to_string()));
            }
        }
        
        // Close the last active block
        if let Some(idx) = current_block_index {
            let _ = send(&tx, Event::default().event("content_block_stop").data(json!({
                "type": "content_block_stop",
                "index": idx
            }).to_string()));
        }
        
        let effective_stop_reason = if has_tool_calls {
            "tool_use".to_string()
        } else {
            final_stop_reason
        };

        // message_delta with final stop reason
        let _ = send(&tx, Event::default().event("message_delta").data(json!({
            "type": "message_delta",
            "delta": {
                "stop_reason": effective_stop_reason,
                "stop_sequence": null
            },
            "usage": {
                "output_tokens": output_tokens
            }
        }).to_string()));
        
        // message_stop
        let _ = send(&tx, Event::default().event("message_stop").data(json!({
            "type": "message_stop"
        }).to_string()));
        
        eprintln!("[keyking:anthropic] Finalized: thinking={} text={} tools={} chunks={} tokens={}",
            has_emitted_thinking, has_emitted_text, has_tool_calls, total_chunks, output_tokens);
        
        // Update the proxy router log with final token count
        router_clone.update_event_tokens(&event_id, (input_tokens + output_tokens) as u32);
    });
    
    // Use keep_alive to send SSE comment lines every 15s at the transport level
    Sse::new(futures::stream::unfold(rx, |mut rx| async move {
        match rx.recv().await {
            Some(event) => Some((Ok::<_, std::convert::Infallible>(event), rx)),
            None => None,
        }
    }))
    .keep_alive(
        axum::response::sse::KeepAlive::new()
            .interval(std::time::Duration::from_secs(3))
            .text("keep-alive")
    )
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::{handle_anthropic_messages, translate_anthropic_messages};
    use serde_json::json;

    #[tokio::test]
    async fn non_streaming_request_uses_the_router_without_a_listener() {
        use axum::{extract::State, http::{HeaderMap, StatusCode}, Json};
        use std::sync::Arc;

        // Exercise the empty-vault path without sending any provider requests.
        if std::env::var("KEYKING_DEV_KEY").is_ok_and(|key| !key.is_empty()) {
            return;
        }

        let dir = tempfile::tempdir().unwrap();
        let vault = crate::vault::Vault::new(dir.path().to_path_buf());
        let state = Arc::new(crate::commands::VaultState::new(vault));
        let router = Arc::new(crate::proxy::router::ProxyRouter::new(
            state,
            Arc::new("test-system-key".to_string()),
            None,
        ));

        let mut headers = HeaderMap::new();
        headers.insert("x-api-key", "test-system-key".parse().unwrap());
        let response = handle_anthropic_messages(
            State(router),
            headers,
            Json(json!({
                "model": "claude-sonnet-4-6",
                "messages": [{"role": "user", "content": "hello"}],
                "max_tokens": 12
            })),
        ).await;

        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["error"], "All routing targets failed");
        assert!(!parsed["attempts"].as_array().unwrap().is_empty());
    }

    #[test]
    fn preserves_thinking_for_assistant_tool_call_history() {
        let messages = vec![
            json!({
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "I should inspect the project first."},
                    {"type": "text", "text": "I'll inspect the project."},
                    {
                        "type": "tool_use",
                        "id": "toolu_call_01",
                        "name": "read_file",
                        "input": {"path": "src/main.rs"}
                    }
                ]
            }),
            json!({
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": "toolu_call_01", "content": "fn main() {}"}
                ]
            }),
        ];

        let translated = translate_anthropic_messages(&messages);

        assert_eq!(translated[0]["role"], "assistant");
        assert_eq!(translated[0]["reasoning_content"], "I should inspect the project first.");
        assert_eq!(translated[0]["tool_calls"][0]["id"], "call_01");
        assert_eq!(translated[1]["role"], "tool");
        assert_eq!(translated[1]["tool_call_id"], "call_01");
    }

    #[test]
    fn removes_only_the_wrapper_from_openai_tool_ids() {
        let translated = translate_anthropic_messages(&[
            json!({
                "role": "assistant",
                "content": [
                    {"type": "tool_use", "id": "toolu_call_part_toolu_end", "name": "lookup"},
                    {"type": "tool_use", "id": "toolu_native", "name": "lookup"}
                ]
            }),
            json!({
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": "toolu_call_part_toolu_end", "content": "one"},
                    {"type": "tool_result", "tool_use_id": "toolu_native", "content": "two"}
                ]
            }),
        ]);

        assert_eq!(translated[0]["tool_calls"][0]["id"], "call_part_toolu_end");
        assert_eq!(translated[0]["tool_calls"][1]["id"], "toolu_native");
        assert_eq!(translated[1]["tool_call_id"], "call_part_toolu_end");
        assert_eq!(translated[2]["tool_call_id"], "toolu_native");
    }

    #[test]
    fn omits_reasoning_content_when_no_thinking_block_exists() {
        let messages = vec![json!({
            "role": "assistant",
            "content": [{"type": "text", "text": "Hello"}]
        })];

        let translated = translate_anthropic_messages(&messages);

        assert!(translated[0].get("reasoning_content").is_none());
    }

    #[test]
    fn reads_tool_result_content_sent_as_block_array() {
        let messages = vec![json!({
            "role": "user",
            "content": [{
                "type": "tool_result",
                "tool_use_id": "toolu_call_01",
                "content": [
                    {"type": "text", "text": "first line\n"},
                    {"type": "text", "text": "second line"}
                ]
            }]
        })];

        let translated = translate_anthropic_messages(&messages);

        assert_eq!(translated[0]["role"], "tool");
        assert_eq!(translated[0]["content"], "first line\nsecond line");
    }

    #[test]
    fn uses_null_content_for_tool_call_only_assistant_turn() {
        let messages = vec![json!({
            "role": "assistant",
            "content": [{
                "type": "tool_use",
                "id": "toolu_call_01",
                "name": "read_file",
                "input": {"path": "src/main.rs"}
            }]
        })];

        let translated = translate_anthropic_messages(&messages);

        assert!(translated[0]["content"].is_null());
        assert_eq!(translated[0]["tool_calls"][0]["function"]["name"], "read_file");
    }

    #[test]
    fn keeps_reasoning_for_tool_call_turns_and_drops_for_earlier_plain_text_turns() {
        let messages = vec![
            json!({
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "early thinking"},
                    {"type": "text", "text": "hello"}
                ]
            }),
            json!({
                "role": "user",
                "content": "next prompt"
            }),
            json!({
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "tool thinking"},
                    {"type": "tool_use", "id": "toolu_call_01", "name": "read_file", "input": {}}
                ]
            }),
            json!({
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "toolu_call_01", "content": "ok"}]
            }),
            json!({
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "second round"},
                    {"type": "tool_use", "id": "toolu_call_02", "name": "read_file", "input": {}}
                ]
            }),
        ];

        let translated = translate_anthropic_messages(&messages);

        // Plain text earlier assistant turn had its reasoning dropped
        assert!(translated[0].get("reasoning_content").is_none());
        // Tool-call turn retains reasoning_content (required by TokenRouter / DeepSeek)
        assert_eq!(translated[2]["reasoning_content"], "tool thinking");
        // Latest assistant turn retains reasoning_content
        assert_eq!(translated[4]["reasoning_content"], "second round");
    }

    #[test]
    fn joins_multiple_thinking_blocks_and_ignores_redacted_thinking() {
        let messages = vec![json!({
            "role": "assistant",
            "content": [
                {"type": "thinking", "thinking": "step one", "signature": "sig-a"},
                {"type": "redacted_thinking", "data": "encrypted-blob"},
                {"type": "thinking", "thinking": "step two"},
                {"type": "text", "text": "done"}
            ]
        })];

        let translated = translate_anthropic_messages(&messages);

        assert_eq!(translated[0]["reasoning_content"], "step one\n\nstep two");
        assert_eq!(translated[0]["content"], "done");
    }
}

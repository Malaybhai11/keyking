// apps/desktop/src-tauri/src/proxy/context.rs
// Deterministic, zero-LLM context assembler & session injector for KeyKing

use serde::{Deserialize, Serialize};
use std::path::Path;

const MAX_CONTEXT_BUDGET_CHARS: usize = 14000; // ~3.5K tokens
const MAX_FILE_TREE_ITEMS: usize = 40;
const MAX_ARTIFACT_BODY_CHARS: usize = 400;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitInfo {
    pub branch: String,
    pub status: String,
    pub commits: String,
    pub is_git: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssembledContext {
    pub project_name: String,
    pub project_path: String,
    pub tech_stack: String,
    pub git: GitInfo,
    pub file_tree: String,
    pub artifacts_markdown: String,
    pub handoffs_markdown: String,
    pub full_markdown: String,
    pub wrapped_context: String,
}

/// Parse session keys of the form `kk-proj-<project_id>-<session_nonce>`
pub fn parse_project_session_key(key: &str) -> Option<(&str, &str)> {
    let rest = key.strip_prefix("kk-proj-")?;
    let last_dash = rest.rfind('-')?;
    let project_id = &rest[..last_dash];
    let nonce = &rest[last_dash + 1..];
    if !project_id.is_empty() && nonce.len() >= 4 {
        Some((project_id, nonce))
    } else {
        None
    }
}

/// Detect tech stack purely from structural files in project directory
pub fn detect_tech_stack(project_dir: &Path) -> String {
    let mut stack = Vec::new();

    let pkg_path = project_dir.join("package.json");
    if pkg_path.exists() {
        if let Ok(content) = std::fs::read_to_string(&pkg_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                let pkg_name = json.get("name").and_then(|n| n.as_str()).unwrap_or("");
                if !pkg_name.is_empty() {
                    stack.push(format!("Node.js ({})", pkg_name));
                } else {
                    stack.push("Node.js".to_string());
                }

                let deps = json.get("dependencies").and_then(|d| d.as_object());
                let dev_deps = json.get("devDependencies").and_then(|d| d.as_object());

                let has_dep = |name: &str| -> bool {
                    deps.map_or(false, |d| d.contains_key(name)) || dev_deps.map_or(false, |d| d.contains_key(name))
                };

                if has_dep("next") { stack.push("Next.js".to_string()); }
                if has_dep("react") { stack.push("React".to_string()); }
                if has_dep("typescript") || project_dir.join("tsconfig.json").exists() { stack.push("TypeScript".to_string()); }
                if has_dep("vue") { stack.push("Vue".to_string()); }
                if has_dep("svelte") { stack.push("Svelte".to_string()); }
                if has_dep("tailwindcss") { stack.push("Tailwind CSS".to_string()); }
                if has_dep("prisma") || project_dir.join("prisma").exists() { stack.push("Prisma".to_string()); }
            } else {
                stack.push("Node.js".to_string());
            }
        } else {
            stack.push("Node.js".to_string());
        }
    }

    let cargo_path = project_dir.join("Cargo.toml");
    if cargo_path.exists() {
        stack.push("Rust / Cargo".to_string());
        if project_dir.join("src-tauri").exists() || project_dir.join("tauri.conf.json").exists() {
            stack.push("Tauri Desktop".to_string());
        }
    }

    if project_dir.join("pyproject.toml").exists() || project_dir.join("requirements.txt").exists() || project_dir.join("Pipfile").exists() {
        stack.push("Python".to_string());
        if project_dir.join("manage.py").exists() { stack.push("Django".to_string()); }
        if project_dir.join("app.py").exists() || project_dir.join("main.py").exists() { stack.push("FastAPI/Flask".to_string()); }
    }

    if project_dir.join("go.mod").exists() {
        stack.push("Go".to_string());
    }

    if project_dir.join("Gemfile").exists() {
        stack.push("Ruby".to_string());
    }

    if project_dir.join("pom.xml").exists() || project_dir.join("build.gradle").exists() {
        stack.push("Java / Kotlin".to_string());
    }

    if stack.is_empty() {
        "General Codebase".to_string()
    } else {
        stack.join(", ")
    }
}

/// Collect shallow file tree with depth and ignore list
pub fn collect_file_tree(project_dir: &Path, top_level_only: bool) -> String {
    let ignored = [
        "node_modules", ".git", ".next", "dist", "target", "build",
        ".turbo", ".cache", ".gemini", "coverage", ".venv", "venv",
        "__pycache__", "tmp", "vendor", "bin", "obj"
    ];

    let max_depth = if top_level_only { 0 } else { 2 };
    let mut tree_lines = Vec::new();

    fn scan_dir(
        dir: &Path,
        root: &Path,
        depth: usize,
        max_depth: usize,
        ignored: &[&str],
        out: &mut Vec<String>,
    ) {
        if depth > max_depth || out.len() >= MAX_FILE_TREE_ITEMS {
            return;
        }

        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut items: Vec<_> = entries.flatten().collect();
            items.sort_by_key(|e| e.file_name());

            for entry in items {
                if out.len() >= MAX_FILE_TREE_ITEMS {
                    break;
                }
                let file_name = entry.file_name().to_string_lossy().to_string();
                if file_name.starts_with('.') || ignored.contains(&file_name.as_str()) {
                    continue;
                }

                let path = entry.path();
                let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().to_string();

                if path.is_dir() {
                    out.push(format!("📁 {}/", rel));
                    scan_dir(&path, root, depth + 1, max_depth, ignored, out);
                } else if path.is_file() {
                    out.push(format!("📄 {}", rel));
                }
            }
        }
    }

    scan_dir(project_dir, project_dir, 0, max_depth, &ignored, &mut tree_lines);

    if tree_lines.is_empty() {
        "Empty directory or no indexed source files.".to_string()
    } else {
        tree_lines.join("\n")
    }
}

/// Retrieve git branch, short status, and recent commits
pub fn collect_git_info(project_dir: &Path, truncate_commits: bool, truncate_status: bool) -> GitInfo {
    let branch_res = std::process::Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(project_dir)
        .output();

    let is_git = branch_res.as_ref().map_or(false, |o| o.status.success());
    if !is_git {
        return GitInfo {
            branch: "non-git".to_string(),
            status: "Not a git repository".to_string(),
            commits: "No git commit history".to_string(),
            is_git: false,
        };
    }

    let branch = String::from_utf8_lossy(&branch_res.unwrap().stdout).trim().to_string();

    let status_res = std::process::Command::new("git")
        .args(["status", "--short"])
        .current_dir(project_dir)
        .output();

    let raw_status = status_res
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Clean working directory".to_string());

    let status = if raw_status == "Clean working directory" {
        raw_status
    } else {
        let max_lines = if truncate_status { 3 } else { 10 };
        let lines: Vec<&str> = raw_status.lines().take(max_lines).collect();
        lines.join("\n")
    };

    let commit_count = if truncate_commits { "1" } else { "3" };
    let log_res = std::process::Command::new("git")
        .args(["log", "-n", commit_count, "--oneline"])
        .current_dir(project_dir)
        .output();

    let commits = log_res
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Initial commit (no commit history yet)".to_string());

    GitInfo {
        branch,
        status,
        commits,
        is_git: true,
    }
}

/// Retrieve and format HIGH priority stored artifacts for the project
pub fn collect_high_priority_artifacts(
    project_id: Option<&str>,
    artifacts_file: Option<&Path>,
    max_body_chars: usize,
) -> String {
    let pid = match project_id {
        Some(p) if !p.is_empty() => p,
        _ => return "No persistent artifacts registered.".to_string(),
    };

    let file_path = match artifacts_file {
        Some(p) if p.exists() => p,
        _ => return "No persistent artifacts registered.".to_string(),
    };

    let content = match std::fs::read_to_string(file_path) {
        Ok(c) => c,
        Err(_) => return "No persistent artifacts registered.".to_string(),
    };

    let all_artifacts: Vec<crate::commands::ProjectArtifactRecord> = match serde_json::from_str(&content) {
        Ok(a) => a,
        Err(_) => return "No persistent artifacts registered.".to_string(),
    };

    let high_priority: Vec<_> = all_artifacts
        .into_iter()
        .filter(|a| a.project_id == pid && a.priority.as_deref() == Some("HIGH"))
        .collect();

    if high_priority.is_empty() {
        return "No HIGH priority artifacts stored for this workspace.".to_string();
    }

    high_priority
        .iter()
        .map(|a| {
            let raw_body = a.distilled_content.as_deref().unwrap_or(&a.content).trim();
            let truncated_body = if raw_body.len() > max_body_chars {
                format!("{}\n... [truncated]", &raw_body[..max_body_chars])
            } else {
                raw_body.to_string()
            };
            format!("### 📄 {} [{}]\n{}\n", a.title, a.artifact_type, truncated_body)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Retrieve and format the most recent sealed session handoffs for the project.
pub fn collect_recent_handoffs(
    project_id: Option<&str>,
    replay: Option<crate::proxy::handoff::HandoffReplay<'_>>,
    max_body_chars: usize,
) -> String {
    let (Some(project_id), Some(replay)) = (project_id, replay) else {
        return String::new();
    };

    let mut recent = crate::proxy::handoff::recent_handoffs(replay.file, project_id, replay.count);
    if !replay.include_objective {
        for record in &mut recent {
            record.objective = None;
        }
    }
    crate::proxy::handoff::render_handoff_section(&recent, max_body_chars)
}

/// Render the markdown briefing
fn render_markdown(
    project_name: &str,
    project_path: &str,
    tech_stack: &str,
    git: &GitInfo,
    file_tree: &str,
    artifacts_md: &str,
    handoffs_md: &str,
) -> String {
    let handoff_section = if handoffs_md.is_empty() {
        String::new()
    } else {
        format!("\n---\n\n## 🔄 Session Handoff\n{handoffs_md}")
    };
    format!(
r#"# 👑 KeyKing Project Context: {project_name}

> **Stack**: {tech_stack}
> **Workspace**: `{project_path}`
> **Active Branch**: `{git_branch}`
> **Local Gateway**: `http://127.0.0.1:8787` (255+ Providers Ready)

---

## 🎯 Active Project Goal
Build, optimize, and maintain the codebase with zero-trust local LLM routing.

---

## 📂 Codebase Layout
```
{file_tree}
```

---

## 🌿 Recent Git Changes & Commits
Branch: {git_branch}
Status:
```
{git_status}
```
Recent Commits:
```
{git_commits}
```

---

## 📜 KeyKing Stored Artifacts (HIGH Priority)
{artifacts_md}
{handoff_section}
"#,
        project_name = project_name,
        tech_stack = tech_stack,
        project_path = project_path,
        git_branch = git.branch,
        file_tree = file_tree,
        git_status = git.status,
        git_commits = git.commits,
        artifacts_md = artifacts_md,
        handoff_section = handoff_section,
    )
}

/// Assemble deterministic project context with strict token budget enforcement
pub fn assemble_project_context(
    project_path: &Path,
    project_name: &str,
    project_id: Option<&str>,
    artifacts_file: Option<&Path>,
    mut replay: Option<crate::proxy::handoff::HandoffReplay<'_>>,
) -> Result<AssembledContext, String> {
    if !project_path.exists() {
        return Err(format!("Project directory does not exist: {}", project_path.display()));
    }

    let p_path_str = project_path.to_string_lossy().to_string();
    let name = if project_name.trim().is_empty() {
        project_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Project")
            .to_string()
    } else {
        project_name.to_string()
    };

    let tech_stack = detect_tech_stack(project_path);
    let mut top_level_only = false;
    let mut truncate_git = false;
    let mut max_art_chars = MAX_ARTIFACT_BODY_CHARS;

    let mut max_handoff_chars = crate::proxy::handoff::MAX_HANDOFF_BODY_CHARS;

    let mut file_tree = collect_file_tree(project_path, top_level_only);
    let mut git = collect_git_info(project_path, truncate_git, truncate_git);
    let mut artifacts_md = collect_high_priority_artifacts(project_id, artifacts_file, max_art_chars);
    let mut handoffs_md = collect_recent_handoffs(project_id, replay, max_handoff_chars);
    let mut full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);

    // Truncation budget cascade (§2 of design spec)
    // 1. Drop full file tree (replace with top-level dirs only)
    if full_markdown.len() > MAX_CONTEXT_BUDGET_CHARS {
        top_level_only = true;
        file_tree = collect_file_tree(project_path, top_level_only);
        full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);
    }

    // 2. Replay only the single most recent handoff instead of the full window.
    //    The newest session is always the highest-value one, so depth goes before detail.
    if full_markdown.len() > MAX_CONTEXT_BUDGET_CHARS && replay.is_some_and(|config| config.count > 1) {
        if let Some(config) = &mut replay {
            config.count = 1;
        }
        handoffs_md = collect_recent_handoffs(project_id, replay, max_handoff_chars);
        full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);
    }

    // 3. Truncate git log to 1 entry and status to 3 lines
    if full_markdown.len() > MAX_CONTEXT_BUDGET_CHARS {
        truncate_git = true;
        git = collect_git_info(project_path, truncate_git, truncate_git);
        full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);
    }

    // 4. Truncate artifact bodies to 150 characters
    if full_markdown.len() > MAX_CONTEXT_BUDGET_CHARS {
        max_art_chars = 150;
        artifacts_md = collect_high_priority_artifacts(project_id, artifacts_file, max_art_chars);
        full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);
    }

    // 5. Last resort: compress the surviving handoff narrative. The deterministic
    //    facts (commits, files, branch) are kept whole — only prose is squeezed.
    if full_markdown.len() > MAX_CONTEXT_BUDGET_CHARS && replay.is_some() {
        max_handoff_chars = 200;
        handoffs_md = collect_recent_handoffs(project_id, replay, max_handoff_chars);
        full_markdown = render_markdown(&name, &p_path_str, &tech_stack, &git, &file_tree, &artifacts_md, &handoffs_md);
    }

    let wrapped_context = format!("[KeyKing Project Context]\n{}\n[/KeyKing Project Context]\n\n", full_markdown.trim());

    Ok(AssembledContext {
        project_name: name,
        project_path: p_path_str,
        tech_stack,
        git,
        file_tree,
        artifacts_markdown: artifacts_md,
        handoffs_markdown: handoffs_md,
        full_markdown,
        wrapped_context,
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn parses_valid_and_invalid_project_session_keys() {
        assert_eq!(parse_project_session_key("kk-proj-prj_12345-abc12345"), Some(("prj_12345", "abc12345")));
        assert_eq!(parse_project_session_key("kk-proj-workspace-alpha-99z12345"), Some(("workspace-alpha", "99z12345")));
        assert_eq!(parse_project_session_key("kk-zero-config"), None);
        assert_eq!(parse_project_session_key("kk-proj--short"), None);
        assert_eq!(parse_project_session_key("kk-proj-prj_123-12"), None); // nonce < 4 chars
        assert_eq!(parse_project_session_key("Bearer kk-zero-config"), None);
    }

    #[test]
    fn detects_node_typescript_react_next_tech_stack() {
        let dir = tempdir().unwrap();
        let pkg = r#"{
            "name": "my-cool-app",
            "dependencies": { "next": "14.0.0", "react": "18.0.0" },
            "devDependencies": { "typescript": "5.0.0" }
        }"#;
        File::create(dir.path().join("package.json")).unwrap().write_all(pkg.as_bytes()).unwrap();

        let detected = detect_tech_stack(dir.path());
        assert!(detected.contains("Node.js (my-cool-app)"));
        assert!(detected.contains("Next.js"));
        assert!(detected.contains("React"));
        assert!(detected.contains("TypeScript"));
    }

    #[test]
    fn detects_rust_tauri_tech_stack() {
        let dir = tempdir().unwrap();
        File::create(dir.path().join("Cargo.toml")).unwrap().write_all(b"[package]\nname=\"foo\"").unwrap();
        std::fs::create_dir(dir.path().join("src-tauri")).unwrap();

        let detected = detect_tech_stack(dir.path());
        assert!(detected.contains("Rust / Cargo"));
        assert!(detected.contains("Tauri Desktop"));
    }

    #[test]
    fn collects_file_tree_and_respects_ignore_list() {
        let dir = tempdir().unwrap();
        File::create(dir.path().join("main.rs")).unwrap().write_all(b"fn main() {}").unwrap();
        File::create(dir.path().join("package.json")).unwrap().write_all(b"{}").unwrap();
        
        let node_modules = dir.path().join("node_modules");
        std::fs::create_dir(&node_modules).unwrap();
        File::create(node_modules.join("bad.js")).unwrap().write_all(b"bad").unwrap();

        let dot_git = dir.path().join(".git");
        std::fs::create_dir(&dot_git).unwrap();
        File::create(dot_git.join("HEAD")).unwrap().write_all(b"ref").unwrap();

        let tree = collect_file_tree(dir.path(), false);
        assert!(tree.contains("📄 main.rs"));
        assert!(tree.contains("📄 package.json"));
        assert!(!tree.contains("node_modules"));
        assert!(!tree.contains("bad.js"));
        assert!(!tree.contains(".git"));
    }

    #[test]
    fn handles_non_git_directories_gracefully() {
        let dir = tempdir().unwrap();
        let git_info = collect_git_info(dir.path(), false, false);
        assert_eq!(git_info.branch, "non-git");
        assert_eq!(git_info.status, "Not a git repository");
        assert_eq!(git_info.commits, "No git commit history");
        assert!(!git_info.is_git);
    }

    #[test]
    fn filters_artifacts_by_high_priority_only() {
        let dir = tempdir().unwrap();
        let arts_path = dir.path().join("artifacts.json");
        let sample = serde_json::json!([
            {
                "id": "1",
                "project_id": "prj_1",
                "artifact_type": "architecture",
                "title": "Architecture Spec",
                "content": "Core Rust architecture",
                "priority": "HIGH",
                "created_at": 100,
                "updated_at": 100
            },
            {
                "id": "2",
                "project_id": "prj_1",
                "artifact_type": "note",
                "title": "Low Priority Note",
                "content": "Some scratch note",
                "priority": "LOW",
                "created_at": 100,
                "updated_at": 100
            },
            {
                "id": "3",
                "project_id": "prj_2",
                "artifact_type": "architecture",
                "title": "Other Project Spec",
                "content": "Not for prj_1",
                "priority": "HIGH",
                "created_at": 100,
                "updated_at": 100
            }
        ]);
        File::create(&arts_path).unwrap().write_all(serde_json::to_string(&sample).unwrap().as_bytes()).unwrap();

        let res = collect_high_priority_artifacts(Some("prj_1"), Some(&arts_path), 400);
        assert!(res.contains("Architecture Spec"));
        assert!(!res.contains("Low Priority Note"));
        assert!(!res.contains("Other Project Spec"));
    }

    #[test]
    fn budget_truncation_preserves_context_structure() {
        let dir = tempdir().unwrap();
        File::create(dir.path().join("Cargo.toml")).unwrap().write_all(b"[package]\nname=\"huge\"").unwrap();
        
        let assembled = assemble_project_context(dir.path(), "huge-app", Some("prj_test"), None, None).unwrap();
        assert!(assembled.wrapped_context.starts_with("[KeyKing Project Context]"));
        assert!(assembled.wrapped_context.ends_with("[/KeyKing Project Context]\n\n"));
        assert!(assembled.full_markdown.contains("# 👑 KeyKing Project Context: huge-app"));
        assert!(assembled.full_markdown.contains("Rust / Cargo"));
    }
}

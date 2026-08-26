// apps/cli/src/context.js — In-Memory Context Ingestion Engine (Zero Project Interference)

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { listProjectArtifacts } from "./artifacts.js";

export function detectTechStack(projectDir) {
  const stack = [];
  
  if (fs.existsSync(path.join(projectDir, "package.json"))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, "package.json"), "utf8"));
      stack.push(pkg.name ? `Node.js (${pkg.name})` : "Node.js");
      if (pkg.dependencies?.next || pkg.devDependencies?.next) stack.push("Next.js");
      if (pkg.dependencies?.react || pkg.devDependencies?.react) stack.push("React");
      if (pkg.dependencies?.typescript || pkg.devDependencies?.typescript) stack.push("TypeScript");
      if (pkg.dependencies?.tailwindcss || pkg.devDependencies?.tailwindcss) stack.push("Tailwind CSS");
    } catch {
      stack.push("Node.js");
    }
  }

  if (fs.existsSync(path.join(projectDir, "Cargo.toml"))) {
    stack.push("Rust / Cargo");
    if (fs.existsSync(path.join(projectDir, "src-tauri"))) stack.push("Tauri Desktop");
  }

  if (fs.existsSync(path.join(projectDir, "pyproject.toml")) || fs.existsSync(path.join(projectDir, "requirements.txt"))) {
    stack.push("Python");
  }

  if (fs.existsSync(path.join(projectDir, "go.mod"))) {
    stack.push("Go");
  }

  return stack.length > 0 ? stack.join(", ") : "General Codebase";
}

export function getFileTreeSummary(projectDir, maxDepth = 2) {
  const ignored = new Set([
    "node_modules", ".git", ".next", "dist", "target", "build", 
    ".turbo", ".cache", ".gemini", "coverage", ".venv"
  ]);

  const tree = [];

  function scan(dir, depth = 0) {
    if (depth > maxDepth) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (ignored.has(entry.name) || entry.name.startsWith(".")) continue;
        const rel = path.relative(projectDir, path.join(dir, entry.name));
        if (entry.isDirectory()) {
          tree.push(`📁 ${rel}/`);
          scan(path.join(dir, entry.name), depth + 1);
        } else {
          tree.push(`📄 ${rel}`);
        }
      }
    } catch {}
  }

  scan(projectDir, 0);
  return tree.slice(0, 40).join("\n");
}

export function getGitStatus(projectDir) {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const status = execSync("git status --short", { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const recentLog = execSync("git log -n 3 --oneline", { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    
    return {
      branch,
      hasChanges: status.length > 0,
      modifiedFiles: status ? status.split("\n").slice(0, 10).join("\n") : "Clean working directory",
      recentCommits: recentLog || "No recent commits"
    };
  } catch {
    return {
      branch: "non-git",
      hasChanges: false,
      modifiedFiles: "Not a git repository",
      recentCommits: ""
    };
  }
}

export function synthesizeContext(projectDir, projectConfig = {}) {
  const stack = detectTechStack(projectDir);
  const git = getGitStatus(projectDir);
  const fileTree = getFileTreeSummary(projectDir);
  
  // Read artifacts from centralized store
  let artifactsSummary = "No persistent artifacts.";
  if (projectConfig?.id) {
    const arts = listProjectArtifacts(projectConfig.id);
    if (arts.length > 0) {
      artifactsSummary = arts.map(a => `• **${a.title}** (${a.artifact_type}): ${a.content.slice(0, 100)}...`).join("\n");
    }
  }

  const contextMd = `# 👑 KeyKing Project Context: ${projectConfig.name || path.basename(projectDir)}

> **Stack**: ${stack}
> **Workspace**: \`${projectDir}\`
> **Active Branch**: \`${git.branch}\`
> **Primary Harness**: ${projectConfig.default_harness || "Claude Code"}
> **Default Gateway**: \`http://127.0.0.1:8787\` (KeyKing Zero-Trust Proxy with 255+ Providers)

---

## 🎯 Active Project Goal
${projectConfig.active_goal || "Build, optimize, and maintain the codebase with zero-trust local LLM routing."}

---

## 📂 Codebase Layout
\`\`\`
${fileTree}
\`\`\`

---

## 🌿 Recent Git Changes
\`\`\`
${git.modifiedFiles}
\`\`\`

---

## 📜 KeyKing Central Artifacts
${artifactsSummary}

---

## 🛡️ Zero-Footprint Coding Guidelines
1. All requests route through local proxy on \`http://127.0.0.1:8787\`.
2. Do not write dotfiles or metadata folders into repository.
`;

  return contextMd;
}

export function buildKickoffPrompt(projectDir, projectConfig, task = "") {
  const stack = detectTechStack(projectDir);
  const goal = projectConfig?.active_goal || "Continue current development task";
  const userTask = task.trim() ? `\n\n[USER DIRECTIVE]\n${task.trim()}` : "";

  return `[KEYKING CONTEXT LOADED]
Project: ${projectConfig?.name || path.basename(projectDir)} (${stack})
Active Goal: ${goal}
Local Gateway: http://127.0.0.1:8787 (255+ Providers Ready)${userTask}

Ready to proceed.`;
}

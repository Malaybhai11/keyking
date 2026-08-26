// apps/cli/src/index.js — KeyKing Helper CLI Core Orchestrator & Interactive Hub (Zero-Footprint)

import readline from "node:readline";
import path from "node:path";
import fs from "node:fs";
import { banner, box, logSuccess, logInfo, logWarn, logError, C } from "./ui.js";
import { checkProxyHealth, startGateway } from "./proxy.js";
import { listProjects, findProjectForPath, registerProject, deleteProject } from "./project.js";
import { synthesizeContext, detectTechStack } from "./context.js";
import { listProjectArtifacts, saveArtifact, deleteArtifact } from "./artifacts.js";
import { launchHarness } from "./harness.js";

export async function main(args = process.argv.slice(2)) {
  const command = args[0];

  if (command === "--version" || command === "-v") {
    console.log("KeyKing CLI v4.0.0");
    process.exit(0);
  }

  if (command === "--help" || command === "-h") {
    printHelp();
    process.exit(0);
  }

  if (command === "dev" || command === "start" || command === "app" || command === "desktop") {
    await startGateway(true);
    return;
  }

  let project = findProjectForPath(process.cwd());

  if (command === "claude") {
    if (!project) project = registerProject(process.cwd());
    return launchHarness("claude", project.path, project, "", args.slice(1));
  }

  if (command === "aider") {
    if (!project) project = registerProject(process.cwd());
    return launchHarness("aider", project.path, project, "", args.slice(1));
  }

  if (command === "opencode") {
    if (!project) project = registerProject(process.cwd());
    return launchHarness("opencode", project.path, project, "", args.slice(1));
  }

  if (command === "codex") {
    if (!project) project = registerProject(process.cwd());
    return launchHarness("codex", project.path, project, "", args.slice(1));
  }

  if (command === "init") {
    const name = args[1] || null;
    const harness = args.includes("--aider") ? "aider" : "claude";
    const created = registerProject(process.cwd(), name, harness);
    logSuccess(`Registered workspace '${created.name}' in KeyKing Central Store!`);
    logInfo(`Zero dotfiles created in your repo. Context managed at ~/.local/share/com.keyking.desktop/projects.json`);
    return;
  }

  if (command === "status") {
    const health = await checkProxyHealth();
    if (health.online) {
      logSuccess(`KeyKing Local Proxy is ONLINE at http://127.0.0.1:8787 (${health.modelsCount} models ready)`);
      if (health.models.length > 0) {
        console.log(`\n  ${C.dim}Sample available models:${C.reset}`);
        health.models.forEach(m => console.log(`  • ${C.brightCyan}${m}${C.reset}`));
      }
    } else {
      logWarn("KeyKing Local Proxy is OFFLINE. Start with: keyking dev");
    }
    return;
  }

  if (command === "run") {
    if (!project) project = registerProject(process.cwd());
    const task = args.slice(1).join(" ");
    return launchHarness(project.default_harness || "claude", project.path, project, task);
  }

  // Interactive Menu Loop
  await runInteractiveMenu();
}

async function runInteractiveMenu() {
  const health = await checkProxyHealth();
  let project = findProjectForPath(process.cwd());

  console.clear();
  banner(health.online, project);

  console.log(`  ${C.bold}Choose an action:${C.reset}\n`);
  console.log(`  ${C.brightGreen}[1]${C.reset} 🚀 ${C.bold}Launch AI Coding Harness${C.reset} ${C.dim}(Claude Code / Aider / Cursor / OpenCode)${C.reset}`);
  console.log(`  ${C.brightYellow}[2]${C.reset} 📁 ${C.bold}Register / Switch Workspace${C.reset} ${C.dim}(Central Zero-Footprint Registry)${C.reset}`);
  console.log(`  ${C.brightCyan}[3]${C.reset} 🧠 ${C.bold}View Synthesized Priming Context${C.reset} ${C.dim}(In-memory scan)${C.reset}`);
  console.log(`  ${C.brightMagenta}[4]${C.reset} 📜 ${C.bold}Manage Project Artifacts & Plans${C.reset}`);
  console.log(`  ${C.brightWhite}[5]${C.reset} ⚡ ${C.bold}Start / Check KeyKing Local Proxy & Desktop App${C.reset}`);
  console.log(`  ${C.dim}[6] ❌ Exit${C.reset}\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  rl.question(`  ${C.bold}${C.brightYellow}Select [1-6]:${C.reset} `, async (choice) => {
    rl.close();
    switch (choice.trim()) {
      case "1": {
        if (!project) project = registerProject(process.cwd());
        await promptLaunchHarness(project);
        break;
      }
      case "2": {
        const all = listProjects();
        if (all.length > 0) {
          console.log(`\n  ${C.bold}Registered Workspaces in Central Store:${C.reset}`);
          all.forEach((p, idx) => console.log(`  [${idx + 1}] ${C.brightYellow}${p.name}${C.reset} (${p.path})`));
        }
        const created = registerProject(process.cwd());
        logSuccess(`Active workspace registered: '${created.name}'`);
        break;
      }
      case "3": {
        if (!project) project = registerProject(process.cwd());
        const ctx = synthesizeContext(project.path, project);
        console.log(`\n${C.dim}───────────────────────────────────────────────${C.reset}`);
        console.log(ctx);
        console.log(`${C.dim}───────────────────────────────────────────────${C.reset}`);
        break;
      }
      case "4": {
        if (!project) project = registerProject(process.cwd());
        const arts = listProjectArtifacts(project.id);
        if (arts.length === 0) {
          logInfo("No artifacts stored in KeyKing for this project yet.");
        } else {
          console.log(`\n  ${C.bold}Stored Artifacts for ${project.name}:${C.reset}`);
          arts.forEach(a => console.log(`  • ${C.brightYellow}${a.title}${C.reset} (${a.artifact_type})`));
        }
        break;
      }
      case "5": {
        const h = await checkProxyHealth();
        if (h.online) {
          logSuccess(`Proxy is ONLINE at http://127.0.0.1:8787 (${h.modelsCount} models ready)`);
        } else {
          logWarn("Proxy is OFFLINE. Starting KeyKing Desktop & Proxy Gateway...");
          await startGateway(true);
        }
        break;
      }
      case "6":
      case "q":
      case "exit":
        console.log(`\n  ${C.dim}Happy coding with KeyKing! 👑${C.reset}\n`);
        process.exit(0);
      default:
        console.log(`\n  ${C.brightRed}Invalid option.${C.reset}`);
        break;
    }
  });
}

async function promptLaunchHarness(project) {
  console.log(`\n  ${C.bold}Select AI Coding Harness:${C.reset}`);
  console.log(`  ${C.brightGreen}[1] Claude Code${C.reset} ${C.dim}(claude -p with primed context)${C.reset}`);
  console.log(`  ${C.brightCyan}[2] Aider${C.reset} ${C.dim}(aider)${C.reset}`);
  console.log(`  ${C.brightYellow}[3] OpenCode${C.reset} ${C.dim}(opencode)${C.reset}`);
  console.log(`  ${C.brightMagenta}[4] Codex${C.reset} ${C.dim}(codex)${C.reset}`);
  console.log(`  ${C.brightWhite}[5] Cursor${C.reset} ${C.dim}(cursor .)${C.reset}\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(`  ${C.bold}Harness [1-5, default 1]:${C.reset} `, (ans) => {
    rl.close();
    const map = { "1": "claude", "2": "aider", "3": "opencode", "4": "codex", "5": "cursor" };
    launchHarness(map[ans.trim()] || "claude", project.path, project);
  });
}

function printHelp() {
  console.log(`
${C.bold}${C.brightYellow}👑 KEYKING HELPER CLI (v4.0.0)${C.reset}
Zero-Footprint Workspace Hub & AI Coding Harness Manager

${C.bold}USAGE:${C.reset}
  keyking                     Launch interactive workspace TUI
  keyking dev                 Start KeyKing Desktop App & Local Gateway (:8787)
  keyking init [name]         Register current project in KeyKing central store
  keyking run [task]          Launch default harness with primed context
  keyking claude [args...]    Launch Claude Code routed through KeyKing
  keyking aider [args...]     Launch Aider routed through KeyKing
  keyking opencode [args...]  Launch OpenCode routed through KeyKing
  keyking codex [args...]     Launch Codex routed through KeyKing
  keyking status              Check proxy connection & active models
  keyking --help              Show this help message

${C.bold}STORAGE LOCATION:${C.reset}
  ~/.local/share/com.keyking.desktop/projects.json (Zero project dotfiles)
`);
}


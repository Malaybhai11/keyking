// apps/cli/src/harness.js — Universal AI Coding Harness Launcher & Proxy Wire

import { spawn } from "node:child_process";
import { buildKickoffPrompt } from "./context.js";
import { logInfo, logError, logWarn, C } from "./ui.js";

export function launchHarness(harnessName, projectDir, projectConfig, task = "", extraArgs = []) {
  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8787",
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || "kk-zero-config",
    OPENAI_BASE_URL: "http://127.0.0.1:8787/v1",
    OPENAI_API_KEY: process.env.OPENAI_API_KEY || "kk-zero-config",
    KEYKING_PROXY_URL: "http://127.0.0.1:8787",
  };

  // Clean AWS keys to prevent Claude Code defaulting to Bedrock
  delete env.AWS_PROFILE;
  delete env.AWS_ACCESS_KEY_ID;
  delete env.AWS_SECRET_ACCESS_KEY;
  delete env.AWS_REGION;

  const normalized = (harnessName || "claude").toLowerCase();

  switch (normalized) {
    case "claude":
    case "claude-code": {
      logInfo(`👑 Routing ${C.bold}Claude Code${C.reset} through KeyKing Gateway (http://127.0.0.1:8787)...`);
      
      const args = [
        "--settings",
        JSON.stringify({
          env: {
            CLAUDE_CODE_USE_BEDROCK: "0",
            CLAUDE_CODE_USE_VERTEX: "0"
          }
        }),
        ...extraArgs
      ];

      // If a task is given, prime with prompt
      if (task && task.trim()) {
        const primingPrompt = buildKickoffPrompt(projectDir, projectConfig, task);
        args.push("-p", primingPrompt);
      }

      return spawnHarness("claude", args, { cwd: projectDir, env });
    }

    case "aider": {
      logInfo(`👑 Routing ${C.bold}Aider${C.reset} through KeyKing Gateway (http://127.0.0.1:8787/v1)...`);
      const args = [
        "--openai-api-base", "http://127.0.0.1:8787/v1",
        "--openai-api-key", "kk-zero-config",
        ...extraArgs
      ];
      if (task && task.trim()) {
        args.push("--message", task.trim());
      }
      return spawnHarness("aider", args, { cwd: projectDir, env });
    }

    case "opencode": {
      logInfo(`👑 Routing ${C.bold}OpenCode${C.reset} through KeyKing Gateway...`);
      return spawnHarness("opencode", extraArgs, { cwd: projectDir, env });
    }

    case "codex": {
      logInfo(`👑 Routing ${C.bold}Codex${C.reset} through KeyKing Gateway...`);
      const args = [
        "-c", "model=\"gpt-4o\"",
        "-c", "model_provider=\"keyking\"",
        "-c", "model_providers.keyking={name=\"KeyKing\",base_url=\"http://127.0.0.1:8787/v1\",env_key=\"KEYKING_CODEX_API_KEY\",wire_api=\"responses\",requires_openai_auth=false,supports_websockets=false}",
        ...extraArgs
      ];
      env.KEYKING_CODEX_API_KEY = "kk-zero-config";
      env.KEYKING_CODEX_BASE_URL = "http://127.0.0.1:8787/v1";
      return spawnHarness("codex", args, { cwd: projectDir, env });
    }

    case "cursor": {
      logInfo(`👑 Opening ${C.bold}Cursor${C.reset} in workspace with KeyKing rules...`);
      return spawnHarness("cursor", [projectDir, ...extraArgs], { cwd: projectDir, env });
    }

    default: {
      logError(`Unknown harness "${harnessName}". Defaulting to Claude Code...`);
      return launchHarness("claude", projectDir, projectConfig, task, extraArgs);
    }
  }
}

function spawnHarness(bin, args, options) {
  const child = spawn(bin, args, {
    ...options,
    stdio: "inherit",
    shell: true
  });

  child.on("error", (err) => {
    if (err.code === "ENOENT") {
      logError(`Harness binary '${bin}' was not found in your PATH.`);
      logWarn(`Install it via npm or package manager (e.g. 'npm install -g @anthropic-ai/claude-code' or 'pip install aider-chat').`);
    } else {
      logError(`Failed to spawn harness ${bin}: ${err.message}`);
    }
  });

  return child;
}

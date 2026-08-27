// apps/cli/src/harness.js — AI Coding Harness Launcher with Automatic Context Injection

import { spawn } from "node:child_process";
import { syncOpencodeConfig, prepareOpencodeArgs } from "./opencode.js";
import { logInfo, logError, logWarn, logSuccess, C } from "./ui.js";

function generateSessionKey(projectId) {
  if (!projectId) return "kk-zero-config";
  const nonce = Math.random().toString(36).substring(2, 10);
  return `kk-proj-${projectId}-${nonce}`;
}

export async function launchHarness(harnessName, projectDir, projectConfig, task = "", extraArgs = []) {
  const sessionKey = generateSessionKey(projectConfig?.id);

  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8787",
    ANTHROPIC_API_KEY: sessionKey,
    OPENAI_BASE_URL: "http://127.0.0.1:8787/v1",
    OPENAI_API_KEY: sessionKey,
    KEYKING_PROXY_URL: "http://127.0.0.1:8787",
    KEYKING_SESSION_KEY: sessionKey,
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
      if (projectConfig?.name) {
        logInfo(`⚡ Automatic context injection enabled for workspace '${C.brightYellow}${projectConfig.name}${C.reset}'`);
      }
      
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

      return spawnHarness("claude", args, { cwd: projectDir, env });
    }

    case "aider": {
      logInfo(`👑 Routing ${C.bold}Aider${C.reset} through KeyKing Gateway (http://127.0.0.1:8787/v1)...`);
      if (projectConfig?.name) {
        logInfo(`⚡ Automatic context injection enabled for workspace '${C.brightYellow}${projectConfig.name}${C.reset}'`);
      }
      const args = [
        "--openai-api-base", "http://127.0.0.1:8787/v1",
        "--openai-api-key", sessionKey,
        ...extraArgs
      ];
      if (task && task.trim()) {
        args.push("--message", task.trim());
      }
      return spawnHarness("aider", args, { cwd: projectDir, env });
    }

    case "opencode": {
      logInfo(`👑 Routing ${C.bold}OpenCode${C.reset} through KeyKing Gateway (http://127.0.0.1:8787/v1)...`);
      
      try {
        const syncResult = await syncOpencodeConfig({
          baseUrl: "http://127.0.0.1:8787/v1",
          apiKey: sessionKey,
          defaultModel: "keyking/claude-3-7-sonnet"
        });
        logSuccess(`Registered 'keyking' provider in OpenCode config (${syncResult.modelCount} models available)`);
      } catch (err) {
        logWarn(`Could not auto-update OpenCode config: ${err.message}`);
      }

      const args = prepareOpencodeArgs(extraArgs, projectConfig);
      
      if (task && task.trim()) {
        args.push(task.trim());
      }

      logInfo(`Executing: ${C.dim}opencode ${args.join(" ")}${C.reset}`);
      return spawnHarness("opencode", args, { cwd: projectDir, env });
    }

    case "codex": {
      logInfo(`👑 Routing ${C.bold}Codex${C.reset} through KeyKing Gateway...`);
      const args = [
        "-c", "model=\"gpt-4o\"",
        "-c", "model_provider=\"keyking\"",
        "-c", `model_providers.keyking={name=\"KeyKing\",base_url=\"http://127.0.0.1:8787/v1\",env_key=\"KEYKING_CODEX_API_KEY\",wire_api=\"responses\",requires_openai_auth=false,supports_websockets=false}`,
        ...extraArgs
      ];
      env.KEYKING_CODEX_API_KEY = sessionKey;
      env.KEYKING_CODEX_BASE_URL = "http://127.0.0.1:8787/v1";
      return spawnHarness("codex", args, { cwd: projectDir, env });
    }

    case "cursor": {
      logInfo(`👑 Connecting ${C.bold}Cursor${C.reset} to KeyKing Gateway (http://127.0.0.1:8787/v1)...`);
      console.log(`\n  ${C.bold}Cursor AI Proxy Configuration:${C.reset}`);
      console.log(`  • ${C.brightYellow}Override OpenAI Base URL:${C.reset} http://127.0.0.1:8787/v1`);
      console.log(`  • ${C.brightYellow}OpenAI API Key:${C.reset} ${sessionKey}`);
      console.log(`  • ${C.brightYellow}AI Chat Shortcut:${C.reset} Cmd/Ctrl + L (auto-routes through 255+ KeyKing providers)\n`);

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

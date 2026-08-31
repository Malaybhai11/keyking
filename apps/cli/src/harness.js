// apps/cli/src/harness.js — AI Coding Harness Launcher with Automatic Context Injection

import { spawn } from "node:child_process";
import { syncOpencodeConfig, prepareOpencodeArgs } from "./opencode.js";
import { openSession, sealSession, listHandoffs, readHandoffSettings } from "./handoff.js";
import { logInfo, logError, logWarn, logSuccess, C } from "./ui.js";

function generateSessionKey(projectId) {
  if (!projectId) return "kk-zero-config";
  const nonce = Math.random().toString(36).substring(2, 10);
  return `kk-proj-${projectId}-${nonce}`;
}

export async function launchHarness(harnessName, projectDir, projectConfig, task = "", extraArgs = []) {
  const sessionKey = generateSessionKey(projectConfig?.id);
  const harnessLabel = (harnessName || "claude").toLowerCase();
  const session = { sessionKey, harness: harnessLabel, projectConfig, sealOnExit: true };

  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8787",
    ANTHROPIC_API_KEY: sessionKey,
    OPENAI_BASE_URL: "http://127.0.0.1:8787/v1",
    OPENAI_API_KEY: sessionKey,
    KEYKING_PROXY_URL: "http://127.0.0.1:8787",
    KEYKING_SESSION_KEY: sessionKey,
    CLAUDE_CODE_USE_BEDROCK: "0",
    CLAUDE_CODE_USE_VERTEX: "0",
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
      
      const args = [...extraArgs];

      return spawnHarness("claude", args, { cwd: projectDir, env }, session);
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
      return spawnHarness("aider", args, { cwd: projectDir, env }, session);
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
      return spawnHarness("opencode", args, { cwd: projectDir, env }, session);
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
      return spawnHarness("codex", args, { cwd: projectDir, env }, session);
    }

    case "cursor": {
      logInfo(`👑 Connecting ${C.bold}Cursor${C.reset} to KeyKing Gateway (http://127.0.0.1:8787/v1)...`);
      console.log(`\n  ${C.bold}Cursor AI Proxy Configuration:${C.reset}`);
      console.log(`  • ${C.brightYellow}Override OpenAI Base URL:${C.reset} http://127.0.0.1:8787/v1`);
      console.log(`  • ${C.brightYellow}OpenAI API Key:${C.reset} ${sessionKey}`);
      console.log(`  • ${C.brightYellow}AI Chat Shortcut:${C.reset} Cmd/Ctrl + L (auto-routes through 255+ KeyKing providers)\n`);

      return spawnHarness("cursor", [projectDir, ...extraArgs], { cwd: projectDir, env }, { ...session, sealOnExit: false });
    }

    default: {
      logError(`Unknown harness "${harnessName}". Defaulting to Claude Code...`);
      return launchHarness("claude", projectDir, projectConfig, task, extraArgs);
    }
  }
}

function spawnHarness(bin, args, options, session = {}) {
  const { sessionKey, harness, projectConfig, sealOnExit = true } = session;

  // Announce the launch before the agent's first request so the handoff's git
  // delta is anchored at launch, not at whenever the model happens to reply.
  if (sessionKey && harness) {
    openSession(sessionKey, harness).then((opened) => {
      if (!opened) return;
      const settings = readHandoffSettings();
      const prior = projectConfig?.id ? listHandoffs(projectConfig.id) : [];
      if (settings.enabled && prior.length) {
        const replayed = Math.min(settings.replay_count, prior.length);
        logInfo(`🔄 Replaying ${replayed} previous session handoff${replayed === 1 ? "" : "s"} into this session.`);
      }
    });
  }

  const child = spawn(bin, args, {
    ...options,
    stdio: "inherit",
    shell: true
  });

  // Seal on exit. This is the precise boundary — the proxy's idle sweeper only
  // has to cover crashes and clients launched outside a KeyKing wrapper.
  if (sessionKey && harness && sealOnExit) {
    let sealed = false;
    const seal = async (reason) => {
      if (sealed) return;
      sealed = true;
      const record = await sealSession(sessionKey, reason);
      if (record) {
        const commits = record.commits?.length || 0;
        const files = record.files_touched?.length || 0;
        logSuccess(
          `Session handoff sealed — ${commits} commit${commits === 1 ? "" : "s"}, ` +
          `${files} file${files === 1 ? "" : "s"} touched. The next session will resume from here.`
        );
        if (record.uncommitted) {
          logWarn("You left uncommitted work in the tree — it is recorded in the handoff.");
        }
      }
    };

    child.on("close", () => { seal("wrapper_exit"); });
    // A Ctrl-C reaches the child directly; this covers the parent being asked to stop.
    process.once("SIGINT", () => { seal("wrapper_exit"); });
    process.once("SIGTERM", () => { seal("wrapper_exit"); });
  }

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

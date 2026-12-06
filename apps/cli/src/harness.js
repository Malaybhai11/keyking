// apps/cli/src/harness.js — AI Coding Harness Launcher with Automatic Context Injection

import { spawn } from "node:child_process";
import { syncOpencodeConfig, prepareOpencodeArgs } from "./opencode.js";
import { DEFAULT_GATEWAY_ORIGIN, readHandoffGateway, openSession, sealSession, listHandoffs, readHandoffSettings } from "./handoff.js";
import { logInfo, logError, logWarn, logSuccess, C } from "./ui.js";

function generateSessionKey(projectId) {
  if (!projectId) return "kk-zero-config";
  const nonce = Math.random().toString(36).substring(2, 10);
  return `kk-proj-${projectId}-${nonce}`;
}

export async function launchHarness(harnessName, projectDir, projectConfig, task = "", extraArgs = []) {
  const sessionKey = generateSessionKey(projectConfig?.id);
  const harnessLabel = (harnessName || "claude").toLowerCase();
  const gateway = readHandoffGateway();
  const gatewayOrigin = gateway?.origin ?? DEFAULT_GATEWAY_ORIGIN;
  const gatewayApiUrl = `${gatewayOrigin}/v1`;
  const session = { gateway, sessionKey, harness: harnessLabel, projectConfig, sealOnExit: true };

  const env = {
    ...process.env,
    ANTHROPIC_BASE_URL: gatewayOrigin,
    ANTHROPIC_API_KEY: sessionKey,
    OPENAI_BASE_URL: gatewayApiUrl,
    OPENAI_API_KEY: sessionKey,
    KEYKING_PROXY_URL: gatewayOrigin,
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
      logInfo(`👑 Routing ${C.bold}Claude Code${C.reset} through KeyKing Gateway (${gatewayOrigin})...`);
      if (projectConfig?.name) {
        logInfo(`⚡ Automatic context injection enabled for workspace '${C.brightYellow}${projectConfig.name}${C.reset}'`);
      }
      
      const args = [...extraArgs];

      return spawnHarness("claude", args, { cwd: projectDir, env }, session);
    }

    case "aider": {
      logInfo(`👑 Routing ${C.bold}Aider${C.reset} through KeyKing Gateway (${gatewayApiUrl})...`);
      if (projectConfig?.name) {
        logInfo(`⚡ Automatic context injection enabled for workspace '${C.brightYellow}${projectConfig.name}${C.reset}'`);
      }
      const args = [
        "--openai-api-base", gatewayApiUrl,
        "--openai-api-key", sessionKey,
        ...extraArgs
      ];
      if (task && task.trim()) {
        args.push("--message", task.trim());
      }
      return spawnHarness("aider", args, { cwd: projectDir, env }, session);
    }

    case "opencode": {
      logInfo(`👑 Routing ${C.bold}OpenCode${C.reset} through KeyKing Gateway (${gatewayApiUrl})...`);
      
      try {
        const syncResult = await syncOpencodeConfig({
          baseUrl: gatewayApiUrl,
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
        "-c", `model_providers.keyking={name=\"KeyKing\",base_url=\"${gatewayApiUrl}\",env_key=\"KEYKING_CODEX_API_KEY\",wire_api=\"responses\",requires_openai_auth=false,supports_websockets=false}`,
        ...extraArgs
      ];
      env.KEYKING_CODEX_API_KEY = sessionKey;
      env.KEYKING_CODEX_BASE_URL = gatewayApiUrl;
      return spawnHarness("codex", args, { cwd: projectDir, env }, session);
    }

    case "cursor": {
      logInfo(`👑 Connecting ${C.bold}Cursor${C.reset} to KeyKing Gateway (${gatewayApiUrl})...`);
      console.log(`\n  ${C.bold}Cursor AI Proxy Configuration:${C.reset}`);
      console.log(`  • ${C.brightYellow}Override OpenAI Base URL:${C.reset} ${gatewayApiUrl}`);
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

async function spawnHarness(bin, args, options, session) {
  const { gateway, sessionKey, harness, projectConfig, sealOnExit } = session;

  // Announce the launch before the agent's first request so the handoff's git
  // delta is anchored at launch, not at whenever the model happens to reply.
  const opened = harness && await openSession(gateway, sessionKey, harness);
  if (opened) {
    const settings = readHandoffSettings();
    const prior = projectConfig?.id ? listHandoffs(projectConfig.id) : [];
    if (settings.enabled && settings.replay_enabled && prior.length) {
      const replayed = Math.min(settings.replay_count, prior.length);
      logInfo(`🔄 Replaying ${replayed} previous session handoff${replayed === 1 ? "" : "s"} into this session.`);
    }
  }

  const child = spawn(bin, args, {
    ...options,
    stdio: "inherit",
    shell: true
  });

  // Seal on exit. This is the precise boundary — the proxy's idle sweeper only
  // has to cover crashes and clients launched outside a KeyKing wrapper.
  if (gateway && projectConfig?.id && sealOnExit) {
    let sealed = false;
    const seal = async () => {
      if (sealed) return;
      sealed = true;
      const record = await sealSession(gateway, sessionKey);
      if (record) {
        const commits = record.commit_count;
        const files = record.file_count;
        logSuccess(
          `Session handoff sealed — ${commits} commit${commits === 1 ? "" : "s"}, ` +
          `${files} file${files === 1 ? "" : "s"} touched.`
        );
        if (record.has_uncommitted_work) {
          logWarn("You left uncommitted work in the tree — it is recorded in the handoff.");
        }
      }
    };

    const onInterrupt = () => { child.kill("SIGINT"); };
    const onTerminate = () => { child.kill("SIGTERM"); };
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    child.once("close", () => {
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", onTerminate);
      void seal();
    });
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

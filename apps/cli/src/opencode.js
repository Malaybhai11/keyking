// apps/cli/src/opencode.js — Automated OpenCode Provider Wire & Model Registry

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkProxyHealth } from "./proxy.js";

export function resolveOpencodeConfigPath() {
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const dir = path.join(xdg, "opencode");
  const jsonc = path.join(dir, "opencode.jsonc");
  if (fs.existsSync(jsonc)) return jsonc;
  return path.join(dir, "opencode.json");
}

const DEFAULT_KEYKING_MODELS = {
  "claude-3-7-sonnet": {
    name: "Claude 3.7 Sonnet (via KeyKing)",
    limit: { context: 200000, output: 64000 }
  },
  "claude-3-5-sonnet": {
    name: "Claude 3.5 Sonnet (via KeyKing)",
    limit: { context: 200000, output: 8192 }
  },
  "gpt-4o": {
    name: "GPT-4o (via KeyKing)",
    limit: { context: 128000, output: 16384 }
  },
  "gpt-4o-mini": {
    name: "GPT-4o Mini (via KeyKing)",
    limit: { context: 128000, output: 16384 }
  },
  "deepseek-chat": {
    name: "DeepSeek Chat V3 (via KeyKing)",
    limit: { context: 64000, output: 8192 }
  },
  "deepseek-reasoner": {
    name: "DeepSeek R1 Reasoner (via KeyKing)",
    limit: { context: 64000, output: 8192 }
  },
  "llama-3.3-70b-versatile": {
    name: "Llama 3.3 70B (via KeyKing)",
    limit: { context: 128000, output: 8192 }
  },
  "gemini-2.5-pro": {
    name: "Gemini 2.5 Pro (via KeyKing)",
    limit: { context: 1000000, output: 8192 }
  },
  "gemini-2.5-flash": {
    name: "Gemini 2.5 Flash (via KeyKing)",
    limit: { context: 1000000, output: 8192 }
  },
  "qwen-2.5-coder-32b": {
    name: "Qwen 2.5 Coder 32B (via KeyKing)",
    limit: { context: 32000, output: 8192 }
  }
};

export async function syncOpencodeConfig({
  baseUrl = "http://127.0.0.1:8787/v1",
  apiKey = "kk-zero-config",
  defaultModel = "keyking/claude-3-7-sonnet"
} = {}) {
  const configPath = resolveOpencodeConfigPath();
  const configDir = path.dirname(configPath);

  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  let config = {
    $schema: "https://opencode.ai/config.json",
    provider: {}
  };

  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      config = JSON.parse(raw);
    } catch {
      // Create fresh if unparseable
    }
  }

  if (!config.provider || typeof config.provider !== "object") {
    config.provider = {};
  }

  // Query live proxy for models
  const health = await checkProxyHealth();
  const models = { ...DEFAULT_KEYKING_MODELS };

  if (health.online && Array.isArray(health.models) && health.models.length > 0) {
    for (const m of health.models) {
      if (!models[m]) {
        models[m] = {
          name: `${m} (via KeyKing)`,
          limit: { context: 128000, output: 8192 }
        };
      }
    }
  }

  // Register or update 'keyking' provider
  config.provider.keyking = {
    npm: "@ai-sdk/openai-compatible",
    name: "KeyKing Gateway",
    options: {
      baseURL: baseUrl,
      apiKey: apiKey
    },
    models: models
  };

  // Set default model to keyking if not set or if pointing to an obsolete/free model
  if (!config.model || config.model.includes("tokenrouter") || config.model.includes("opencode/")) {
    config.model = defaultModel;
  }

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  return {
    configPath,
    modelCount: Object.keys(models).length,
    defaultModel: config.model
  };
}

export function prepareOpencodeArgs(extraArgs = [], projectConfig = {}) {
  const args = [...extraArgs];
  const hasModelFlag = args.includes("-m") || args.includes("--model");

  if (!hasModelFlag) {
    const targetModel = projectConfig?.default_model || "keyking/claude-3-7-sonnet";
    const fullModel = targetModel.includes("/") ? targetModel : `keyking/${targetModel}`;
    args.unshift("-m", fullModel);
  } else {
    // If user passed e.g. -m gpt-4o without provider prefix, prefix with keyking/
    const mIdx = args.indexOf("-m");
    const modelIdx = args.indexOf("--model");
    const idx = mIdx !== -1 ? mIdx + 1 : modelIdx + 1;
    if (idx < args.length && !args[idx].includes("/")) {
      args[idx] = `keyking/${args[idx]}`;
    }
  }

  return args;
}

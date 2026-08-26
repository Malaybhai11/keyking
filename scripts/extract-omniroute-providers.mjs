// keyking/scripts/extract-omniroute-providers.mjs
//
// Run with: npx tsx scripts/extract-omniroute-providers.mjs
//
// Imports OmniRoute's real REGISTRY object and constant metadata to produce
// a complete, unified providers.generated.json catalog for KeyKing.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const OMNI_DIR = "/home/malay/Data/Data/omniroute";
const OMNI_REGISTRY_PATH = path.join(OMNI_DIR, "open-sse/config/providers/index.ts");
const CONST_DIR = path.join(OMNI_DIR, "src/shared/constants/providers");

const CATEGORY_FILES = [
  { file: "apikey/frontier-labs.ts", cat: "frontier", label: "Frontier Labs" },
  { file: "apikey/inference-hosts.ts", cat: "inference", label: "Inference Acceleration" },
  { file: "apikey/regional.ts", cat: "regional", label: "Regional & Sovereign" },
  { file: "apikey/gateways.ts", cat: "gateways", label: "Gateways & Aggregators" },
  { file: "apikey/enterprise-cloud.ts", cat: "enterprise", label: "Enterprise Cloud" },
  { file: "apikey/specialty-media.ts", cat: "media", label: "Specialty & Media" },
  { file: "noauth.ts", cat: "noauth", label: "Free & No-Auth" },
  { file: "oauth.ts", cat: "oauth", label: "OAuth & CLI Bridge" },
  { file: "web-cookie.ts", cat: "web-cookie", label: "Web / Session" },
  { file: "local.ts", cat: "local", label: "Local & Self-Hosted" },
  { file: "search.ts", cat: "search", label: "Web Search" },
  { file: "audio.ts", cat: "audio", label: "Audio & TTS" },
];

async function main() {
  // 1. Ingest Constant Metadata (category, displayName, website, freeNote, color, authHint)
  const metaCatalog = {};
  for (const { file, cat, label } of CATEGORY_FILES) {
    const p = path.join(CONST_DIR, file);
    if (!fs.existsSync(p)) continue;
    const content = fs.readFileSync(p, "utf8");

    const entries = [...content.matchAll(/["\x27]?([a-zA-Z0-9_-]+)["\x27]?:\s*\{([\s\S]*?)\n\s*\},/g)];
    for (const [, key, body] of entries) {
      const idMatch = body.match(/id:\s*["\x27]([^"\x27]+)["\x27]/);
      const nameMatch = body.match(/name:\s*["\x27]([^"\x27]+)["\x27]/);
      const aliasMatch = body.match(/alias:\s*["\x27]([^"\x27]+)["\x27]/);
      const websiteMatch = body.match(/website:\s*["\x27]([^"\x27]+)["\x27]/);
      const hasFreeMatch = body.match(/hasFree:\s*(true|false)/);
      const freeNoteMatch = body.match(/freeNote:\s*["\x27]([^"\x27]+)["\x27]/);
      const colorMatch = body.match(/color:\s*["\x27]([^"\x27]+)["\x27]/);
      const authHintMatch = body.match(/authHint:\s*["\x27]([^"\x27]+)["\x27]/);
      const textIconMatch = body.match(/textIcon:\s*["\x27]([^"\x27]+)["\x27]/);

      const id = idMatch ? idMatch[1] : key;
      metaCatalog[id] = {
        name: nameMatch ? nameMatch[1] : id,
        alias: aliasMatch ? aliasMatch[1] : id,
        category: cat,
        category_label: label,
        website: websiteMatch ? websiteMatch[1] : null,
        has_free: hasFreeMatch ? hasFreeMatch[1] === "true" : false,
        free_note: freeNoteMatch ? freeNoteMatch[1] : null,
        color: colorMatch ? colorMatch[1] : "#6366F1",
        auth_hint: authHintMatch ? authHintMatch[1] : null,
        text_icon: textIconMatch ? textIconMatch[1] : id.slice(0, 2).toUpperCase(),
      };
    }
  }

  // 2. Import OmniRoute REGISTRY
  let REGISTRY;
  try {
    const mod = await import(OMNI_REGISTRY_PATH);
    REGISTRY = mod.REGISTRY;
  } catch (err) {
    console.error("Direct import failed, will try alternative loading:", err.message);
  }

  if (!REGISTRY || typeof REGISTRY !== "object") {
    throw new Error(
      "REGISTRY export not found — the omniroute source file may have changed shape. STOP and re-check Section 0.1 of the plan before continuing."
    );
  }

  // Only keep providers whose wire format KeyKing already knows how to speak
  const SUPPORTED_FORMATS = new Set(["openai", "claude"]);

  const out = {};
  let skipped = 0;

  for (const [id, entry] of Object.entries(REGISTRY)) {
    if (!SUPPORTED_FORMATS.has(entry.format)) {
      skipped++;
      continue;
    }
    // Skip providers with no baseUrl and no baseUrls
    if (!entry.baseUrl && !(entry.baseUrls && entry.baseUrls.length)) {
      skipped++;
      continue;
    }

    const meta = metaCatalog[id] || {};
    let customHeaders = { ...(entry.headers ?? {}) };
    if (id === "agentrouter" || entry.id === "agentrouter") {
      customHeaders = {
        ...customHeaders,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "claude-code-20250219,interleaved-thinking-2025-05-14,effort-2025-11-24",
        "anthropic-dangerous-direct-browser-access": "true",
        "x-app": "cli",
        "User-Agent": "claude-cli/2.1.219 (external, sdk-cli)",
      };
    }

    out[id] = {
      id: entry.id || id,
      name: meta.name || entry.id || id,
      alias: entry.alias ?? meta.alias ?? id,
      category: meta.category || "gateways",
      category_label: meta.category_label || "Gateways & Aggregators",
      website: meta.website || null,
      has_free: meta.has_free || false,
      free_note: meta.free_note || null,
      color: meta.color || "#6366F1",
      auth_hint: meta.auth_hint || null,
      text_icon: meta.text_icon || (entry.id || id).slice(0, 2).toUpperCase(),
      format: entry.format,
      base_url: entry.baseUrl ?? (entry.baseUrls && entry.baseUrls[0]) ?? "",
      auth_type: entry.authType ?? "apikey",
      auth_header: entry.authHeader ?? "bearer",
      auth_prefix: entry.authPrefix ?? null,
      headers: customHeaders,
      models: (entry.models ?? []).map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        context_length: m.contextLength ?? null,
      })),
    };
  }

  // 3. Custom additions that OmniRoute doesn't have (e.g. BazaarLink)
  out["bazaarlink"] = {
    id: "bazaarlink",
    name: "BazaarLink",
    alias: "bazaarlink",
    category: "gateways",
    category_label: "Gateways & Aggregators",
    website: "https://bazaarlink.ai",
    has_free: true,
    free_note: "Universal OpenAI-compatible routing and multimodal gateway",
    color: "#00B4D8",
    auth_hint: null,
    text_icon: "BL",
    format: "openai",
    base_url: "https://api.bazaarlink.ai/v1/chat/completions",
    auth_type: "apikey",
    auth_header: "bearer",
    auth_prefix: null,
    headers: {
      "HTTP-Referer": "https://keyking.ledgion.in",
      "X-Title": "KeyKing"
    },
    models: [
      {
        id: "openai/gpt-4o",
        name: "GPT-4o (via BazaarLink)",
        context_length: 128000
      },
      {
        id: "openai/gpt-4o-mini",
        name: "GPT-4o Mini (via BazaarLink)",
        context_length: 128000
      },
      {
        id: "anthropic/claude-sonnet-4.6",
        name: "Claude Sonnet 4.6 (via BazaarLink)",
        context_length: 200000
      },
      {
        id: "anthropic/claude-3-5-sonnet",
        name: "Claude 3.5 Sonnet (via BazaarLink)",
        context_length: 200000
      },
      {
        id: "google/gemini-2.5-flash",
        name: "Gemini 2.5 Flash (via BazaarLink)",
        context_length: 1048576
      },
      {
        id: "deepseek/deepseek-r1",
        name: "DeepSeek R1 (via BazaarLink)",
        context_length: 131072
      },
      {
        id: "meta/llama-3.3-70b-instruct",
        name: "Llama 3.3 70B (via BazaarLink)",
        context_length: 131072
      },
      {
        id: "qwen/qwen-2.5-coder-32b-instruct",
        name: "Qwen 2.5 Coder 32B (via BazaarLink)",
        context_length: 131072
      }
    ]
  };

  const outPath = path.join(
    REPO_ROOT,
    "packages/shared-types/providers.generated.json"
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  const desktopDataDir = path.join(REPO_ROOT, "apps/desktop/src/data");
  fs.mkdirSync(desktopDataDir, { recursive: true });
  const desktopOutPath = path.join(desktopDataDir, "providers.generated.json");
  fs.writeFileSync(desktopOutPath, JSON.stringify(out, null, 2));

  console.log(
    `✅ Successfully wrote ${Object.keys(out).length} providers to ${outPath} and ${desktopOutPath} (skipped ${skipped} unsupported-format/no-baseUrl providers)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

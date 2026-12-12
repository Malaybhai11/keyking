import type { MetadataRoute } from "next";

const baseUrl = "https://keyking.ledgion.in";

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = [
    ["", "daily", 1],
    ["/ai-api-key-manager", "weekly", 0.95],
    ["/security", "monthly", 0.9],
    ["/guides/claude-code", "weekly", 0.9],
    ["/compare/litellm", "monthly", 0.85],
    ["/docs", "weekly", 0.9],
    ["/docs/pro", "weekly", 0.8],
    ["/docs/pro/setup", "monthly", 0.7],
    ["/docs/pro/app/export", "monthly", 0.7],
    ["/docs/pro/app/vault", "monthly", 0.7],
    ["/docs/pro/app/priority", "monthly", 0.7],
    ["/docs/pro/app/proxy", "monthly", 0.7],
    ["/docs/pro/architecture", "monthly", 0.7],
    ["/docs/pro/zero-trust", "monthly", 0.7],
    ["/docs/pro/rate-limits", "monthly", 0.7],
    ["/docs/pro/tutorial-sdk", "weekly", 0.8],
    ["/docs/pro/tutorial-proxy", "weekly", 0.8],
    ["/docs/pro/sdk/client", "monthly", 0.7],
    ["/docs/pro/sdk/openai", "monthly", 0.7],
    ["/docs/pro/sdk/routing", "monthly", 0.7],
    ["/docs/pro/integrations/claude", "monthly", 0.75],
    ["/docs/pro/integrations/cursor", "monthly", 0.7],
    ["/use-cases", "weekly", 0.85],
    ["/download", "weekly", 0.85],
  ] as const;

  return pages.map(([path, changeFrequency, priority]) => ({
    url: `${baseUrl}${path}`,
    changeFrequency,
    priority,
  }));
}

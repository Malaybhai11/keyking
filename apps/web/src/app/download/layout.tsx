import type { Metadata } from "next";

const canonical = "https://keyking.ledgion.in/download";

export const metadata: Metadata = {
  title: { absolute: "Download KeyKing — Local AI Gateway & Encrypted Key Vault" },
  description:
    "Download KeyKing for Windows, macOS, or Linux. One local OpenAI-compatible endpoint for Claude Code, Cursor, Aider and Codex, with an AES-256-GCM encrypted on-device key vault and automatic provider failover. Free and open source.",
  alternates: { canonical },
  openGraph: {
    title: "KeyKing — Download",
    description: "Download KeyKing, the free local AI gateway with an encrypted key vault and automatic provider failover.",
    url: canonical,
    type: "website",
  },
};

export default function DownloadLayout({ children }: { children: React.ReactNode }) {
  return children;
}

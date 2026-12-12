import type { Metadata } from "next";
import { Space_Grotesk, Lexend } from "next/font/google";
import SiteDirectory from "@/components/SiteDirectory";
import { PHProvider } from "./providers";
import PostHogPageView from "./PostHogPageView";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({ variable: "--font-space-grotesk", subsets: ["latin"] });
const lexend = Lexend({ variable: "--font-lexend", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL("https://keyking.ledgion.in"),
  title: { default: "KeyKing | Local AI Gateway & TypeScript SDK", template: "%s | KeyKing" },
  description: "KeyKing routes LLM requests using your own provider keys, an encrypted local vault and a configurable fallback order.",
  applicationName: "KeyKing",
  authors: [{ name: "Ledgion", url: "https://ledgion.in" }],
  publisher: "Ledgion",
  category: "Developer Tools",
  // Resolve against the current route, never canonicalize every page to the homepage.
  alternates: { canonical: "./" },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-video-preview": -1, "max-image-preview": "large", "max-snippet": -1 },
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${spaceGrotesk.variable} ${lexend.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full flex flex-col font-body bg-neo-bg text-black overflow-x-hidden" suppressHydrationWarning>
        <PHProvider>
          <PostHogPageView />
          {children}
          <SiteDirectory />
        </PHProvider>
      </body>
    </html>
  );
}

import { Metadata } from "next";

export const metadata: Metadata = {
  title: {
    default: "KeyKing Documentation | AI Proxy & SDK Docs",
    template: "%s | KeyKing Docs",
  },
  description: "Official documentation for KeyKing. Learn how to configure the Desktop Proxy, Serverless SDK, and Priority Routing Rules with your own provider keys.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return children;
}

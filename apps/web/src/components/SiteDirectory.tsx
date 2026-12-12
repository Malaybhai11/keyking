import Link from "next/link";

const groups = {
  Product: [
    ["/download", "Desktop download"],
    ["/docs/pro/app/priority", "Priority routing"],
    ["/docs/pro/tutorial-proxy", "Local proxy"],
    ["/ai-api-key-manager", "API key manager"],
    ["/security", "Security model"],
  ],
  Developers: [
    ["/docs", "Documentation"],
    ["/docs/pro/tutorial-sdk", "TypeScript SDK"],
    ["/guides/claude-code", "Claude Code guide"],
    ["/compare/litellm", "KeyKing vs LiteLLM"],
    ["/use-cases", "Use cases"],
  ],
  Resources: [
    ["https://github.com/Malaybhai11/keyking", "GitHub"],
    ["https://github.com/Malaybhai11/keyking/releases/latest", "Latest release"],
    ["https://www.npmjs.com/package/keyking-sdk", "npm package"],
    ["/llms.txt", "LLM context"],
    ["/sitemap.xml", "XML sitemap"],
  ],
};

export default function SiteDirectory() {
  return (
    <footer className="border-t-[3px] border-black bg-[#fde047] text-black font-display">
      <div className="max-w-[1240px] w-[89%] mx-auto grid gap-y-10 gap-x-5 grid-cols-2 md:grid-cols-4 py-14">
        <div className="col-span-2 md:col-span-1">
          <Link className="text-4xl font-bold tracking-[-0.07em]" href="/">KeyKing</Link>
          <p className="mt-2 text-sm font-medium">An open-source project by <a className="underline" href="https://ledgion.in">Ledgion</a>.</p>
        </div>
        {Object.entries(groups).map(([label, links]) => (
          <nav key={label} aria-label={label} className="flex flex-col items-start">
            <h2 className="text-xs uppercase tracking-widest font-mono font-bold mb-3">{label}</h2>
            {links.map(([href, text]) => (
              <a key={href} href={href} className="text-sm font-medium py-1.5 hover:underline underline-offset-4">{text}</a>
            ))}
          </nav>
        ))}
      </div>
    </footer>
  );
}

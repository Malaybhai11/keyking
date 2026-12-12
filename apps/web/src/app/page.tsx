import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Download, Plus } from "lucide-react";
import mark from "./icon.png";
import { CopyLine, RouterDemo } from "./RouterDemo";
import s from "./landing.module.css";

const url = "https://keyking.ledgion.in";
const repo = "https://github.com/Malaybhai11/keyking";
const title = "KeyKing | Local AI Gateway & TypeScript SDK for LLM Failover";
const description = "Route AI requests with your own API keys. KeyKing pairs an encrypted local vault with an OpenAI-compatible proxy and a TypeScript SDK for server-side failover.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/" },
  openGraph: { type: "website", siteName: "KeyKing", url, title, description },
  twitter: { card: "summary_large_image", title, description },
};

const graph = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": url + "/#publisher", name: "Ledgion", url: "https://ledgion.in" },
    { "@type": "WebSite", "@id": url + "/#website", url, name: "KeyKing",
      alternateName: "KeyKing AI", publisher: { "@id": url + "/#publisher" } },
    { "@type": "SoftwareApplication", "@id": url + "/#software", name: "KeyKing",
      applicationCategory: "DeveloperApplication", url, description, operatingSystem: "Windows, macOS, Linux",
      downloadUrl: url + "/download", softwareHelp: url + "/docs", sameAs: [repo],
      publisher: { "@id": url + "/#publisher" } },
    { "@type": "SoftwareSourceCode", name: "keyking-sdk", codeRepository: repo + "/tree/main/apps/sdk",
      url: "https://www.npmjs.com/package/keyking-sdk", programmingLanguage: "TypeScript",
      isPartOf: { "@id": url + "/#software" } },
  ],
};

const questions = [
  ["What is KeyKing?", "KeyKing is a local AI gateway and API key manager. You supply the credentials and set the routing order. A desktop proxy serves coding tools, while the TypeScript SDK runs inside your server application."],
  ["Do I get free model access?", "No. KeyKing is open source, but it does not provide API credits. Each provider bills your account under its own pricing, limits and terms."],
  ["Does my prompt stay on my laptop?", "Not when you use a remote model. The desktop vault encrypts credentials at rest. The selected provider receives the request and its own credential. A fallback may send the prompt to a second provider, so only add routes you trust."],
  ["What happens if every route fails?", "The SDK returns an error to your app. Handle it with an explicit failure state. Invalid input and other non-retryable errors can stop the request before every route is tried."],
  ["What does Context Manager send?", "For configured projects, KeyKing can include a codebase brief with the first request in an agent session. Review what it contains before enabling it, especially when you use remote providers."],
  ["Can I deploy without the desktop proxy?", "Yes. Export the encrypted vault and put it and its password in separate server-side secrets. The SDK decrypts the vault in your runtime. Never ship these values to a browser."],
];

export default function Home() {
  return (
    <div className={s.home}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(graph) }} />
      <a className={s.skip} href="#main-content">Skip to content</a>
      <header className={s.header}>
        <div className={s.wrap}>
          <Link className={s.brand} href="/"><Image src={mark} alt="" width={42} height={37} unoptimized />KeyKing</Link>
          <nav aria-label="Primary">
            <a href="#features">How it works</a>
            <Link href="/security">Security</Link>
            <Link href="/docs">Docs</Link>
            <a href={repo}>GitHub <ArrowUpRight size={15} /></a>
          </nav>
          <Link className={s.navAction} href="/download">Download <Download size={16} /></Link>
        </div>
      </header>
      <main id="main-content">
        <div className={s.wrap}>
          <section className={s.hero} aria-labelledby="headline">
            <div className={s.pitch}>
              <div className={s.eyebrow}><span className={s.flag} />Open-source AI gateway</div>
              <h1 id="headline">One request.<br />A <span>backup</span> plan.</h1>
              <p>KeyKing routes AI requests through your own keys. If a provider hits a rate limit, the local proxy or SDK can try the next model you picked.</p>
              <div className={s.actions}>
                <Link className={s.solid} href="/download">Get KeyKing <Download size={18} /></Link>
                <Link className={s.outline} href="/docs/pro/tutorial-sdk">Use the SDK <ArrowUpRight size={19} /></Link>
              </div>
              <a href="#features" className={s.try}><ArrowDownRight size={17} />Which setup should I use?</a>
            </div>
            <RouterDemo />
          </section>
        </div>

        <div className={s.strip} id="catalog">
          <div className={s.wrap}>
            <span className={s.eyebrow}>Connect your tools</span>
            <Link href="/docs/pro/integrations/claude">Claude Code</Link>
            <Link href="/docs/pro/integrations/cursor">Cursor</Link>
            <Link href="/docs">Codex</Link>
            <Link href="/docs/pro/sdk/openai">OpenAI SDK</Link>
          </div>
        </div>

        <section id="features" className={s.wrap + " " + s.routes}>
          <div className={s.eyebrow}><span className={s.flag} />Getting started</div>
          <h2>Where does your code run?</h2>
          <div className={s.paths} id="comparison">
            <article>
              <span className={s.number}>01 / Desktop proxy</span>
              <h3>On my machine</h3>
              <p>Add provider keys to the encrypted vault. Start the local proxy and set your OpenAI-compatible client’s base URL to:</p>
              <CopyLine text="http://127.0.0.1:8787/v1" />
              <Link href="/docs/pro/tutorial-proxy">Set up the proxy <ArrowRight size={18} /></Link>
            </article>
            <article id="sdk">
              <span className={s.number}>02 / TypeScript SDK</span>
              <h3>On my server</h3>
              <p>Install the SDK. Store the encrypted vault export and password as server secrets. Your app routes requests without a running desktop proxy.</p>
              <CopyLine text="npm install keyking-sdk" />
              <Link href="/docs/pro/tutorial-sdk">Start with the SDK <ArrowRight size={18} /></Link>
            </article>
          </div>
        </section>

        <section className={s.product} id="dashboard-mockup">
          <div className={s.wrap}>
            <div>
              <div className={s.eyebrow}><span className={s.flag} />Priority routing</div>
              <h2>You pick what’s next.</h2>
              <p>Drag a model to the top of the desktop list to make it your first choice. Put a backup below it. The order is your Priority Ladder.</p>
              <p>In the SDK, set <code>routingRules</code> to list the provider and model pairs in order. Read <code>response._keyking</code> to see which route answered.</p>
              <Link href="/docs/pro/sdk/routing">Read the routing guide <ArrowRight size={18} /></Link>
            </div>
            <figure>
              <a href="/priority-routing.webp" aria-label="Open the full-size desktop routing screenshot"><Image src="/priority-routing.webp" alt="KeyKing desktop Priority Routing screen showing three draggable model rows in order." width={1440} height={990} unoptimized /></a>
              <figcaption>KeyKing desktop · Example configuration, not a live model list</figcaption>
            </figure>
          </div>
        </section>

        <section className={s.wrap + " " + s.faq} id="faq">
          <div>
            <div className={s.eyebrow}><span className={s.flag} />FAQ</div>
            <h2>Before you route.</h2>
            <Link href="/security">How KeyKing handles keys <ArrowUpRight size={18} /></Link>
          </div>
          <div>
            {questions.map(([q, a], i) => (
              <details key={q} open={i === 0} id={i === 1 ? "pricing" : i === 4 ? "context-manager" : undefined}>
                <summary>{q} <Plus size={20} /></summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

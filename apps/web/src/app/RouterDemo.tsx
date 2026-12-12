"use client";

import Image from "next/image";
import { Check, Copy, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import mark from "./icon.png";
import s from "./landing.module.css";

// Replay of keyking-sdk 3.1.1 with mocked HTTP responses; no browser-side keys.
// The provider/model pairs match the static examples in public/llms.txt.
const outcomes = {
  200: { name: "Healthy", note: "OpenAI answered on the first attempt." },
  429: { name: "Rate limit", note: "OpenAI hit a rate limit. Groq answered." },
  503: { name: "Outage", note: "OpenAI was unavailable. Groq answered." },
} as const;

export function RouterDemo() {
  const [status, setStatus] = useState<keyof typeof outcomes>(429);
  const [sequence, setSequence] = useState(0);
  const fallback = status !== 200;
  return (
    <section id="playground" aria-label="Replay an SDK request with simulated providers" className={s.console}>
      <div className={s.panel}>
        <div className={s.bar}>
          <span><i />Route simulator</span>
          <span>Mock providers</span>
        </div>
        <div className={s.board} key={sequence} aria-hidden="true">
          <svg viewBox="0 0 528 264" fill="none" strokeLinecap="round">
            <g stroke="#acada6" strokeWidth="1.4">
              <path d="M12 12h12m-6-6v12M504 12h12m-6-6v12M12 252h12m-6-6v12M504 252h12m-6-6v12"/>
              <path d="M0 98H30L49 117H97M0 166H30L49 147H97M170 112H214L266 60H326M170 152H214L266 204H326" />
            </g>
            <g stroke="#b4b4a9" strokeWidth="5">
              <path d="M0 132H176"/>
              <path d="M169 132H228L284 76H358M228 132L284 188H358"/>
            </g>
            <g strokeWidth="5">
              <path d="M0 132H176" stroke="#24241f" className={s.wire} pathLength="1" />
              <path d="M169 132H228L284 76H358" stroke={fallback ? "#dd4a28" : "#008546"} className={s.wire} pathLength="1" />
              {fallback && <path d="M228 132L284 188H358" stroke="#008546" className={s.wire} pathLength="1" />}
            </g>
            <circle cx="228" cy="132" r="7" fill="#24241f"/>
            {[76, 188].map(y => <circle key={y} cx="293" cy={y} r="5" fill="#fff" stroke="#24241f" strokeWidth="2"/>)}
          </svg>
          <div className={s.cap}><Image src={mark} alt="" width={109} height={95} unoptimized /></div>
          <div className={s.module} data-status={status}>
            <b>OpenAI <span>{status}</span></b><small>gpt-4o-mini</small><em>Primary</em>
          </div>
          <div className={s.module} data-status={fallback ? 200 : 0}>
            <b>Groq <span>{fallback ? "200" : "idle"}</span></b><small>llama-3.3-70b-versatile</small><em>Backup</em>
          </div>
        </div>
        <div className={s.controls} role="group" aria-label="Choose the first provider’s response">
          {([200, 429, 503] as const).map(value => (
            <button type="button" key={value} aria-pressed={status === value}
              onClick={() => { setStatus(value); setSequence(n => n + 1); }}>
              {outcomes[value].name}
            </button>
          ))}
          <button type="button" title="Replay" aria-label="Replay this route" onClick={() => setSequence(n => n + 1)}><RotateCcw size={17} /></button>
        </div>
      </div>
      <div className={s.result} aria-live="polite" aria-atomic="true">
        <span aria-hidden="true">↳</span> {outcomes[status].note}
        <span className={s.sr}> {fallback ? "Two attempts" : "One attempt"}, final response 200.</span>
      </div>
      <details className={s.receipt}>
        <summary>View SDK receipt</summary>
        <pre>{JSON.stringify({
          provider: fallback ? "Groq" : "OpenAI",
          model: fallback ? "llama-3.3-70b-versatile" : "gpt-4o-mini",
          fallback,
          attempts: [
            { provider: "OpenAI", model: "gpt-4o-mini", ok: !fallback, ...(fallback ? { status } : {}) },
            ...(fallback ? [{ provider: "Groq", model: "llama-3.3-70b-versatile", ok: true }] : []),
          ],
        }, null, 2)}</pre>
        <p>Selected fields from <code>response._keyking</code> · SDK 3.1.1 · simulated responses.</p>
      </details>
    </section>
  );
}

export function CopyLine({ text }: { text: string }) {
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copied");
    } catch {
      setNotice("Select and copy the text manually");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(""), 2500);
  }
  return (
    <div className={s.copy}>
      <code>{text}</code>
      <button type="button" aria-label={"Copy " + text} onClick={copy}>
        {notice === "Copied" ? <Check size={17} /> : <Copy size={17} />}
      </button>
      <span role="status">{notice}</span>
    </div>
  );
}

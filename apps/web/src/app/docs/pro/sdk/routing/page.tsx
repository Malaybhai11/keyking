import { sdkExample } from "@/app/docs/pro/sdk-example";
import type { Metadata } from "next";
import React from "react";
import { Zap, Activity } from "lucide-react";

export const metadata: Metadata = {
  title: "Smart Routing & Quotas",
  description: "Configure the SDK's Priority Ladder and see how quota tracking and circuit breakers handle provider rate limits and fallback.",
  alternates: { canonical: "https://keyking.ledgion.in/docs/pro/sdk/routing" },
};

export default function SDKRoutingPage() {
 return (
 <div className="space-y-12">
 <div className="space-y-6">
 <h1 className="font-display font-black text-4xl md:text-5xl uppercase tracking-tighter text-black ">
 Smart Routing & Quotas
 </h1>
 <p className="text-lg font-medium text-neutral-700 leading-relaxed border-l-[4px] border-[#ff6d00] pl-4">
 The SDK keeps in-memory routing state and can try another eligible key or model on a retryable failure. If no route succeeds, your application receives an error.
 </p>
 </div>

 <section className="space-y-6">
 <h2 className="font-display font-black text-2xl uppercase text-black flex items-center gap-3">
 <Zap className="w-6 h-6 text-[#fde047]" />
 The Priority Ladder (Zero-Trust Fallbacks)
 </h2>
 <p className="text-sm font-medium text-neutral-700 leading-relaxed">
 Set <code>routingRules</code> to replace automatic model mapping with an ordered list of provider and model pairs. Check model availability and configure credentials for each provider. A fallback may send the same prompt to another provider.
 </p>
 
 <div className="border-[3px] border-black bg-black p-6 relative group">
 <div className="absolute top-0 right-0 bg-[#00f0ff] text-black px-3 py-1 font-display font-bold text-[10px] uppercase tracking-widest border-l-[3px] border-b-[3px] border-black">
 TypeScript
 </div>
 <pre className="font-mono text-sm leading-relaxed text-[#eaeaea] overflow-x-auto pt-4">{sdkExample}</pre>
 </div>
 </section>

 <section className="space-y-6">
 <h2 className="font-display font-black text-2xl uppercase text-black flex items-center gap-3">
 <Activity className="w-6 h-6 text-[#ff2a85]" />
 Circuit Breaker
 </h2>
 <p className="text-sm font-medium text-neutral-700 leading-relaxed">
 A rate-limited key can enter a cooldown while another eligible key is tried. State is local to the SDK instance, not shared automatically across serverless workers. Inspect <code>response._keyking?.attempts</code> for the ordered list of attempts after a successful request.
 </p>
 </section>

 </div>
 );
}

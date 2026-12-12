import { sdkExample } from "@/app/docs/pro/sdk-example";
import type { Metadata } from "next";
import React from "react";
import { Package } from "lucide-react";

export const metadata: Metadata = {
  title: "SDK Integration Tutorial",
  description: "Follow step-by-step instructions to install the KeyKing SDK, configure your encrypted vault, and send your first request from a serverless app.",
  alternates: { canonical: "https://keyking.ledgion.in/docs/pro/tutorial-sdk" },
};

export default function TutorialSDKPage() {
 return (
 <div className="space-y-12">
 <div className="space-y-6">
 <h1 className="font-display font-black text-4xl md:text-5xl uppercase tracking-tighter text-black ">
 SDK Integration Tutorial
 </h1>
 <p className="text-lg font-medium text-neutral-700 leading-relaxed border-l-[4px] border-[#ff2a85] pl-4">
 Route a request from your Node.js application without running the desktop proxy. This example uses an OpenAI model first, with Groq as the backup.
 </p>
 </div>

 <section className="space-y-6">
 <h2 className="font-display font-black text-2xl uppercase text-black flex items-center gap-3">
 <Package className="w-6 h-6 text-[#fde047]" />
 Step-by-Step
 </h2>
 <div className="space-y-6">
 <div className="border-[3px] border-black p-6 bg-[#fcf6e6] ">
 <h3 className="font-display font-black text-xl uppercase mb-2 flex items-center gap-2">
 <span className="bg-[#ff6d00] text-black px-2 py-0.5 border-2 border-black">1</span>
 Export the Vault
 </h3>
 <p className="text-sm font-medium ">In the desktop app, add your authorized provider keys, export the encrypted vault and set an export password. The example below needs credentials for both providers.</p>
 </div>
 
 <div className="border-[3px] border-black p-6 bg-[#fcf6e6] ">
 <h3 className="font-display font-black text-xl uppercase mb-2 flex items-center gap-2">
 <span className="bg-[#9d4edd] text-white px-2 py-0.5 border-2 border-black">2</span>
 Set Environment Variables
 </h3>
 <p className="text-sm font-medium ">Store <span className="bg-black text-[#00e676] px-1 py-0.5 font-mono text-xs border border-black uppercase font-bold">KEYKING_VAULT</span> and <span className="bg-black text-[#00e676] px-1 py-0.5 font-mono text-xs border border-black uppercase font-bold">KEYKING_PASSWORD</span> as separate server-side secrets. Never expose either value in browser code, source control or logs.</p>
 </div>

 <div className="border-[3px] border-black p-6 bg-[#fcf6e6] ">
 <h3 className="font-display font-black text-xl uppercase mb-4 flex items-center gap-2">
 <span className="bg-[#ff2a85] text-white px-2 py-0.5 border-2 border-black">3</span>
 Install and send a request
 </h3>
 <p className="mb-4 text-sm">Run <code>npm install keyking-sdk</code>, then use this example in a server module:</p>
 <div className="border-[3px] border-black bg-black flex flex-col">
 <div className="border-b-[3px] border-black p-2 flex items-center justify-between bg-[#00f0ff]">
 <div className="flex gap-2">
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 </div>
 <span className="font-display font-black text-[10px] uppercase tracking-widest text-black">index.ts</span>
 </div>
 <pre className="font-mono text-sm leading-relaxed text-[#eaeaea] overflow-x-auto p-6 font-bold">{sdkExample}</pre>
 </div>
 <p className="text-sm leading-relaxed mt-5">Check both model IDs against your accounts first. The example makes a real request and can incur usage charges. On success, inspect <code>reply._keyking?.attempts</code> for the route history. Handle errors in your application if no eligible route succeeds.</p>
 </div>
 </div>
 </section>
 </div>
 );
}

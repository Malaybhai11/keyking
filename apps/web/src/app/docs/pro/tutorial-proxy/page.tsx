import type { Metadata } from "next";
import React from "react";
import { Play } from "lucide-react";

export const metadata: Metadata = {
  title: "Proxy Setup Tutorial",
  description: "Follow step-by-step instructions to start the KeyKing desktop proxy and connect a local Python or Node.js client to its OpenAI-compatible endpoint.",
  alternates: { canonical: "https://keyking.ledgion.in/docs/pro/tutorial-proxy" },
};

export default function TutorialProxyPage() {
 return (
 <div className="space-y-12">
 <div className="space-y-6">
 <h1 className="font-display font-black text-4xl md:text-5xl uppercase tracking-tighter text-black ">
 Proxy Setup Tutorial
 </h1>
 <p className="text-lg font-medium text-neutral-700 leading-relaxed border-l-[4px] border-[#00f0ff] pl-4">
 Connect a local Python or Node.js client to the OpenAI-compatible desktop proxy. Your provider keys stay in the vault instead of each project.
 </p>
 </div>

 <section className="space-y-6">
 <h2 className="font-display font-black text-2xl uppercase text-black flex items-center gap-3">
 <Play className="w-6 h-6 text-[#00e676]" />
 Step-by-Step
 </h2>
 <div className="space-y-6">
 <div className="border-[3px] border-black p-6 bg-[#fcf6e6] ">
 <h3 className="font-display font-black text-xl uppercase mb-2 flex items-center gap-2">
 <span className="bg-[#fde047] text-black px-2 py-0.5 border-2 border-black">1</span>
 Start the Proxy
 </h3>
 <p className="text-sm font-medium ">Open KeyKing, add your provider keys and start the proxy. Confirm it is running on port <span className="bg-black text-[#00e676] px-1 py-0.5 font-mono text-xs border border-black uppercase font-bold">8787</span> by default.</p>
 </div>
 
 <div className="border-[3px] border-black p-6 bg-[#fcf6e6] ">
 <h3 className="font-display font-black text-xl uppercase mb-2 flex items-center gap-2">
 <span className="bg-[#00f0ff] text-black px-2 py-0.5 border-2 border-black">2</span>
 Copy System Key
 </h3>
 <p className="text-sm font-medium ">On the dashboard, select Copy System Key. Store this local token in a private environment variable named KEYKING_SYSTEM_KEY. Keep it out of source control.</p>
 </div>

 <div className="border-[3px] border-black bg-[#fcf6e6] p-6">
 <h3 className="font-display font-black text-xl uppercase mb-4 flex items-center gap-2">
 <span className="bg-[#ff2a85] text-white px-2 py-0.5 border-2 border-black">3</span>
 Point your code to Localhost
 </h3>
 
 <div className="border-[3px] border-black bg-black flex flex-col">
 <div className="border-b-[3px] border-black p-2 flex items-center justify-between bg-[#00e676]">
 <div className="flex gap-2">
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 <div className="w-3 h-3 border-[2px] border-black bg-white"></div>
 </div>
 <span className="font-display font-black text-[10px] uppercase tracking-widest text-black">Terminal</span>
 </div>
 <pre className="font-mono text-sm bg-black text-[#00e676] p-6 font-bold overflow-x-auto">
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1{`\n`}
export OPENAI_API_KEY={'"$KEYKING_SYSTEM_KEY"'}{`\n`}
python test.py
 </pre>
 </div>
 </div>
 </div>
 </section>
 </div>
 );
}

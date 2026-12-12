export const sdkExample = `// Server-side only. Set KEYKING_VAULT and KEYKING_PASSWORD.
import { KeyKing } from "keyking-sdk";

const client = new KeyKing({
  routingRules: [
    { provider: "OpenAI", model: "gpt-4o-mini" },
    { provider: "Groq", model: "llama-3.3-70b-versatile" },
  ],
});

const reply = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Say ready." }],
});

console.log(reply._keyking?.provider, reply._keyking?.fallback);`;

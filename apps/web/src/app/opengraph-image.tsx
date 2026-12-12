import { ImageResponse } from "next/og";

export const alt = "KeyKing: local AI gateway and TypeScript SDK. Example: a 429 rate limit routes to a successful backup.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#fcf6e6", color: "#181914", width: "100%", height: "100%", padding: "68px 80px" }}>
      <div style={{ display: "flex", alignItems: "center", fontSize: 34 }}>
        <span style={{ background: "#fde047", padding: "6px 18px", marginRight: 24, border: "3px solid black", boxShadow: "5px 5px black" }}>KeyKing</span>
        Local AI gateway + TypeScript SDK
      </div>
      <div style={{ display: "flex", flexDirection: "column", fontSize: 112, letterSpacing: "-0.07em", lineHeight: 1.03 }}>
        <span>One request.</span>
        <span>A backup plan.</span>
      </div>
      <div style={{ display: "flex", fontSize: 32, alignItems: "center" }}>
        <span style={{ color: "#a4371c" }}>429 · Rate limit</span>
        <div style={{ width: 145, height: 10, background: "#090908", margin: "0 24px" }} />
        <span style={{ background: "#00e676", border: "3px solid black", padding: "4px 12px" }}>200 · Backup answered</span>
      </div>
    </div>, size
  );
}

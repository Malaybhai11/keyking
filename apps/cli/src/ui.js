// apps/cli/src/ui.js — Neo-Brutalist Terminal UI components for KeyKing CLI

export const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
  
  // Colors
  black: "\x1b[30m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  
  // Bright Colors
  brightRed: "\x1b[91m",
  brightGreen: "\x1b[92m",
  brightYellow: "\x1b[93m",
  brightBlue: "\x1b[94m",
  brightMagenta: "\x1b[95m",
  brightCyan: "\x1b[96m",
  brightWhite: "\x1b[97m",
  
  // Backgrounds
  bgBlack: "\x1b[40m",
  bgRed: "\x1b[41m",
  bgGreen: "\x1b[42m",
  bgYellow: "\x1b[43m",
  bgBlue: "\x1b[44m",
  bgMagenta: "\x1b[45m",
  bgCyan: "\x1b[46m",
  bgWhite: "\x1b[47m",
};

export function banner(proxyOnline = false, activeProject = null) {
  const statusBadge = proxyOnline 
    ? `${C.bgGreen}${C.black}${C.bold} ● PROXY ONLINE :8787 ${C.reset}`
    : `${C.bgRed}${C.brightWhite}${C.bold} ○ PROXY OFFLINE :8787 ${C.reset}`;

  const projectInfo = activeProject
    ? `${C.brightYellow}${C.bold}${activeProject.name}${C.reset} ${C.dim}(${activeProject.stack || "General"})${C.reset}`
    : `${C.dim}None (Run in project root to init)${C.reset}`;

  console.log(`
${C.bold}${C.brightYellow}  👑  K E Y K I N G   H E L P E R   C L I  ${C.reset}  ${statusBadge}
${C.dim}  ────────────────────────────────────────────────────────────────────────${C.reset}
  ${C.bold}Active Project :${C.reset} ${projectInfo}
  ${C.bold}Local Gateway  :${C.reset} ${C.brightCyan}http://127.0.0.1:8787${C.reset} ${C.dim}(255+ Providers Ready)${C.reset}
${C.dim}  ────────────────────────────────────────────────────────────────────────${C.reset}
`);
}

export function box(title, content, color = C.brightYellow) {
  const lines = Array.isArray(content) ? content : content.split("\n");
  const maxLen = Math.max(title.length + 4, ...lines.map(l => stripAnsi(l).length), 50);
  const topBorder = "┌─ " + title + " " + "─".repeat(Math.max(0, maxLen - title.length - 4)) + "┐";
  const btmBorder = "└" + "─".repeat(maxLen) + "┘";

  console.log(`${color}${topBorder}${C.reset}`);
  for (const line of lines) {
    const rawLen = stripAnsi(line).length;
    const padding = " ".repeat(Math.max(0, maxLen - rawLen - 2));
    console.log(`${color}│${C.reset} ${line}${padding} ${color}│${C.reset}`);
  }
  console.log(`${color}${btmBorder}${C.reset}`);
}

export function logSuccess(msg) {
  console.log(`  ${C.brightGreen}✔${C.reset} ${C.bold}${msg}${C.reset}`);
}

export function logInfo(msg) {
  console.log(`  ${C.brightCyan}ℹ${C.reset} ${msg}`);
}

export function logWarn(msg) {
  console.log(`  ${C.brightYellow}⚠${C.reset} ${C.yellow}${msg}${C.reset}`);
}

export function logError(msg) {
  console.log(`  ${C.brightRed}✖${C.reset} ${C.brightRed}${msg}${C.reset}`);
}

export function stripAnsi(str) {
  return str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}

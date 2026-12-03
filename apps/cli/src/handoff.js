// apps/cli/src/handoff.js — Session Handoff client for the KeyKing gateway.
//
// The wrapper knows two things the proxy cannot infer from an API key: which
// harness is running, and exactly when the agent process started and stopped.
// This module reports both, so the sealed handoff has accurate boundaries.

import fs from "node:fs";
import path from "node:path";
import { getCentralDataDir } from "./project.js";
import { logInfo, logWarn, C } from "./ui.js";

const GATEWAY = process.env.KEYKING_PROXY_URL || "http://127.0.0.1:8787";

export function getHandoffsFilePath() {
  return path.join(getCentralDataDir(), "handoffs.json");
}

export function getHandoffSettingsPath() {
  return path.join(getCentralDataDir(), "handoff_settings.json");
}

export function readHandoffSettings() {
  const defaults = {
    enabled: true,
    llm_summary_enabled: false,
    capture_objective: true,
    replay_count: 2,
    idle_timeout_secs: 1800,
    summary_model: "gpt-4o-mini",
  };
  try {
    const raw = fs.readFileSync(getHandoffSettingsPath(), "utf8");
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

export function listHandoffs(projectId) {
  try {
    const all = JSON.parse(fs.readFileSync(getHandoffsFilePath(), "utf8"));
    return all
      .filter((h) => h.project_id === projectId)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sealed_at - a.sealed_at);
  } catch {
    return [];
  }
}

async function postJson(route, payload, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${GATEWAY}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    // The gateway may not be running. Handoff is a convenience, never a blocker.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/// Announce a launch so the git delta is anchored before the agent touches anything.
export async function openSession(sessionKey, harness) {
  if (!sessionKey || !sessionKey.startsWith("kk-proj-")) return false;
  const res = await postJson("/session/open", { session_key: sessionKey, harness });
  return Boolean(res && res.opened);
}

/// Seal a finished session. Called on agent exit and by `keyking handoff seal`.
export async function sealSession(sessionKey, reason = "wrapper_exit") {
  if (!sessionKey || !sessionKey.startsWith("kk-proj-")) return null;
  const res = await postJson("/session/seal", { session_key: sessionKey, reason }, 30000);
  return res && res.sealed ? res.handoff : null;
}

export async function listLiveSessions() {
  try {
    const res = await fetch(`${GATEWAY}/session/live`);
    if (!res.ok) return [];
    const body = await res.json();
    return body.sessions || [];
  } catch {
    return [];
  }
}

function formatDuration(secs) {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatWhen(ts) {
  if (!ts) return "unknown";
  const then = new Date(ts * 1000);
  const ageSecs = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (ageSecs < 3600) return `${Math.floor(ageSecs / 60)}m ago`;
  if (ageSecs < 86400) return `${Math.floor(ageSecs / 3600)}h ago`;
  if (ageSecs < 7 * 86400) return `${Math.floor(ageSecs / 86400)}d ago`;
  return then.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/// Render a sealed handoff for the terminal.
export function renderHandoff(h, index) {
  const lines = [];
  const pin = h.pinned ? `${C.brightYellow}📌 ${C.reset}` : "";
  lines.push(
    `${pin}${C.bold}${index !== undefined ? `[${index}] ` : ""}${formatWhen(h.sealed_at)}${C.reset} ` +
      `${C.dim}·${C.reset} ${h.harness} ${C.dim}·${C.reset} ${formatDuration(h.sealed_at - h.started_at)} ` +
      `${C.dim}·${C.reset} ${h.turn_count} turns ${C.dim}·${C.reset} ${C.brightYellow}${h.branch_end || "non-git"}${C.reset}`
  );

  if (h.objective) lines.push(`    ${C.dim}Objective:${C.reset} ${h.objective}`);
  if (h.summary) lines.push(`    ${C.dim}Summary:${C.reset} ${h.summary}`);

  if (h.commits && h.commits.length) {
    lines.push(`    ${C.dim}Commits (${h.commits.length}):${C.reset}`);
    for (const c of h.commits.slice(0, 5)) lines.push(`      • ${c}`);
    if (h.commits.length > 5) lines.push(`      ${C.dim}…and ${h.commits.length - 5} more${C.reset}`);
  }

  if (h.diff_stat) lines.push(`    ${C.dim}Diff:${C.reset} ${h.diff_stat}`);

  if (h.uncommitted) {
    lines.push(`    ${C.brightYellow}⚠ Left uncommitted:${C.reset}`);
    for (const l of h.uncommitted.split("\n").slice(0, 6)) lines.push(`      ${l}`);
  }

  if (h.open_threads && h.open_threads.length) {
    lines.push(`    ${C.dim}Open threads:${C.reset}`);
    for (const t of h.open_threads.slice(0, 3)) lines.push(`      • ${t}`);
  }

  if (h.next_step) lines.push(`    ${C.bold}➡ Next:${C.reset} ${h.next_step}`);
  if (h.user_note) lines.push(`    ${C.brightYellow}📌 Note:${C.reset} ${h.user_note}`);

  return lines.join("\n");
}

/// `keyking handoff` — show this workspace's session timeline.
export async function printHandoffTimeline(project, limit = 5) {
  if (!project) {
    logWarn("No KeyKing workspace registered for this directory. Run 'keyking init' first.");
    return;
  }

  const settings = readHandoffSettings();
  if (!settings.enabled) {
    logWarn("Session handoff is currently disabled in KeyKing settings.");
  }

  const live = (await listLiveSessions()).filter((s) => s.project_id === project.id);
  if (live.length) {
    console.log(`\n${C.bold}Live sessions${C.reset}`);
    for (const s of live) {
      const age = Math.max(0, Math.floor(Date.now() / 1000) - s.started_at);
      console.log(
        `  ${C.brightYellow}●${C.reset} ${s.harness} ${C.dim}·${C.reset} running ${formatDuration(age)} ` +
          `${C.dim}·${C.reset} ${s.turn_count} turns${s.objective ? ` ${C.dim}·${C.reset} ${s.objective.slice(0, 60)}` : ""}`
      );
    }
  }

  const handoffs = listHandoffs(project.id);
  console.log(`\n${C.bold}Session handoffs for '${project.name}'${C.reset} ${C.dim}(${handoffs.length} stored)${C.reset}\n`);

  if (!handoffs.length) {
    logInfo("No sealed sessions yet. Run a harness through KeyKing and the next session will pick up where it left off.");
    return;
  }

  handoffs.slice(0, limit).forEach((h, i) => {
    console.log(renderHandoff(h, i + 1));
    console.log("");
  });

  const replayed = Math.min(settings.replay_count, handoffs.length);
  logInfo(`The next agent session in this workspace will automatically receive the top ${replayed} of these.`);
}

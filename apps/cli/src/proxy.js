// apps/cli/src/proxy.js — Communicates with KeyKing Local Proxy Daemon (:8787)

import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { execSync, spawn } from "node:child_process";
import { logSuccess, logInfo, logWarn, logError } from "./ui.js";

export const PROXY_BASE_URL = process.env.KEYKING_PROXY_URL || "http://127.0.0.1:8787";

export async function checkProxyHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${PROXY_BASE_URL}/v1/models`, { timeout: 1500 }, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          resolve({
            online: res.statusCode === 200,
            modelsCount: Array.isArray(json.data) ? json.data.length : 0,
            models: Array.isArray(json.data) ? json.data.slice(0, 10).map(m => m.id) : []
          });
        } catch {
          resolve({ online: res.statusCode === 200, modelsCount: 0, models: [] });
        }
      });
    });

    req.on("error", () => resolve({ online: false, modelsCount: 0, models: [] }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ online: false, modelsCount: 0, models: [] });
    });
  });
}

export function findDesktopBinary() {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";

  const possiblePaths = [
    // Linux / macOS user & system bin
    path.join(home, ".local", "bin", "keyking-desktop"),
    "/usr/local/bin/keyking-desktop",
    "/usr/bin/keyking-desktop",
    // macOS App Bundles
    "/Applications/Key King.app/Contents/MacOS/Key King",
    "/Applications/Key.King.app/Contents/MacOS/Key.King",
    path.join(home, "Applications", "Key King.app", "Contents", "MacOS", "Key King"),
    // Windows Paths
    path.join(localAppData, "keyking", "bin", "keyking-desktop.exe"),
    path.join(localAppData, "keyking", "bin", "keyking.exe"),
    path.join(localAppData, "Programs", "Key King", "Key King.exe"),
    path.join(localAppData, "Programs", "keyking", "keyking.exe"),
    path.join(programFiles, "Key King", "Key King.exe"),
    path.join(programFilesX86, "Key King", "Key King.exe"),
    // Local repo debug/release builds
    path.resolve("apps/desktop/src-tauri/target/release/keyking"),
    path.resolve("apps/desktop/src-tauri/target/debug/keyking"),
    path.resolve("apps/desktop/src-tauri/target/release/keyking.exe"),
    path.resolve("apps/desktop/src-tauri/target/debug/keyking.exe"),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) return p;
  }

  try {
    const cmd = process.platform === "win32" ? "where keyking-desktop.exe" : "which keyking-desktop";
    const found = execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (found && fs.existsSync(found)) return found;
  } catch {}

  return null;
}


export async function startGateway(detached = true) {
  const health = await checkProxyHealth();
  if (health.online) {
    logSuccess(`KeyKing Local Proxy is already ONLINE at http://127.0.0.1:8787 (${health.modelsCount} models ready)`);
    return true;
  }

  const desktopBin = findDesktopBinary();
  if (!desktopBin) {
    logError("Could not find KeyKing Desktop binary (keyking-desktop).");
    logInfo("Please install or reinstall KeyKing: curl -fsSL https://keyking.ledgion.in/install.sh | bash");
    return false;
  }

  logInfo(`Launching KeyKing Desktop & Gateway (${desktopBin})...`);
  const child = spawn(desktopBin, [], {
    detached: true,
    stdio: "ignore"
  });
  child.unref();

  // Poll for up to 5 seconds to confirm startup
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 250));
    const h = await checkProxyHealth();
    if (h.online) {
      logSuccess(`KeyKing Local Proxy is now ONLINE at http://127.0.0.1:8787 (${h.modelsCount} models ready)`);
      return true;
    }
  }

  logWarn("KeyKing Desktop was launched, but proxy port 8787 is still initializing. Check the desktop app window.");
  return false;
}

export async function fetchProxyLogs(limit = 10) {
  // Queries local daemon for recent routing telemetry if endpoint is exposed
  return new Promise((resolve) => {
    const req = http.get(`${PROXY_BASE_URL}/v1/metrics`, { timeout: 1500 }, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          resolve(json);
        } catch {
          resolve(null);
        }
      });
    });

    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}


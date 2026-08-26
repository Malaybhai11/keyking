// apps/cli/src/proxy.js — Communicates with KeyKing Local Proxy Daemon (:8787)

import http from "node:http";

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

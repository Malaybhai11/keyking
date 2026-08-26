// apps/cli/src/artifacts.js — Centralized Project Artifacts Store (Zero-Footprint)

import fs from "node:fs";
import path from "node:path";
import { getCentralDataDir } from "./project.js";

export function getArtifactsFilePath() {
  const dir = getCentralDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "artifacts.json");
}

export function listAllArtifacts() {
  const file = getArtifactsFilePath();
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  }
  return [];
}

export function listProjectArtifacts(projectId) {
  const all = listAllArtifacts();
  return all.filter(a => a.project_id === projectId);
}

export function saveArtifact(projectId, title, content, type = "plan") {
  const all = listAllArtifacts();
  const now = Math.floor(Date.now() / 1000);
  const newArtifact = {
    id: "art_" + Math.random().toString(36).substring(2, 10),
    project_id: projectId,
    artifact_type: type,
    title,
    content,
    created_at: now,
    updated_at: now
  };
  all.push(newArtifact);
  fs.writeFileSync(getArtifactsFilePath(), JSON.stringify(all, null, 2), "utf8");
  return newArtifact;
}

export function deleteArtifact(artifactId) {
  const all = listAllArtifacts();
  const filtered = all.filter(a => a.id !== artifactId);
  fs.writeFileSync(getArtifactsFilePath(), JSON.stringify(filtered, null, 2), "utf8");
}

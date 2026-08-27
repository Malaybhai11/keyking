import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export function getCentralDataDir() {
  const home = os.homedir();
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "com.keyking.desktop");
  } else if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "com.keyking.desktop");
  } else {
    // Linux / Unix
    return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "com.keyking.desktop");
  }
}

export function getProjectsFilePath() {
  const dir = getCentralDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "projects.json");
}

export function listProjects() {
  const file = getProjectsFilePath();
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  }
  return [];
}

export function findProjectForPath(targetPath = process.cwd()) {
  const resolved = path.resolve(targetPath);
  const projects = listProjects();
  // Exact match or closest parent
  let bestMatch = null;
  for (const p of projects) {
    const pPath = path.resolve(p.path);
    if (resolved === pPath) {
      return p;
    }
    if (resolved.startsWith(pPath + path.sep)) {
      if (!bestMatch || pPath.length > bestMatch.path.length) {
        bestMatch = p;
      }
    }
  }
  return bestMatch;
}

function getInitialTechStack(dir) {
  if (fs.existsSync(path.join(dir, "Cargo.toml"))) return "Rust / Cargo";
  if (fs.existsSync(path.join(dir, "package.json"))) return "Node.js";
  if (fs.existsSync(path.join(dir, "pyproject.toml")) || fs.existsSync(path.join(dir, "requirements.txt"))) return "Python";
  if (fs.existsSync(path.join(dir, "go.mod"))) return "Go";
  return "General Codebase";
}

export function registerProject(targetDir = process.cwd(), name = null, harness = "claude") {
  const resolvedDir = path.resolve(targetDir);
  const projectName = name || path.basename(resolvedDir);
  const stack = getInitialTechStack(resolvedDir);
  const projects = listProjects();

  const now = Math.floor(Date.now() / 1000);
  const existingIdx = projects.findIndex(p => path.resolve(p.path) === resolvedDir);

  const projectRecord = {
    id: existingIdx >= 0 ? projects[existingIdx].id : "prj_" + Math.random().toString(36).substring(2, 10),
    name: projectName,
    path: resolvedDir,
    tech_stack: stack,
    default_harness: harness,
    preferred_model: "claude-3-7-sonnet",
    active_goal: "Building and optimizing application features with zero-trust local routing.",
    created_at: existingIdx >= 0 ? projects[existingIdx].created_at : now,
    updated_at: now
  };

  if (existingIdx >= 0) {
    projects[existingIdx] = projectRecord;
  } else {
    projects.push(projectRecord);
  }

  const file = getProjectsFilePath();
  fs.writeFileSync(file, JSON.stringify(projects, null, 2), "utf8");
  return projectRecord;
}

export function deleteProject(projectId) {
  const projects = listProjects();
  const filtered = projects.filter(p => p.id !== projectId);
  fs.writeFileSync(getProjectsFilePath(), JSON.stringify(filtered, null, 2), "utf8");
}

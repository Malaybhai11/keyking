// apps/desktop/src-tauri/src/proxy/handoff.rs
// Session Context Handoff — temporal memory for KeyKing workspaces.
//
// The context assembler (context.rs) answers "what does this repo look like right now?".
// This module answers "what happened last time an agent worked here?" — it seals a
// finished agent session into a durable, replayable record and feeds the most recent
// records back into the next session's briefing.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// Hard cap on stored records per project. Pinned records are exempt.
pub const MAX_HANDOFFS_PER_PROJECT: usize = 20;
/// How many sealed sessions are replayed into a new session by default.
pub const DEFAULT_REPLAY_COUNT: usize = 2;
/// Seal a live session after this much silence when no wrapper exit arrives.
pub const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 1800; // 30 minutes
/// Per-record cap when rendering handoffs into an injected context block.
pub const MAX_HANDOFF_BODY_CHARS: usize = 700;
/// Sessions shorter than this with no git delta are dropped rather than stored.
pub const MIN_MEANINGFUL_SESSION_SECS: u64 = 20;

/// Owned-value wrapper over the context module's session-key parser, for callers
/// that cannot hold a borrow of the key string.
pub fn parse_project_session_key_owned(key: &str) -> Option<(String, String)> {
    crate::proxy::context::parse_project_session_key(key)
        .map(|(pid, nonce)| (pid.to_string(), nonce.to_string()))
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// User-tunable handoff behaviour, stored beside the other vault JSON files.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HandoffSettings {
    /// Master switch. When false, nothing is captured, sealed, or replayed.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Spend one cheap LLM call at seal time to write the narrative fields.
    /// Opt-in because this sends handoff data to the configured model provider.
    #[serde(default)]
    pub llm_summary_enabled: bool,
    /// Keep the opening instruction in the local record.
    #[serde(default = "default_true")]
    pub capture_objective: bool,
    /// Opt in to including handoffs in later model requests.
    #[serde(default)]
    pub replay_enabled: bool,
    #[serde(default = "default_replay_count")]
    pub replay_count: usize,
    #[serde(default = "default_idle_timeout")]
    pub idle_timeout_secs: u64,
    /// Model used for the narrative pass; routed through KeyKing like any other call.
    #[serde(default = "default_summary_model")]
    pub summary_model: String,
}

fn default_true() -> bool { true }
fn default_replay_count() -> usize { DEFAULT_REPLAY_COUNT }
fn default_idle_timeout() -> u64 { DEFAULT_IDLE_TIMEOUT_SECS }
fn default_summary_model() -> String { "gpt-4o-mini".to_string() }

impl Default for HandoffSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            llm_summary_enabled: false,
            capture_objective: true,
            replay_enabled: false,
            replay_count: DEFAULT_REPLAY_COUNT,
            idle_timeout_secs: DEFAULT_IDLE_TIMEOUT_SECS,
            summary_model: default_summary_model(),
        }
    }
}

#[derive(Clone, Copy)]
pub struct HandoffReplay<'a> {
    pub file: &'a Path,
    pub count: usize,
    pub include_objective: bool,
}

impl HandoffSettings {
    pub fn replay<'a>(&self, file: &'a Path) -> Option<HandoffReplay<'a>> {
        (self.enabled && self.replay_enabled).then_some(HandoffReplay {
            file,
            count: self.replay_count,
            include_objective: self.capture_objective,
        })
    }

    /// Clamp user-supplied values into ranges the injector can actually afford.
    pub fn sanitized(mut self) -> Self {
        self.replay_count = self.replay_count.clamp(1, 5);
        self.idle_timeout_secs = self.idle_timeout_secs.clamp(60, 86_400);
        if self.summary_model.trim().is_empty() {
            self.summary_model = default_summary_model();
        }
        self
    }
}

pub fn settings_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("handoff_settings.json")
}

pub fn load_settings(data_dir: &Path) -> HandoffSettings {
    let path = settings_path(data_dir);
    if !path.exists() {
        return HandoffSettings::default();
    }
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|c| serde_json::from_str::<HandoffSettings>(&c).ok())
        .unwrap_or_default()
        .sanitized()
}

pub fn save_settings(data_dir: &Path, settings: &HandoffSettings) -> Result<(), String> {
    write_private_json(&settings_path(data_dir), settings)
}

/// Save user-private JSON by replacing it only after the full new file is written.
pub(super) fn write_private_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file().set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    serde_json::to_writer_pretty(&mut temp, value).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|err| err.error.to_string())?;
    Ok(())
}

/// A session that is currently in flight, tracked in proxy memory.
#[derive(Debug, Clone)]
pub struct LiveSession {
    pub id: String,
    pub session_key: String,
    pub project_id: String,
    pub project_name: String,
    pub project_path: String,
    pub harness: String,
    pub started_at: u64,
    pub last_seen_at: u64,
    pub turn_count: u32,
    pub models_used: Vec<String>,
    /// git HEAD sha at the moment the session opened — the anchor for the delta.
    pub head_at_start: String,
    pub branch_at_start: String,
    /// The session's opening instruction — what the user actually asked for.
    pub objective: Option<String>,
    /// Most recent user turn, used only to steer the opt-in narrative pass.
    pub last_user_message: Option<String>,
}

impl LiveSession {
    pub fn open(
        session_key: &str,
        project_id: &str,
        project_name: &str,
        project_path: &Path,
        harness: &str,
    ) -> Self {
        let now = now_secs();
        let (head, branch) = read_head_and_branch(project_path);
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            session_key: session_key.to_string(),
            project_id: project_id.to_string(),
            project_name: project_name.to_string(),
            project_path: project_path.to_string_lossy().to_string(),
            harness: harness.to_string(),
            started_at: now,
            last_seen_at: now,
            turn_count: 0,
            models_used: Vec::new(),
            head_at_start: head,
            branch_at_start: branch,
            objective: None,
            last_user_message: None,
        }
    }

    /// Record the user-authored text of a turn. The first one is kept as the
    /// session objective; the latest is kept to steer the narrative pass.
    pub fn observe_user_text(&mut self, text: &str, capture_objective: bool, keep_latest: bool) {
        if !capture_objective {
            self.objective = None;
            self.last_user_message = None;
            return;
        }
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return;
        }
        let clipped: String = trimmed.chars().take(400).collect();
        if self.objective.is_none() {
            self.objective = Some(clipped.clone());
        }
        self.last_user_message = keep_latest.then_some(clipped);
    }

    /// Record activity on this session. Called on every proxied request.
    pub fn touch(&mut self, model: Option<&str>) {
        self.last_seen_at = now_secs();
        self.turn_count = self.turn_count.saturating_add(1);
        if let Some(m) = model {
            let m = m.trim();
            if !m.is_empty() && !self.models_used.iter().any(|x| x == m) && self.models_used.len() < 8 {
                self.models_used.push(m.to_string());
            }
        }
    }

    pub fn is_idle(&self, timeout_secs: u64, now: u64) -> bool {
        now.saturating_sub(self.last_seen_at) >= timeout_secs
    }
}

/// A sealed, durable record of one finished agent session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandoffRecord {
    pub id: String,
    pub project_id: String,
    pub session_key: String,
    pub harness: String,
    pub started_at: u64,
    pub sealed_at: u64,
    /// "wrapper_exit" | "idle_timeout" | "manual"
    pub seal_reason: String,
    pub branch_start: String,
    pub branch_end: String,
    pub commits: Vec<String>,
    pub files_touched: Vec<String>,
    pub diff_stat: String,
    pub uncommitted: String,
    pub turn_count: u32,
    pub models_used: Vec<String>,
    /// What the session set out to do, taken from its first user turn.
    #[serde(default)]
    pub objective: Option<String>,
    /// Narrative fields — only populated when the opt-in LLM pass runs.
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub open_threads: Vec<String>,
    #[serde(default)]
    pub next_step: Option<String>,
    /// Free-text note the user can attach from the desktop UI or CLI.
    #[serde(default)]
    pub user_note: Option<String>,
    /// Pinned records are always replayed and never evicted by the retention cap.
    #[serde(default)]
    pub pinned: bool,
}

impl HandoffRecord {
    pub fn duration_secs(&self) -> u64 {
        self.sealed_at.saturating_sub(self.started_at)
    }

    /// A session with no commits, no touched files and no narrative taught the next
    /// agent nothing — it is noise in the timeline.
    pub fn is_substantive(&self) -> bool {
        !self.commits.is_empty()
            || !self.files_touched.is_empty()
            || self.summary.is_some()
            || self.objective.is_some()
            || self.user_note.is_some()
            || (self.turn_count > 1 && self.duration_secs() >= MIN_MEANINGFUL_SESSION_SECS)
    }
}

// ---------------------------------------------------------------------------
// Git delta capture
// ---------------------------------------------------------------------------

fn git(project_dir: &Path, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(project_dir)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Read the current HEAD sha and branch name. Returns empty strings outside a repo.
pub fn read_head_and_branch(project_dir: &Path) -> (String, String) {
    let head = git(project_dir, &["rev-parse", "HEAD"]).unwrap_or_default();
    let branch = git(project_dir, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default();
    (head, branch)
}

/// The deterministic half of a handoff: exactly what changed on disk during the session.
#[derive(Debug, Clone, Default)]
pub struct GitDelta {
    pub branch_end: String,
    pub commits: Vec<String>,
    pub files_touched: Vec<String>,
    pub diff_stat: String,
    pub uncommitted: String,
}

pub fn capture_git_delta(project_dir: &Path, head_at_start: &str) -> GitDelta {
    let (head_now, branch_end) = read_head_and_branch(project_dir);
    if head_now.is_empty() {
        // Not a git repository — nothing deterministic to capture.
        return GitDelta::default();
    }

    let mut delta = GitDelta {
        branch_end,
        ..Default::default()
    };

    // Commits landed during the session. Skipped when HEAD never moved, and when the
    // start anchor is unknown (session opened before we could read HEAD).
    if !head_at_start.is_empty() && head_at_start != head_now {
        let range = format!("{}..{}", head_at_start, head_now);
        if let Some(log) = git(project_dir, &["log", "--oneline", "-n", "20", &range]) {
            delta.commits = log.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
        }
        if let Some(names) = git(project_dir, &["diff", "--name-only", &range]) {
            delta.files_touched = names.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
        }
        if let Some(stat) = git(project_dir, &["diff", "--shortstat", &range]) {
            delta.diff_stat = stat;
        }
    }

    // Work left dirty in the tree — the single most useful thing for the next session,
    // because it is literally where the last one stopped mid-thought.
    if let Some(status) = git(project_dir, &["status", "--short"]) {
        if !status.is_empty() {
            let lines: Vec<&str> = status.lines().take(15).collect();
            delta.uncommitted = lines.join("\n");
            for line in status.lines().take(30) {
                let file = line.get(3..).unwrap_or("").trim().to_string();
                if !file.is_empty() && !delta.files_touched.contains(&file) {
                    delta.files_touched.push(file);
                }
            }
        }
    }

    if delta.files_touched.len() > 25 {
        delta.files_touched.truncate(25);
    }

    delta
}

/// Seal a live session into a durable record using only local git + observed traffic.
pub fn seal_session(live: &LiveSession, reason: &str) -> HandoffRecord {
    let project_dir = std::path::PathBuf::from(&live.project_path);
    let delta = capture_git_delta(&project_dir, &live.head_at_start);

    HandoffRecord {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: live.project_id.clone(),
        session_key: live.session_key.clone(),
        harness: live.harness.clone(),
        started_at: live.started_at,
        sealed_at: now_secs(),
        seal_reason: reason.to_string(),
        branch_start: live.branch_at_start.clone(),
        branch_end: if delta.branch_end.is_empty() {
            live.branch_at_start.clone()
        } else {
            delta.branch_end.clone()
        },
        commits: delta.commits,
        files_touched: delta.files_touched,
        diff_stat: delta.diff_stat,
        uncommitted: delta.uncommitted,
        turn_count: live.turn_count,
        models_used: live.models_used.clone(),
        objective: live.objective.clone(),
        summary: None,
        open_threads: Vec::new(),
        next_step: None,
        user_note: None,
        pinned: false,
    }
}

// ---------------------------------------------------------------------------
// Persistence — handoffs.json alongside projects.json / artifacts.json
// ---------------------------------------------------------------------------

pub fn load_handoffs(file: &Path) -> Result<Vec<HandoffRecord>, String> {
    match std::fs::read(file) {
        Ok(content) => serde_json::from_slice(&content).map_err(|e| e.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.to_string()),
    }
}

pub fn update_handoffs<T>(
    file: &Path,
    edit: impl FnOnce(&mut Vec<HandoffRecord>) -> Result<T, String>,
) -> Result<T, String> {
    let lock_file = file.with_extension("lock");
    if let Some(parent) = lock_file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_file)
        .map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
    let mut records = load_handoffs(file)?;
    let updated = edit(&mut records)?;
    write_private_json(file, &records)?;
    Ok(updated)
}

/// Drop the oldest unpinned records for `project_id` beyond the retention cap.
pub fn enforce_retention(records: &mut Vec<HandoffRecord>, project_id: &str) {
    let mut unpinned: Vec<(usize, u64)> = records
        .iter()
        .enumerate()
        .filter(|(_, r)| r.project_id == project_id && !r.pinned)
        .map(|(i, r)| (i, r.sealed_at))
        .collect();

    if unpinned.len() <= MAX_HANDOFFS_PER_PROJECT {
        return;
    }

    // Oldest first, then drop the excess.
    unpinned.sort_by_key(|(_, sealed_at)| *sealed_at);
    let excess = unpinned.len() - MAX_HANDOFFS_PER_PROJECT;
    let mut doomed: Vec<usize> = unpinned.into_iter().take(excess).map(|(i, _)| i).collect();
    doomed.sort_unstable_by(|a, b| b.cmp(a)); // remove from the back so indices stay valid
    for idx in doomed {
        records.remove(idx);
    }
}

/// Append a sealed record, replacing any earlier record with the same session key
/// (a manual seal followed by a wrapper exit must not double-post the same session).
pub fn persist_handoff(file: &Path, record: HandoffRecord) -> Result<HandoffRecord, String> {
    update_handoffs(file, |records| {
        if let Some(existing) = records.iter_mut().find(|r| r.session_key == record.session_key) {
            *existing = HandoffRecord {
                id: existing.id.clone(),
                pinned: existing.pinned,
                user_note: existing.user_note.clone().or(record.user_note),
                ..record
            };
            return Ok(existing.clone());
        }

        records.push(record.clone());
        enforce_retention(records, &record.project_id);
        Ok(record)
    })
}

pub(super) fn persist_narrative(
    file: &Path,
    mut original: HandoffRecord,
    enriched: HandoffRecord,
) -> Result<Option<HandoffRecord>, String> {
    update_handoffs(file, |records| {
        let Some(current) = records.iter_mut().find(|r| r.id == original.id) else {
            return Ok(None);
        };
        original.pinned = current.pinned;
        original.user_note = current.user_note.clone();
        if *current != original {
            return Ok(None);
        }
        current.summary = enriched.summary;
        current.open_threads = enriched.open_threads;
        current.next_step = enriched.next_step;
        Ok(Some(current.clone()))
    })
}

/// Most recent handoffs for a project, pinned records first, newest first within each group.
pub fn recent_handoffs(file: &Path, project_id: &str, limit: usize) -> Vec<HandoffRecord> {
    let mut mine: Vec<HandoffRecord> = load_handoffs(file)
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.project_id == project_id)
        .collect();

    mine.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.sealed_at.cmp(&a.sealed_at)));
    mine.truncate(limit);
    mine
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

pub fn format_duration(secs: u64) -> String {
    if secs < 60 {
        format!("{}s", secs)
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else {
        let h = secs / 3600;
        let m = (secs % 3600) / 60;
        if m == 0 { format!("{}h", h) } else { format!("{}h {}m", h, m) }
    }
}

/// Civil date from a unix timestamp, days-from-epoch algorithm. Avoids a chrono dep.
pub fn format_utc(ts: u64) -> String {
    if ts == 0 {
        return "unknown time".to_string();
    }
    let days = (ts / 86400) as i64;
    let secs_of_day = ts % 86400;

    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02} {:02}:{:02} UTC",
        y, m, d, secs_of_day / 3600, (secs_of_day % 3600) / 60
    )
}

fn truncate_to(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    let cut: String = t.chars().take(max).collect();
    format!("{}… [truncated]", cut)
}

/// Render one sealed record as the markdown an agent actually reads.
pub fn render_handoff(record: &HandoffRecord, max_body_chars: usize) -> String {
    let mut out = String::new();

    out.push_str(&format!(
        "### 🕗 {} · {} · {} turns · `{}`\n",
        format_utc(record.sealed_at),
        record.harness,
        record.turn_count,
        if record.branch_end.is_empty() { "non-git" } else { &record.branch_end },
    ));

    out.push_str(&format!(
        "_Ran {} and ended via {}._\n",
        format_duration(record.duration_secs()),
        record.seal_reason.replace('_', " ")
    ));

    if let Some(obj) = record.objective.as_deref().filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("**Objective:** {}\n", truncate_to(obj, max_body_chars.min(400))));
    }

    if record.branch_start != record.branch_end
        && !record.branch_start.is_empty()
        && !record.branch_end.is_empty()
    {
        out.push_str(&format!(
            "**Branch changed:** `{}` → `{}`\n",
            record.branch_start, record.branch_end
        ));
    }

    if let Some(summary) = record.summary.as_deref().filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("**What happened:** {}\n", truncate_to(summary, max_body_chars)));
    }

    if !record.commits.is_empty() {
        out.push_str(&format!("**Commits landed ({}):**\n", record.commits.len()));
        for c in record.commits.iter().take(5) {
            out.push_str(&format!("- {}\n", c));
        }
        if record.commits.len() > 5 {
            out.push_str(&format!("- …and {} more\n", record.commits.len() - 5));
        }
    }

    if !record.files_touched.is_empty() {
        let shown: Vec<&str> = record.files_touched.iter().take(10).map(|s| s.as_str()).collect();
        out.push_str(&format!("**Files touched:** {}", shown.join(", ")));
        if record.files_touched.len() > 10 {
            out.push_str(&format!(" (+{} more)", record.files_touched.len() - 10));
        }
        out.push('\n');
    }

    if !record.diff_stat.is_empty() {
        out.push_str(&format!("**Diff:** {}\n", record.diff_stat));
    }

    if !record.uncommitted.is_empty() {
        out.push_str(&format!(
            "**⚠️ Left uncommitted (session stopped here):**\n```\n{}\n```\n",
            truncate_to(&record.uncommitted, 500)
        ));
    }

    if !record.open_threads.is_empty() {
        out.push_str("**Open threads:**\n");
        for t in record.open_threads.iter().take(5) {
            out.push_str(&format!("- {}\n", t));
        }
    }

    if let Some(next) = record.next_step.as_deref().filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("**➡️ Suggested next step:** {}\n", truncate_to(next, 300)));
    }

    if let Some(note) = record.user_note.as_deref().filter(|s| !s.trim().is_empty()) {
        out.push_str(&format!("**📌 User note:** {}\n", truncate_to(note, 400)));
    }

    out
}

/// Render the replay block injected into a new session's context.
pub fn render_handoff_section(records: &[HandoffRecord], max_body_chars: usize) -> String {
    if records.is_empty() {
        return "No previous sessions recorded for this workspace — this is the first one.".to_string();
    }

    let mut out = String::from(
        "The following sessions already happened in this workspace. Continue from them; \
         do not redo work that is already committed.\n\n",
    );

    for r in records {
        if r.pinned {
            out.push_str("📌 **PINNED**\n");
        }
        out.push_str(&render_handoff(r, max_body_chars));
        out.push('\n');
    }

    out.trim_end().to_string()
}

// ---------------------------------------------------------------------------
// Opt-in narrative pass
// ---------------------------------------------------------------------------

/// Build the prompt for the narrative pass from the deterministic facts we hold.
/// Note this never includes assistant output or tool results — only the user's own
/// stated intent plus what git already records publicly in the repo.
pub fn build_narrative_prompt(record: &HandoffRecord, last_user_message: Option<&str>) -> String {
    let commits = if record.commits.is_empty() {
        "(none)".to_string()
    } else {
        record.commits.join("\n")
    };
    let files = if record.files_touched.is_empty() {
        "(none)".to_string()
    } else {
        record.files_touched.join(", ")
    };

    format!(
        "You are writing a handoff note for the NEXT AI coding session in this repository.\n\n         SESSION OBJECTIVE: {objective}\n         LAST USER REQUEST: {last}\n         DURATION: {duration}\n         BRANCH: {branch_start} -> {branch_end}\n         COMMITS LANDED:\n{commits}\n         FILES TOUCHED: {files}\n         DIFF: {diff}\n         UNCOMMITTED WORK LEFT IN TREE:\n{uncommitted}\n\n         TASK: Write a handoff so the next agent resumes instantly instead of rediscovering state.\n         1. 'summary': 2-3 sentences on what was actually accomplished. Concrete, past tense, no filler.\n         2. 'open_threads': 0-3 things that are clearly unfinished, based on uncommitted work or a stated          objective the commits do not fully cover. Empty array if the work looks complete.\n         3. 'next_step': one specific action the next session should take first. Null if nothing obvious.\n         Do not invent work that is not evidenced above.\n\n         Respond ONLY with JSON:\n         {{\"summary\": \"...\", \"open_threads\": [\"...\"], \"next_step\": \"...\"}}",
        objective = record.objective.as_deref().unwrap_or("(not captured)"),
        last = last_user_message.unwrap_or("(not captured)"),
        duration = format_duration(record.duration_secs()),
        branch_start = record.branch_start,
        branch_end = record.branch_end,
        commits = commits,
        files = files,
        diff = if record.diff_stat.is_empty() { "(no committed diff)" } else { &record.diff_stat },
        uncommitted = if record.uncommitted.is_empty() { "(clean tree)" } else { &record.uncommitted },
    )
}

/// Parse the narrative model's JSON reply, tolerating markdown code fences.
pub fn parse_narrative(raw: &str) -> Option<(Option<String>, Vec<String>, Option<String>)> {
    let clean = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let parsed: serde_json::Value = serde_json::from_str(clean).ok()?;

    let summary = parsed
        .get("summary")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let open_threads = parsed
        .get("open_threads")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(3)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let next_step = parsed
        .get("next_step")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.to_lowercase() != "null");

    Some((summary, open_threads, next_step))
}

/// Run the narrative pass through KeyKing's own local gateway. Best-effort:
/// any failure leaves the deterministic record exactly as it was.
pub async fn enrich_with_narrative(
    record: &mut HandoffRecord,
    last_user_message: Option<&str>,
    model: &str,
    port: u16,
) {
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
    {
        Ok(c) => c,
        Err(_) => return,
    };

    let body = serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": "You write terse, factual engineering handoff notes. Output valid JSON only." },
            { "role": "user", "content": build_narrative_prompt(record, last_user_message) }
        ],
        "temperature": 0.2
    });

    let res = client
        .post(format!("http://127.0.0.1:{}/v1/chat/completions", port))
        .header("Authorization", "Bearer kk-zero-config")
        .json(&body)
        .send()
        .await;

    let Ok(resp) = res else { return };
    if !resp.status().is_success() {
        return;
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else { return };
    let Some(content) = json["choices"][0]["message"]["content"].as_str() else { return };

    if let Some((summary, threads, next)) = parse_narrative(content) {
        record.summary = summary;
        record.open_threads = threads;
        record.next_step = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn sample(project_id: &str, session_key: &str, sealed_at: u64) -> HandoffRecord {
        HandoffRecord {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: project_id.to_string(),
            session_key: session_key.to_string(),
            harness: "claude".to_string(),
            started_at: sealed_at.saturating_sub(3600),
            sealed_at,
            seal_reason: "wrapper_exit".to_string(),
            branch_start: "main".to_string(),
            branch_end: "main".to_string(),
            commits: vec!["abc1234 feat: add thing".to_string()],
            files_touched: vec!["src/a.rs".to_string()],
            diff_stat: "1 file changed, 10 insertions(+)".to_string(),
            uncommitted: String::new(),
            turn_count: 12,
            models_used: vec!["gpt-4o".to_string()],
            objective: None,
            summary: None,
            open_threads: Vec::new(),
            next_step: None,
            user_note: None,
            pinned: false,
        }
    }

    fn init_repo(dir: &Path) {
        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(dir)
                .output()
                .expect("git available in test env");
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "test@keyking.local"]);
        run(&["config", "user.name", "KeyKing Test"]);
        run(&["config", "commit.gpgsign", "false"]);
    }

    fn commit_file(dir: &Path, name: &str, body: &str, msg: &str) {
        std::fs::write(dir.join(name), body).unwrap();
        std::process::Command::new("git").args(["add", "."]).current_dir(dir).output().unwrap();
        std::process::Command::new("git")
            .args(["commit", "-q", "-m", msg])
            .current_dir(dir)
            .output()
            .unwrap();
    }

    #[test]
    fn live_session_touch_tracks_turns_and_dedupes_models() {
        let dir = tempdir().unwrap();
        let mut live = LiveSession::open("kk-proj-p1-abcd1234", "p1", "Proj", dir.path(), "claude");
        assert_eq!(live.turn_count, 0);

        live.touch(Some("gpt-4o"));
        live.touch(Some("gpt-4o"));
        live.touch(Some("claude-3-5-sonnet"));
        live.touch(None);

        assert_eq!(live.turn_count, 4);
        assert_eq!(live.models_used, vec!["gpt-4o", "claude-3-5-sonnet"]);
    }

    #[test]
    fn idle_detection_respects_timeout() {
        let dir = tempdir().unwrap();
        let mut live = LiveSession::open("kk-proj-p1-abcd1234", "p1", "Proj", dir.path(), "claude");
        live.last_seen_at = 1000;

        assert!(!live.is_idle(1800, 2000));
        assert!(live.is_idle(1800, 2800));
        assert!(live.is_idle(1800, 5000));
    }

    #[test]
    fn captures_commits_and_diffstat_made_during_session() {
        let dir = tempdir().unwrap();
        init_repo(dir.path());
        commit_file(dir.path(), "base.txt", "base\n", "chore: base");

        let (head_at_start, branch) = read_head_and_branch(dir.path());
        assert!(!head_at_start.is_empty());
        assert!(!branch.is_empty());

        commit_file(dir.path(), "feature.txt", "new feature\n", "feat: add feature");

        let delta = capture_git_delta(dir.path(), &head_at_start);
        assert_eq!(delta.commits.len(), 1);
        assert!(delta.commits[0].contains("feat: add feature"));
        assert!(delta.files_touched.contains(&"feature.txt".to_string()));
        assert!(delta.diff_stat.contains("1 file changed"));
    }

    #[test]
    fn captures_uncommitted_work_left_in_the_tree() {
        let dir = tempdir().unwrap();
        init_repo(dir.path());
        commit_file(dir.path(), "base.txt", "base\n", "chore: base");
        let (head, _) = read_head_and_branch(dir.path());

        std::fs::write(dir.path().join("wip.txt"), "half-finished\n").unwrap();

        let delta = capture_git_delta(dir.path(), &head);
        assert!(delta.commits.is_empty());
        assert!(delta.uncommitted.contains("wip.txt"));
        assert!(delta.files_touched.contains(&"wip.txt".to_string()));
    }

    #[test]
    fn non_git_directory_seals_without_panicking() {
        let dir = tempdir().unwrap();
        let live = LiveSession::open("kk-proj-p1-abcd1234", "p1", "Proj", dir.path(), "aider");
        let record = seal_session(&live, "wrapper_exit");

        assert_eq!(record.project_id, "p1");
        assert!(record.commits.is_empty());
        assert!(record.files_touched.is_empty());
        assert_eq!(record.seal_reason, "wrapper_exit");
    }

    #[test]
    fn persist_replaces_rather_than_duplicates_same_session_key() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("handoffs.json");

        persist_handoff(&file, sample("p1", "kk-proj-p1-aaaa1111", 500)).unwrap();
        let mut second = sample("p1", "kk-proj-p1-aaaa1111", 900);
        second.turn_count = 44;
        persist_handoff(&file, second).unwrap();

        let all = load_handoffs(&file).unwrap();
        assert_eq!(all.len(), 1, "same session key must not create a second record");
        assert_eq!(all[0].turn_count, 44);
    }

    #[test]
    fn re_seal_preserves_pin_and_user_note() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("handoffs.json");

        let mut first = sample("p1", "kk-proj-p1-aaaa1111", 500);
        first.pinned = true;
        first.user_note = Some("do not lose this".to_string());
        persist_handoff(&file, first).unwrap();

        persist_handoff(&file, sample("p1", "kk-proj-p1-aaaa1111", 900)).unwrap();

        let all = load_handoffs(&file).unwrap();
        assert_eq!(all.len(), 1);
        assert!(all[0].pinned, "pin must survive a re-seal");
        assert_eq!(all[0].user_note.as_deref(), Some("do not lose this"));
    }

    #[test]
    fn retention_evicts_oldest_unpinned_and_keeps_pinned() {
        let mut records: Vec<HandoffRecord> = Vec::new();
        let mut ancient = sample("p1", "kk-proj-p1-pinned01", 1);
        ancient.pinned = true;
        records.push(ancient);

        for i in 0..(MAX_HANDOFFS_PER_PROJECT + 5) {
            records.push(sample("p1", &format!("kk-proj-p1-s{:06}", i), 100 + i as u64));
        }
        records.push(sample("p2", "kk-proj-p2-other001", 50));

        enforce_retention(&mut records, "p1");

        let p1_unpinned = records.iter().filter(|r| r.project_id == "p1" && !r.pinned).count();
        assert_eq!(p1_unpinned, MAX_HANDOFFS_PER_PROJECT);
        assert!(records.iter().any(|r| r.pinned), "pinned record must survive eviction");
        assert!(records.iter().any(|r| r.project_id == "p2"), "other projects untouched");
        // The very oldest unpinned sessions are the ones evicted.
        assert!(!records.iter().any(|r| r.session_key == "kk-proj-p1-s000000"));
    }

    #[test]
    fn recent_handoffs_scopes_to_project_and_orders_pinned_first() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("handoffs.json");

        persist_handoff(&file, sample("p1", "kk-proj-p1-old00001", 100)).unwrap();
        persist_handoff(&file, sample("p1", "kk-proj-p1-new00001", 900)).unwrap();
        let mut pinned = sample("p1", "kk-proj-p1-pin00001", 200);
        pinned.pinned = true;
        persist_handoff(&file, pinned).unwrap();
        persist_handoff(&file, sample("p2", "kk-proj-p2-other001", 950)).unwrap();

        let recent = recent_handoffs(&file, "p1", 2);
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].session_key, "kk-proj-p1-pin00001", "pinned comes first");
        assert_eq!(recent[1].session_key, "kk-proj-p1-new00001", "then newest");
        assert!(recent.iter().all(|r| r.project_id == "p1"));
    }

    #[test]
    fn substantive_check_rejects_empty_drive_by_sessions() {
        let mut empty = sample("p1", "kk-proj-p1-empty001", 500);
        empty.commits.clear();
        empty.files_touched.clear();
        empty.turn_count = 0;
        empty.started_at = 500;
        empty.sealed_at = 502;
        assert!(!empty.is_substantive());

        let with_commits = sample("p1", "kk-proj-p1-real0001", 500);
        assert!(with_commits.is_substantive());
    }

    #[test]
    fn renders_section_with_commits_and_uncommitted_warning() {
        let mut r = sample("p1", "kk-proj-p1-aaaa1111", 1_756_000_000);
        r.uncommitted = " M src/router.rs".to_string();
        r.summary = Some("Wired the seal endpoint".to_string());
        r.next_step = Some("Hook up the desktop timeline".to_string());
        r.open_threads = vec!["Idle timeout still hardcoded".to_string()];

        let md = render_handoff_section(&[r], MAX_HANDOFF_BODY_CHARS);
        assert!(md.contains("Wired the seal endpoint"));
        assert!(md.contains("abc1234 feat: add thing"));
        assert!(md.contains("Left uncommitted"));
        assert!(md.contains("src/router.rs"));
        assert!(md.contains("Suggested next step"));
        assert!(md.contains("Idle timeout still hardcoded"));
    }

    #[test]
    fn empty_section_states_first_session_explicitly() {
        let md = render_handoff_section(&[], MAX_HANDOFF_BODY_CHARS);
        assert!(md.contains("first one"));
    }

    #[test]
    fn formats_durations_and_utc_timestamps() {
        assert_eq!(format_duration(45), "45s");
        assert_eq!(format_duration(600), "10m");
        assert_eq!(format_duration(3600), "1h");
        assert_eq!(format_duration(5400), "1h 30m");

        // 2026-08-31T00:00:00Z and 2026-08-19T00:00:00Z
        assert_eq!(format_utc(1_788_134_400), "2026-08-31 00:00 UTC");
        assert_eq!(format_utc(1_787_097_600), "2026-08-19 00:00 UTC");
        assert_eq!(format_utc(0), "unknown time");
    }

    #[test]
    fn concurrent_handoff_updates_preserve_each_record() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("handoffs.json");
        let barrier = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for index in 0..8 {
                let file = &file;
                let barrier = &barrier;
                scope.spawn(move || {
                    barrier.wait();
                    persist_handoff(file, sample("p1", &format!("session-{index}"), index)).unwrap();
                });
            }
        });
        assert_eq!(load_handoffs(&file).unwrap().len(), 8);
    }

    #[test]
    fn malformed_storage_is_kept_when_an_update_fails() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("handoffs.json");
        std::fs::write(&file, b"invalid record").unwrap();
        assert!(persist_handoff(&file, sample("p1", "one", 1)).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"invalid record");
    }

    #[test]
    fn observe_user_text_keeps_first_as_objective_and_tracks_latest() {
        let dir = tempdir().unwrap();
        let mut live = LiveSession::open("kk-proj-p1-abcd1234", "p1", "Proj", dir.path(), "claude");

        live.observe_user_text("  Add the handoff feature  ", true, true);
        live.observe_user_text("Now write the tests", true, true);
        live.observe_user_text("   ", true, true);

        assert_eq!(live.objective.as_deref(), Some("Add the handoff feature"));
        assert_eq!(live.last_user_message.as_deref(), Some("Now write the tests"));
    }

    #[test]
    fn observe_user_text_respects_objective_opt_out() {
        let dir = tempdir().unwrap();
        let mut live = LiveSession::open("kk-proj-p1-abcd1234", "p1", "Proj", dir.path(), "claude");

        live.observe_user_text("secret prompt", false, true);

        assert!(live.objective.is_none(), "objective must not be captured when disabled");
        assert!(live.last_user_message.is_none());
    }

    #[test]
    fn settings_default_to_local_only_and_clamp_out_of_range_values() {
        let defaults = HandoffSettings::default();
        assert!(defaults.enabled);
        assert!(!defaults.llm_summary_enabled, "LLM pass must be opt-in");
        assert!(!defaults.replay_enabled, "replay must be opt-in");

        let wild = HandoffSettings {
            replay_count: 99,
            idle_timeout_secs: 1,
            summary_model: "  ".to_string(),
            ..Default::default()
        }
        .sanitized();

        assert_eq!(wild.replay_count, 5);
        assert_eq!(wild.idle_timeout_secs, 60);
        assert!(!wild.summary_model.trim().is_empty());
    }

    #[test]
    fn settings_round_trip_through_disk() {
        let dir = tempdir().unwrap();
        let mut s = HandoffSettings::default();
        s.llm_summary_enabled = true;
        s.replay_count = 3;
        save_settings(dir.path(), &s).unwrap();

        let loaded = load_settings(dir.path());
        assert!(loaded.llm_summary_enabled);
        assert_eq!(loaded.replay_count, 3);
    }

    #[test]
    fn missing_settings_file_yields_safe_defaults() {
        let dir = tempdir().unwrap();
        let loaded = load_settings(dir.path());
        assert!(loaded.enabled);
        assert!(!loaded.llm_summary_enabled);
        assert_eq!(loaded.replay_count, DEFAULT_REPLAY_COUNT);
    }

    #[test]
    fn parses_narrative_json_with_and_without_code_fences() {
        let fenced = "```json\n{\"summary\": \"Did the thing\", \"open_threads\": [\"a\", \"b\"], \"next_step\": \"ship it\"}\n```";
        let (summary, threads, next) = parse_narrative(fenced).unwrap();
        assert_eq!(summary.as_deref(), Some("Did the thing"));
        assert_eq!(threads, vec!["a", "b"]);
        assert_eq!(next.as_deref(), Some("ship it"));

        let bare = "{\"summary\": \"Plain\", \"open_threads\": [], \"next_step\": null}";
        let (summary, threads, next) = parse_narrative(bare).unwrap();
        assert_eq!(summary.as_deref(), Some("Plain"));
        assert!(threads.is_empty());
        assert!(next.is_none());
    }

    #[test]
    fn malformed_narrative_reply_is_rejected_not_panicking() {
        assert!(parse_narrative("I'm sorry, I can't do that").is_none());
        assert!(parse_narrative("").is_none());
    }

    #[test]
    fn narrative_prompt_carries_the_deterministic_facts() {
        let mut r = sample("p1", "kk-proj-p1-aaaa1111", 500);
        r.objective = Some("Add session handoff".to_string());
        r.uncommitted = " M src/router.rs".to_string();

        let prompt = build_narrative_prompt(&r, Some("write the tests"));
        assert!(prompt.contains("Add session handoff"));
        assert!(prompt.contains("write the tests"));
        assert!(prompt.contains("abc1234 feat: add thing"));
        assert!(prompt.contains("src/router.rs"));
        assert!(prompt.contains("src/a.rs"));
    }

    #[test]
    fn renders_objective_in_the_replayed_block() {
        let mut r = sample("p1", "kk-proj-p1-aaaa1111", 1_756_000_000);
        r.objective = Some("Ship the handoff engine".to_string());

        let md = render_handoff_section(&[r], MAX_HANDOFF_BODY_CHARS);
        assert!(md.contains("**Objective:** Ship the handoff engine"));
    }

    #[test]
    fn pinned_records_are_flagged_in_the_replayed_block() {
        let mut r = sample("p1", "kk-proj-p1-aaaa1111", 1_756_000_000);
        r.pinned = true;
        let md = render_handoff_section(&[r], MAX_HANDOFF_BODY_CHARS);
        assert!(md.contains("PINNED"));
    }

    #[test]
    fn seal_uses_project_path_from_live_session() {
        let dir = tempdir().unwrap();
        init_repo(dir.path());
        commit_file(dir.path(), "a.txt", "a\n", "chore: a");

        let live = LiveSession::open("kk-proj-p9-zzzz9999", "p9", "Nine", dir.path(), "opencode");
        commit_file(dir.path(), "b.txt", "b\n", "feat: b");

        let record = seal_session(&live, "idle_timeout");
        assert_eq!(record.harness, "opencode");
        assert_eq!(record.seal_reason, "idle_timeout");
        assert_eq!(record.commits.len(), 1);
        assert!(record.commits[0].contains("feat: b"));
        assert_eq!(PathBuf::from(&live.project_path), dir.path());
    }
}

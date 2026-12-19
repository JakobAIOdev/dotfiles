// Pure helpers for the agent dashboard: no "herdr" import, so node can test them.

export const SORTS = ["urgency", "context", "project", "duration"];
export const SORT_LABEL = { urgency: "Urgency", context: "Context", project: "Project", duration: "Duration" };
const URGENCY = { blocked: 0, done: 1, working: 2, idle: 3 };

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${String(m % 60).padStart(2, "0")}`;
  return `${Math.floor(h / 24)}d`;
}

// "claude-opus-4-7-20260101" -> "opus-4-7"; "claude-sonnet-4-5[1m]" -> "sonnet-4-5 1M".
export function shortModel(model) {
  if (!model) return null;
  let m = String(model).replace(/^claude-/, "");
  const big = /\[1m\]/i.test(m);
  m = m.replace(/\[1m\]/i, "").replace(/-\d{8}$/, "");
  return big ? `${m} 1M` : m;
}

// Edits log: one JSON object per line; the first line of a tail may be cut.
// Returns { count: distinct files, last: { file, ts } | null, at: newest ts | null }.
export function parseEdits(text) {
  const files = new Set();
  let last = null;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || typeof d.file !== "string") continue;
    files.add(d.file);
    const ts = Number(d.ts) || 0;
    if (!last || ts >= last.ts) last = { file: d.file, ts };
  }
  return { count: files.size, last, at: last?.ts || null };
}

export function baseName(p) {
  if (!p) return "";
  const parts = String(p).split("/").filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

// Pane name, else a named tab, else the terminal title (an unnamed tab is only a number).
export function placeOf(a) {
  if (a.pane_name) return a.pane_name;
  if (a.tab_name && !/^\d+$/.test(a.tab_name)) return a.tab_name;
  return a.title || a.tab_name || "";
}

// One row = an agent plus whatever session data is known about it (may be null).
export function matches(row, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  const a = row.agent;
  const hay = [a.space_name, a.tab_name, a.pane_name, a.title, a.program?.name, row.model]
    .filter(Boolean).join("\n").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

const bySinceAsc = (x, y) => (x.agent.since ?? Infinity) - (y.agent.since ?? Infinity);
const byProject = (x, y) =>
  String(x.agent.space_name).localeCompare(String(y.agent.space_name)) ||
  (x.agent.tab_index ?? 0) - (y.agent.tab_index ?? 0) ||
  String(x.agent.address).localeCompare(String(y.agent.address));

export function sortRows(rows, mode) {
  const out = [...rows];
  const cmp = {
    urgency: (x, y) => (URGENCY[x.agent.status] ?? 9) - (URGENCY[y.agent.status] ?? 9) || bySinceAsc(x, y) || byProject(x, y),
    // Unknown context sorts last, not as zero.
    context: (x, y) => (y.context ?? -1) - (x.context ?? -1) || byProject(x, y),
    project: byProject,
    duration: (x, y) => bySinceAsc(x, y) || byProject(x, y),
  }[mode] ?? byProject;
  return out.sort(cmp);
}

// Groups in order of their first row (so the most urgent project leads).
export function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = r.agent.space_name ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups].map(([name, list]) => ({ name, rows: list }));
}

export function summary(rows) {
  const s = { agents: rows.length, working: 0, blocked: 0, done: 0, idle: 0, context: 0, sessions: 0 };
  for (const r of rows) {
    if (r.agent.status in s) s[r.agent.status]++;
    if (r.context != null) { s.context += r.context; s.sessions++; }
  }
  return s;
}

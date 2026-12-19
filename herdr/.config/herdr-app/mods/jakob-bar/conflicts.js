// Overlap detection: files edited by two or more live Claude sessions that are still
// uncommitted in the same working tree. Attribution is exact (PostToolUse hook runs inside
// the editing session); sessions started before the hook existed are simply not seen.
import { exec, home } from "herdr";

const WINDOW_MS = 2 * 60 * 60 * 1000;

// Pure: edits per session -> files touched by >= 2 sessions. Exported for tests.
export function overlaps(editsBySession, now = Date.now()) {
  const byFile = new Map(); // file -> Map(session -> lastTs)
  for (const [session, edits] of editsBySession) {
    for (const e of edits) {
      if (!e?.file || now - e.ts > WINDOW_MS) continue;
      let m = byFile.get(e.file);
      if (!m) byFile.set(e.file, (m = new Map()));
      m.set(session, Math.max(m.get(session) ?? 0, e.ts));
    }
  }
  const out = [];
  for (const [file, m] of byFile) {
    if (m.size < 2) continue;
    out.push({ file, sessions: [...m].map(([session, ts]) => ({ session, ts })).sort((a, b) => a.ts - b.ts) });
  }
  return out.sort((a, b) => b.sessions.at(-1).ts - a.sessions.at(-1).ts);
}

export function parseEdits(text) {
  const edits = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { edits.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  return edits;
}

export class ConflictTracker {
  constructor() {
    this.list = [];
    this.rootCache = new Map(); // dir -> repo root | null
    this.notified = new Set();
  }

  async repoRoot(dir) {
    if (this.rootCache.has(dir)) return this.rootCache.get(dir);
    let root = null;
    try {
      const r = await exec("git", ["-C", dir, "rev-parse", "--show-toplevel"], { timeout: 3000 });
      if (r.code === 0) root = r.stdout.trim();
    } catch { /* not a repo */ }
    this.rootCache.set(dir, root);
    return root;
  }

  // sessionToAgent: Map(session_id -> agent). Returns newly seen overlaps.
  async refresh(sessionToAgent) {
    const editsBySession = new Map();
    await Promise.all([...sessionToAgent.keys()].map(async (session) => {
      try {
        const r = await exec("tail", ["-n", "400", `${home()}/.local/state/jakob-herdr/edits/${session}.jsonl`], { timeout: 3000 });
        if (r.code === 0) editsBySession.set(session, parseEdits(r.stdout));
      } catch { /* no edits yet */ }
    }));
    const candidates = overlaps(editsBySession);

    // Keep only files that are still uncommitted (committed overlap is history, not a conflict).
    const byRoot = new Map();
    for (const c of candidates) {
      const root = await this.repoRoot(c.file.slice(0, c.file.lastIndexOf("/")) || "/");
      c.root = root;
      if (!root) continue;
      if (!byRoot.has(root)) byRoot.set(root, []);
      byRoot.get(root).push(c);
    }
    const dirty = new Set();
    await Promise.all([...byRoot].map(async ([root, list]) => {
      try {
        const rel = list.map((c) => c.file.slice(root.length + 1));
        const r = await exec("git", ["-C", root, "status", "--porcelain=v1", "--", ...rel], { timeout: 5000 });
        for (const line of r.stdout.split("\n")) {
          const p = line.slice(3).trim();
          if (p) dirty.add(`${root}/${p.includes(" -> ") ? p.split(" -> ")[1] : p}`);
        }
      } catch { list.forEach((c) => dirty.add(c.file)); } // unknown -> keep, flagged below
    }));

    this.list = candidates
      .filter((c) => !c.root || dirty.has(c.file))
      .map((c) => ({
        ...c,
        uncertain: !c.root,
        agents: c.sessions.map((s) => ({ ...s, agent: sessionToAgent.get(s.session) ?? null })),
      }));

    const fresh = [];
    for (const c of this.list) {
      const key = `${c.file}|${c.sessions.map((s) => s.session).sort().join(",")}`;
      if (!this.notified.has(key)) { this.notified.add(key); fresh.push(c); }
    }
    return fresh;
  }
}

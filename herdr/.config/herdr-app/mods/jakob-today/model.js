// Pure helpers for the Today overview: no "herdr" import, so node can test them
// (node --test against captured real output).
//
// parseContainer / verdict: copy of mods/jakob-bar/services.js (mods can't import each other).
// lastTokenCount / normalize*Limits: copy of mods/jakob-bar/codex.js, trimmed to the limits.

// ---- time -----------------------------------------------------------------

// Local midnight at the start of yesterday, as a Date and as git's --since argument
// (local time, no zone: git reads it in the local zone too).
export function yesterdayStart(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
  const p = (n) => String(n).padStart(2, "0");
  return { date: d, arg: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T00:00:00` };
}

// 0 -> "0m", 130 min -> "2h 10m", 3 days -> "3d 4h".
export function fmtDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  return fmtDuration(s * 1000);
}

// Column-width age: "45s", "12m", "3h", "97d".
export function shortAgo(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// ---- concurrency ----------------------------------------------------------

// Runs fn over items with at most `limit` in flight; results keep the input order.
// A rejected fn yields { error } in its slot instead of failing the whole pool.
export async function runPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { error: String(e?.message ?? e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---- attention ------------------------------------------------------------

function placeOf(a) {
  if (a.pane_name) return a.pane_name;
  if (a.tab_name && !/^\d+$/.test(a.tab_name)) return a.tab_name;
  return a.title || (a.tab_name ? `tab ${a.tab_name}` : "");
}

// Agents that need the person: waiting (blocked) first, then done-unread; oldest first.
export function attention(agentList, now = Date.now()) {
  const rank = { blocked: 0, done: 1 };
  return agentList
    .filter((a) => a.status in rank)
    .sort((x, y) => rank[x.status] - rank[y.status] || (x.since ?? Infinity) - (y.since ?? Infinity))
    .map((a) => ({
      address: a.address,
      status: a.status,
      label: a.status === "blocked" ? "waiting" : "done",
      space: a.space_name || "?",
      place: placeOf(a),
      program: a.program?.name || a.app || "",
      for: a.since ? fmtDuration(now - a.since) : null,
    }));
}

// ---- git ------------------------------------------------------------------

// One `sh -c` per repo, run in the repo. $1 = --since. Read-only: no fetch, and
// --no-optional-locks keeps `status` from rewriting the index.
// --branches: commits on any local branch count, not only the checked-out one.
export const PROBE_SCRIPT = [
  'e=$(git config user.email)',
  "printf 'email\\t%s\\n' \"$e\"",
  "printf 'branch\\t%s\\n' \"$(git symbolic-ref --short -q HEAD)\"",
  // Worktrees of one repo share this; summarizeRepos folds them into one entry.
  "printf 'common\\t%s\\n' \"$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\"",
  'if [ -n "$e" ]; then git log --branches --since="$1" --author="$e" -F --oneline --no-merges --max-count=200 2>/dev/null | sed "s/^/log\t/"; fi',
  "printf 'dirty\\t%s\\n' \"$(git --no-optional-locks status --porcelain 2>/dev/null | wc -l | tr -d ' ')\"",
  "printf 'ahead\\t%s\\n' \"$(git rev-list --count '@{u}..HEAD' 2>/dev/null || echo -)\"",
].join("\n");

// PROBE_SCRIPT output -> { email, branch, commits: [{hash, subject}], dirty, ahead (null: no upstream) }
export function parseProbe(text) {
  const r = { email: null, branch: null, common: null, commits: [], dirty: 0, ahead: null };
  for (const line of String(text ?? "").split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const k = line.slice(0, tab);
    const v = line.slice(tab + 1);
    if (k === "email") r.email = v.trim() || null;
    else if (k === "branch") r.branch = v.trim() || null;
    else if (k === "common") r.common = v.trim() || null;
    else if (k === "log") {
      const sp = v.indexOf(" ");
      if (v.trim()) r.commits.push(sp < 0 ? { hash: v, subject: "" } : { hash: v.slice(0, sp), subject: v.slice(sp + 1) });
    } else if (k === "dirty") r.dirty = Number(v) || 0;
    else if (k === "ahead") r.ahead = /^\d+$/.test(v.trim()) ? Number(v) : null;
  }
  return r;
}

// `find <roots> -mindepth 2 -maxdepth 2 -name .git` output + extra folders -> unique repo dirs.
export function repoDirs(findOut, extra = [], homeDir = "") {
  const seen = new Set();
  const out = [];
  const add = (p) => {
    if (!p) return;
    let d = p.startsWith("~/") ? homeDir + p.slice(1) : p;
    d = d.replace(/\/+$/, "");
    if (!d || seen.has(d)) return;
    seen.add(d);
    out.push(d);
  };
  for (const line of String(findOut ?? "").split("\n")) {
    const l = line.trim();
    if (l.endsWith("/.git")) add(l.slice(0, -5));
  }
  for (const e of extra) add(e);
  return out;
}

export function baseName(p) {
  const parts = String(p ?? "").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

// [{ dir, probe }] -> repos with anything to report, most commits first, then by name.
// Worktrees (same git common dir) fold into one entry named after the main checkout:
// commits deduplicated by hash (--branches sees the same refs from every worktree),
// uncommitted and unpushed counts summed, branches listed.
export function summarizeRepos(results) {
  const groups = new Map();
  for (const r of results) {
    if (!r || !r.probe) continue;
    const common = r.probe.common;
    const key = common ?? r.dir;
    const main = common && /\/\.git$/.test(common) ? common.slice(0, -5) : r.dir;
    let g = groups.get(key);
    if (!g) {
      g = { dir: main, name: baseName(main), branch: null, branches: [], commits: [], seen: new Set(), dirty: 0, ahead: 0, upstream: false, worktrees: 0 };
      groups.set(key, g);
    }
    g.worktrees++;
    const p = r.probe;
    if (r.dir === main || !g.branch) g.branch = p.branch;
    if (p.branch && !g.branches.includes(p.branch)) g.branches.push(p.branch);
    for (const c of p.commits) if (!g.seen.has(c.hash)) { g.seen.add(c.hash); g.commits.push(c); }
    g.dirty += p.dirty;
    if (p.ahead != null) { g.ahead += p.ahead; g.upstream = true; }
  }
  return [...groups.values()]
    .map(({ seen, upstream, ...g }) => ({ ...g, ahead: upstream ? g.ahead : null }))
    .filter((g) => g.commits.length || g.dirty || g.ahead)
    .sort((a, b) => b.commits.length - a.commits.length || a.name.localeCompare(b.name));
}

export function repoTotals(repos) {
  return repos.reduce((s, r) => ({
    commits: s.commits + r.commits.length,
    repos: s.repos + (r.commits.length ? 1 : 0),
    dirty: s.dirty + (r.dirty ? 1 : 0),
    ahead: s.ahead + (r.ahead ? 1 : 0),
  }), { commits: 0, repos: 0, dirty: 0, ahead: 0 });
}

// ---- GitHub ---------------------------------------------------------------

export function parsePrs(json) {
  let list;
  try { list = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.map((p) => ({
    repo: p.repository?.nameWithOwner ?? p.repository?.name ?? "?",
    number: p.number,
    title: p.title ?? "",
    url: p.url ?? null,
    draft: Boolean(p.isDraft),
    updated: Date.parse(p.updatedAt) || null,
  })).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}

// Only GitHub web links go to `open`.
export function safeUrl(url) {
  return typeof url === "string" && /^https:\/\/github\.com\/[^\s]+$/.test(url) ? url : null;
}

// "gh: not logged in" style failures get one calm line instead of an error.
export function ghAuthMissing(stderr) {
  return /auth login|not logged in|authentication|GH_TOKEN/i.test(String(stderr ?? ""));
}

// ---- services (copy of mods/jakob-bar/services.js) -------------------------

const CLEAN_EXIT = new Set([0, 130, 143, 255]);

export function parseContainer(line) {
  let d;
  try { d = JSON.parse(line); } catch { return null; }
  const labels = {};
  for (const part of (d.Labels ?? "").split(/,(?=[\w.-]+=)/)) {
    const i = part.indexOf("=");
    if (i > 0) labels[part.slice(0, i)] = part.slice(i + 1);
  }
  const status = d.Status ?? "";
  const exit = status.match(/^Exited \((-?\d+)\)/);
  const health = /\(unhealthy\)/.test(status) ? "unhealthy" : /\(health: starting\)/.test(status) ? "starting" : /\(healthy\)/.test(status) ? "healthy" : null;
  return {
    id: d.ID,
    name: (d.Names ?? "").split(",")[0],
    state: d.State ?? "",
    status,
    exitCode: exit ? Number(exit[1]) : null,
    health: d.State === "running" ? health : null,
    project: labels["com.docker.compose.project"] ?? null,
    service: labels["com.docker.compose.service"] ?? null,
    workdir: labels["com.docker.compose.project.working_dir"] ?? null,
    oneoff: labels["com.docker.compose.oneoff"] === "True",
  };
}

export function verdict(c) {
  if (c.state === "running") return c.health === "unhealthy" ? "unhealthy" : c.health === "starting" ? "starting" : "up";
  if (c.state === "restarting") return "restarting";
  if (c.state === "paused") return "paused";
  if (c.state === "created") return "created";
  if (c.state === "exited" || c.state === "dead") return c.exitCode != null && CLEAN_EXIT.has(c.exitCode) ? "stopped" : "down";
  return c.state || "unknown";
}

const BAD = new Set(["down", "unhealthy", "restarting"]);

// docker ps -a JSON lines -> { projects: n, problems: [{ project, workdir, bad: [{service, name, verdict, status}], total }] }
export function serviceProblems(text) {
  const containers = String(text ?? "").split("\n").filter(Boolean).map(parseContainer).filter(Boolean);
  const byProject = new Map();
  for (const c of containers) {
    if (!c.project || c.oneoff) continue;
    if (!byProject.has(c.project)) byProject.set(c.project, []);
    byProject.get(c.project).push(c);
  }
  const problems = [];
  for (const [project, list] of byProject) {
    const bad = list.filter((c) => BAD.has(verdict(c)))
      .map((c) => ({ service: c.service ?? c.name, name: c.name, verdict: verdict(c), status: c.status }));
    if (bad.length) problems.push({ project, workdir: list.find((c) => c.workdir)?.workdir ?? null, bad, total: list.length });
  }
  problems.sort((a, b) => a.project.localeCompare(b.project));
  return { projects: byProject.size, running: containers.filter((c) => c.state === "running").length, problems };
}

// ---- usage limits ---------------------------------------------------------

// Claude statusLine captures (one JSON per Claude process) -> newest rate_limits, normalized.
export function newestClaudeLimits(texts) {
  let best = null;
  for (const text of texts) {
    let d;
    try { d = JSON.parse(text); } catch { continue; }
    if (!d?.rate_limits) continue;
    const at = Number(d.updated_ms) || 0;
    if (!best || at > best.at) best = { at, r: d.rate_limits };
  }
  if (!best) return null;
  const win = (w, minutes) => w && typeof w.used_percentage === "number"
    ? { pct: Math.round(w.used_percentage), resets: w.resets_at ? w.resets_at * 1000 : null, minutes }
    : null;
  return { source: "claude", at: best.at || null, short: win(best.r.five_hour, 300), long: win(best.r.seven_day, 10080), plan: null };
}

// Codex rollout text -> limits of the last token_count event that carries them.
export function codexLimits(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const p = d?.payload;
    if (p?.type !== "token_count" || !p.rate_limits) continue;
    const r = p.rate_limits;
    const win = (w) => w && typeof w.used_percent === "number"
      ? { pct: Math.round(w.used_percent), resets: w.resets_at ? w.resets_at * 1000 : null, minutes: w.window_minutes ?? null }
      : null;
    return { source: "codex", at: Date.parse(d.timestamp) || null, short: win(r.primary), long: win(r.secondary), plan: r.plan_type ?? null };
  }
  return null;
}

export function windowLabel(minutes) {
  if (!minutes) return "";
  if (minutes === 10080) return "week";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

// { pct, resets, minutes } -> "5h 27% · resets in 2h 10m" / "week 13%". A reset in the
// past means the reading is older than the window: say so instead of a stale percentage.
export function fmtLimit(w, { now = Date.now(), resets = true } = {}) {
  if (!w) return null;
  const label = windowLabel(w.minutes);
  if (w.resets && w.resets <= now) return `${label} window reset since this reading`;
  const base = `${label} ${w.pct}%`;
  return resets && w.resets ? `${base} · resets in ${fmtDuration(w.resets - now)}` : base;
}

export function limitLevel(pct) {
  if (pct == null) return "normal";
  if (pct >= 90) return "critical";
  if (pct >= 70) return "warning";
  return "normal";
}

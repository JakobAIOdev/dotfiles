// Pure launcher logic: profile parsing and validation, path expansion, matching open
// spaces, missing-tab computation and fuzzy search. No gpui/herdr imports, so node can
// test it directly (model.test.js).
//
// Profiles come only from the user's own config file (~/.config/jakob-herdr/projects.json).
// Nothing here ever reads commands from inside a repository.

const TOP_KEYS = new Set(["$comment", "projects"]);
const PROJECT_KEYS = new Set(["$comment", "name", "folder", "group", "accent", "tabs"]);
const TAB_KEYS = new Set(["$comment", "name", "argv", "command", "folder", "agent", "confirm"]);

// ---------------------------------------------------------------- paths

/** Removes trailing slashes (not the root's) and collapses "//" and "/./". */
export function normalize(p) {
  if (!p) return p;
  let out = String(p).replace(/\/+/g, "/").replace(/\/\.(?=\/|$)/g, "");
  const parts = [];
  for (const seg of out.split("/")) {
    if (seg === "..") { if (parts.length > 1) parts.pop(); }
    else parts.push(seg);
  }
  out = parts.join("/");
  if (out.length > 1) out = out.replace(/\/+$/, "");
  return out || "/";
}

/** "~" and "~/x" become absolute; a relative path is taken from `base` (or home). */
export function expandPath(p, home, base = null) {
  if (typeof p !== "string" || !p.trim()) return null;
  p = p.trim();
  if (p === "~") return normalize(home);
  if (p.startsWith("~/")) return normalize(`${home}/${p.slice(2)}`);
  if (p.startsWith("/")) return normalize(p);
  return normalize(`${base ?? home}/${p}`);
}

/** "/Users/x/a" -> "~/a" for display. */
export function tilde(p, home) {
  if (!p) return "";
  if (home && (p === home || p.startsWith(home + "/"))) return "~" + p.slice(home.length);
  return p;
}

/** True when `p` is `dir` or below it. */
export function isInside(p, dir) {
  if (!p || !dir) return false;
  p = normalize(p);
  dir = normalize(dir);
  return p === dir || p.startsWith(dir === "/" ? "/" : dir + "/");
}

// ---------------------------------------------------------------- profiles

/** Line and column for a JSON.parse position message, so errors point into the file. */
function jsonErrorWhere(text, message) {
  const m = /position (\d+)/.exec(message);
  if (!m) return "";
  const pos = Number(m[1]);
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const col = pos - before.lastIndexOf("\n");
  return ` (line ${line}, column ${col})`;
}

function isStringArray(v) {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.length > 0);
}

/**
 * Parses projects.json text.
 * Returns { projects, errors, warnings }: invalid projects/tabs are skipped with an error
 * that names them; the rest stays usable. `text` null means the file is missing.
 *
 * Project: { id, name, folder (absolute), group, accent, tabs }
 * Tab:     { name, argv (string[] | null: a plain shell), command, folder (absolute),
 *            agent, confirm, label (what it runs, for display) }
 */
export function parseProfiles(text, home) {
  const errors = [];
  const warnings = [];
  const projects = [];
  if (text == null) return { projects, errors, warnings, missing: true };
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const msg = String(e?.message ?? e);
    errors.push(`projects.json is not valid JSON${jsonErrorWhere(text, msg)}: ${msg.replace(/\s*\(line.*$/, "")}`);
    return { projects, errors, warnings };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    errors.push('projects.json must be an object: { "projects": [ ... ] }');
    return { projects, errors, warnings };
  }
  for (const k of Object.keys(data)) if (!TOP_KEYS.has(k)) warnings.push(`Unknown top-level key "${k}" ignored`);
  if (!Array.isArray(data.projects)) {
    errors.push('"projects" must be an array');
    return { projects, errors, warnings };
  }
  const seen = new Set();
  data.projects.forEach((raw, i) => {
    const where = `projects[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { errors.push(`${where}: must be an object`); return; }
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const label = name ? `"${name}"` : where;
    if (!name) { errors.push(`${where}: "name" is required`); return; }
    if (seen.has(name.toLowerCase())) { errors.push(`${label}: duplicate project name`); return; }
    for (const k of Object.keys(raw)) if (!PROJECT_KEYS.has(k)) warnings.push(`${label}: unknown key "${k}" ignored`);
    const folder = expandPath(raw.folder, home);
    if (!folder) { errors.push(`${label}: "folder" is required (e.g. "~/GitRepos/${name.toLowerCase()}")`); return; }
    if (raw.group != null && typeof raw.group !== "string") warnings.push(`${label}: "group" must be a string`);
    let accent = null;
    if (raw.accent != null) {
      if (typeof raw.accent === "string" && /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw.accent)) accent = raw.accent;
      else warnings.push(`${label}: "accent" must be "#rrggbb"`);
    }
    const tabs = [];
    const rawTabs = raw.tabs == null ? [] : raw.tabs;
    if (!Array.isArray(rawTabs)) { errors.push(`${label}: "tabs" must be an array`); return; }
    const tabNames = new Set();
    let bad = false;
    rawTabs.forEach((rt, j) => {
      const tw = `${label} tabs[${j}]`;
      if (!rt || typeof rt !== "object" || Array.isArray(rt)) { errors.push(`${tw}: must be an object`); bad = true; return; }
      const tname = typeof rt.name === "string" ? rt.name.trim() : "";
      if (!tname) { errors.push(`${tw}: "name" is required`); bad = true; return; }
      const tl = `${label} tab "${tname}"`;
      if (tabNames.has(tname)) { errors.push(`${tl}: duplicate tab name`); bad = true; return; }
      tabNames.add(tname);
      for (const k of Object.keys(rt)) if (!TAB_KEYS.has(k)) warnings.push(`${tl}: unknown key "${k}" ignored`);
      if (rt.argv != null && rt.command != null) { errors.push(`${tl}: use "argv" or "command", not both`); bad = true; return; }
      let argv = null, command = null;
      if (rt.argv != null) {
        if (!isStringArray(rt.argv)) { errors.push(`${tl}: "argv" must be a non-empty array of strings, e.g. ["lazygit"]`); bad = true; return; }
        argv = rt.argv.slice();
      } else if (rt.command != null) {
        if (typeof rt.command !== "string" || !rt.command.trim()) { errors.push(`${tl}: "command" must be a non-empty string`); bad = true; return; }
        command = rt.command.trim();
        argv = ["sh", "-c", command];
      }
      if (rt.folder != null && (typeof rt.folder !== "string" || !rt.folder.trim())) { errors.push(`${tl}: "folder" must be a path string`); bad = true; return; }
      const tfolder = rt.folder != null ? expandPath(rt.folder, home, folder) : folder;
      if (!isInside(tfolder, folder)) warnings.push(`${tl}: folder is outside the project folder`);
      tabs.push({
        name: tname,
        argv,
        command,
        folder: tfolder,
        agent: rt.agent === true,
        confirm: rt.confirm === true,
        label: command ?? (argv ? argv.join(" ") : "shell"),
      });
    });
    if (bad) return;
    if (!tabs.length) tabs.push({ name: "Shell", argv: null, command: null, folder, agent: false, confirm: false, label: "shell" });
    seen.add(name.toLowerCase());
    projects.push({
      id: `p:${name}`,
      kind: "profile",
      name,
      folder,
      group: typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : "Projects",
      accent,
      tabs,
    });
  });
  return { projects, errors, warnings };
}

/** A git repo without a profile: opens as a space with one shell. */
export function repoProject(folder) {
  const name = normalize(folder).split("/").pop();
  return {
    id: `r:${folder}`,
    kind: "repo",
    name,
    folder: normalize(folder),
    group: "Other repos",
    accent: null,
    tabs: [{ name: "Shell", argv: null, command: null, folder: normalize(folder), agent: false, confirm: false, label: "shell" }],
  };
}

/** Repo folders not covered by a profile (same folder, or one inside the other). */
export function otherRepos(repoFolders, projects) {
  const out = [];
  const seen = new Set();
  for (const f of repoFolders) {
    const n = normalize(f);
    if (seen.has(n)) continue;
    seen.add(n);
    if (projects.some((p) => isInside(n, p.folder) || isInside(p.folder, n))) continue;
    out.push(repoProject(n));
  }
  return out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

// ---------------------------------------------------------------- open spaces

/**
 * The open Herdr space that already holds this project, or null.
 * spaces: [{ id, name, named, folder, machine, tabs: [{ id, name }] }]
 * panes:  [{ tab, cwd }]
 * A space counts when its folder or any pane's cwd is inside the project folder; among
 * several, the one with a matching name, then its first pane inside, then most panes wins.
 */
export function findOpenSpace(project, spaces, panes) {
  const tabSpace = new Map();
  for (const s of spaces) for (const t of s.tabs ?? []) tabSpace.set(t.id, s.id);
  const byspace = new Map();
  for (const p of panes ?? []) {
    const sid = tabSpace.get(p.tab);
    if (!sid) continue;
    if (!byspace.has(sid)) byspace.set(sid, []);
    byspace.get(sid).push(p);
  }
  let best = null, bestScore = 0;
  for (const s of spaces) {
    if (s.machine) continue; // profiles are local folders
    const ps = byspace.get(s.id) ?? [];
    const inside = ps.filter((p) => isInside(p.cwd, project.folder)).length;
    const folderIn = isInside(s.folder, project.folder);
    if (!inside && !folderIn) continue;
    let score = inside * 2 + (folderIn ? 1 : 0);
    if (ps[0] && isInside(ps[0].cwd, project.folder)) score += 10;
    if (s.name && s.name.toLowerCase() === project.name.toLowerCase()) score += 20;
    if (score > bestScore) { best = s; bestScore = score; }
  }
  return best;
}

/** Profile tabs whose name doesn't exist yet in the space (case-insensitive). */
export function missingTabs(project, space) {
  const have = new Set((space?.tabs ?? []).map((t) => String(t.name).toLowerCase()));
  return project.tabs.filter((t) => !have.has(t.name.toLowerCase()));
}

/** The new space among `after` that wasn't in `before`, preferring one with this name. */
export function newSpace(before, after, name) {
  const old = new Set(before.map((s) => s.id));
  const fresh = after.filter((s) => !old.has(s.id));
  return fresh.find((s) => s.name === name) ?? fresh[0] ?? null;
}

/** Args for space.new (first tab) and tab.new (the rest). */
export function spaceArgs(project, tab) {
  const a = { name: project.name, folder: tab?.folder ?? project.folder };
  if (tab) a.tab = tab.name;
  if (tab?.argv) a.argv = tab.argv;
  return a;
}

export function tabArgs(tab, spaceId, focus = false) {
  const a = { name: tab.name, space: spaceId, folder: tab.folder, focus };
  if (tab.argv) a.argv = tab.argv;
  return a;
}

// ---------------------------------------------------------------- search

const WORD = /[\s/:._@·-]/;

/** Subsequence score of `q` in `s`; -1 when it doesn't match. */
export function fuzzyScore(q, s) {
  if (!q) return 0;
  s = String(s ?? "").toLowerCase();
  let score = 0, si = 0, prev = -2;
  for (const ch of q.toLowerCase()) {
    if (ch === " ") continue;
    const at = s.indexOf(ch, si);
    if (at < 0) return -1;
    let p = 1;
    if (at === 0 || WORD.test(s[at - 1])) p += 6;
    if (at === prev + 1) p += 4;
    p -= Math.min(3, (at - si) * 0.05);
    score += p;
    prev = at;
    si = at + 1;
  }
  return score - s.length * 0.01;
}

/** Every word of the query must match the name, group, folder or a tab name. */
export function scoreProject(q, p, home) {
  const parts = String(q ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 0;
  let total = 0;
  for (const w of parts) {
    const best = Math.max(
      fuzzyScore(w, p.name) * 2,
      fuzzyScore(w, p.group) * 0.6,
      fuzzyScore(w, tilde(p.folder, home)) * 0.8,
      ...p.tabs.map((t) => fuzzyScore(w, t.name) * 0.5),
    );
    if (best < 0) return -1;
    total += best;
  }
  return total;
}

/**
 * Display rows: { kind: "head", label } | { kind: "item", p }.
 * No query: "Recent" profiles first, then each group of profiles in file order, then
 * "Other repos". With a query: one ranked list, recent ones nudged up.
 */
export function buildRows(profiles, repos, recentIds, query, home) {
  const all = [...profiles, ...repos];
  const q = String(query ?? "").trim();
  const recent = recentIds.map((id) => all.find((p) => p.id === id)).filter(Boolean);
  if (q) {
    const bonus = new Map(recent.map((p, i) => [p.id, (recent.length - i) * 0.5]));
    return all
      .map((p) => ({ p, s: scoreProject(q, p, home) }))
      .filter((x) => x.s >= 0)
      .map((x) => ({ p: x.p, s: x.s + (bonus.get(x.p.id) ?? 0) + (x.p.kind === "profile" ? 1 : 0) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => ({ kind: "item", p: x.p, showGroup: true }));
  }
  const rows = [];
  const recentProfiles = recent.filter((p) => p.kind === "profile");
  const shown = new Set();
  if (recentProfiles.length && profiles.length > 3) {
    rows.push({ kind: "head", label: "Recent" });
    for (const p of recentProfiles.slice(0, 4)) { rows.push({ kind: "item", p, showGroup: true }); shown.add(p.id); }
  }
  const groups = [];
  for (const p of profiles) if (!groups.includes(p.group)) groups.push(p.group);
  for (const g of groups) {
    // Inside a group, recently opened profiles come first; the rest keep file order.
    const items = profiles.filter((p) => p.group === g && !shown.has(p.id));
    if (!items.length) continue;
    const rank = (p) => { const i = recentIds.indexOf(p.id); return i < 0 ? Infinity : i; };
    items.sort((a, b) => rank(a) - rank(b) || profiles.indexOf(a) - profiles.indexOf(b));
    rows.push({ kind: "head", label: g });
    for (const p of items) rows.push({ kind: "item", p });
  }
  if (repos.length) {
    rows.push({ kind: "head", label: "Other repos" });
    const rank = (p) => { const i = recentIds.indexOf(p.id); return i < 0 ? Infinity : i; };
    const items = repos.slice().sort((a, b) => rank(a) - rank(b) || 0);
    for (const p of items) rows.push({ kind: "item", p });
  }
  return rows;
}

export function remember(recentIds, id, max = 12) {
  return [id, ...recentIds.filter((x) => x !== id)].slice(0, max);
}

// Pure project-action discovery: reads manifests through injected functions and
// never runs repo code. No gpui/herdr imports, so node can test it directly.
//
//   discover(root, { readFile, listDir, isGit }) -> { root, actions, dirs, errors }
//   readFile(path) -> Promise<string | null>   (null when missing)
//   listDir(path)  -> Promise<string[] | null> (directory names end with "/")

const MANIFESTS = [
  "package.json", "composer.json", "Makefile", "makefile", "GNUmakefile",
  "justfile", "Justfile", ".justfile", "Taskfile.yml", "Taskfile.yaml",
  "go.mod", "Cargo.toml",
  "compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml",
];
const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const CONTAINERS = ["apps", "packages", "services", "libs"];
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "target", "out", "coverage", "tmp", "logs", "data"]);
const MAX_SUBDIRS = 80;

const DESTRUCTIVE = [
  /\bdown\b[^;&|]*\s(-v|--volumes)\b/,
  /(^|[\s;&|(])rm\s/,
  /\bprune\b/,
  /--accept-data-loss\b/,
  /\bmigrate\s+reset\b/,
  /\bdb\s+push\b/,
];

/** True when a command (or the script body behind it) looks like it deletes data. */
export function isDestructive(text) {
  return DESTRUCTIVE.some((re) => re.test(text ?? ""));
}

/** Quotes a word for sh when it needs it. */
export function shq(s) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

const join = (a, b) => (a.endsWith("/") ? a + b : `${a}/${b}`);
const base = (p) => p.replace(/\/+$/, "").split("/").pop() || p;

// ---------------------------------------------------------------- parsers

export function parsePackageScripts(text) {
  const pkg = JSON.parse(text);
  const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
  const names = Object.keys(scripts);
  // pre/post hooks run on their own with the main script; don't list them twice.
  const hooks = (n) => {
    const m = /^(pre|post)(.+)$/.exec(n);
    return m && names.includes(m[2]);
  };
  return {
    scripts: names.filter((n) => !hooks(n) && typeof scripts[n] === "string").map((n) => ({ name: n, body: scripts[n] })),
    packageManager: typeof pkg?.packageManager === "string" ? pkg.packageManager.split("@")[0] : null,
  };
}

export function parseComposerScripts(text) {
  const pkg = JSON.parse(text);
  const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
  return Object.keys(scripts)
    .filter((n) => !/^(pre|post)-/.test(n))
    .map((n) => ({ name: n, body: [].concat(scripts[n]).filter((x) => typeof x === "string").join(" && ") }));
}

export function parseMakefile(text) {
  const lines = text.split(/\r?\n/);
  const targets = [];
  const seen = new Set();
  // Descriptions: `target: ## text`, or a help recipe listing `make target   text`.
  const help = {};
  for (const l of lines) {
    const m = /\bmake\s+([A-Za-z0-9_-]+)\s{2,}([^'"\\]+?)\s*['"]?\s*\\?\s*$/.exec(l);
    if (m) help[m[1]] = m[2].trim();
  }
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_][A-Za-z0-9_-]*)\s*:(?![=:])\s*([^#]*?)(?:##\s*(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const name = m[1];
    if (seen.has(name)) continue;
    // Recipe: following tab-indented lines.
    const body = [];
    for (let j = i + 1; j < lines.length && /^\t/.test(lines[j]); j++) body.push(lines[j].replace(/^\t[@-]*/, "").trim());
    seen.add(name);
    targets.push({ name, desc: (m[3] ?? help[name] ?? "").trim(), body: body.join("\n") });
  }
  return targets;
}

export function parseJustfile(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let comment = "";
  let isPrivate = false;
  for (const l of lines) {
    if (/^#/.test(l)) { comment = l.replace(/^#+\s*/, ""); continue; }
    if (/^\[.*\bprivate\b.*\]/.test(l)) { isPrivate = true; continue; }
    if (/^\[/.test(l)) continue;
    const m = /^@?([A-Za-z_][A-Za-z0-9_-]*)([^:=]*(?:=[^:]*)?)?:(?!=)/.exec(l);
    if (m && !/^(set|alias|export|import|mod)\b/.test(l) && !/^[A-Za-z_][\w-]*\s*:=/.test(l)) {
      const name = m[1];
      if (!name.startsWith("_") && !isPrivate) out.push({ name, desc: comment, params: (m[2] ?? "").trim() });
    }
    if (l.trim() !== "") { comment = ""; isPrivate = false; }
  }
  return out;
}

/** Keys of a top-level YAML mapping (`services:`, `tasks:`), at the first child indent. */
export function yamlChildKeys(text, key) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^${key}:\\s*(#.*)?$`).test(l));
  if (start < 0) return [];
  const out = [];
  let indent = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (/^\S/.test(l)) break;
    const m = /^(\s+)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+)):(\s|$)/.exec(l);
    const ind = /^(\s*)/.exec(l)[1].length;
    if (indent === null && m) indent = ind;
    if (m && ind === indent) out.push(m[2] ?? m[3] ?? m[4]);
  }
  return out;
}

// ---------------------------------------------------------------- discovery

const LOCKS = [
  ["pnpm-lock.yaml", "pnpm"], ["bun.lock", "bun"], ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"], ["package-lock.json", "npm"],
];

function runnerFor(names, rootNames, packageManager) {
  for (const list of [names, rootNames]) {
    for (const [file, pm] of LOCKS) if (list.includes(file)) return pm;
  }
  if (["pnpm", "bun", "yarn", "npm"].includes(packageManager)) return packageManager;
  return "npm";
}

/**
 * Finds runnable actions in `root` and in subfolders that hold manifests
 * (direct children, and apps/*, packages/*, services/*, libs/*).
 */
export async function discover(root, { readFile, listDir, isGit = false }) {
  const errors = [];
  const rootList = (await listDir(root)) ?? [];
  const rootNames = rootList.filter((n) => !n.endsWith("/"));
  const rootDirs = rootList.filter((n) => n.endsWith("/")).map((n) => n.slice(0, -1))
    .filter((n) => !n.startsWith(".") && !SKIP_DIRS.has(n));

  // Candidate folders, relative to root.
  const containers = CONTAINERS.filter((c) => rootDirs.includes(c));
  const nested = await Promise.all(containers.map(async (c) => {
    const l = (await listDir(join(root, c))) ?? [];
    return l.filter((n) => n.endsWith("/") && !n.startsWith(".")).map((n) => `${c}/${n.slice(0, -1)}`);
  }));
  const rels = [...new Set([...rootDirs, ...nested.flat()])].slice(0, MAX_SUBDIRS);

  const listings = await Promise.all(rels.map(async (rel) => ({ rel, names: ((await listDir(join(root, rel))) ?? []).filter((n) => !n.endsWith("/")) })));
  const dirs = [{ rel: "", names: rootNames }, ...listings.filter((d) => d.names.some((n) => MANIFESTS.includes(n)))];

  const perDir = await Promise.all(dirs.map((d) => scanDir(root, d, rootNames, readFile, errors)));
  const actions = perDir.flat();

  if (isGit) {
    const g = { group: `${base(root)} · git`, dir: root, source: "git" };
    actions.push(
      { ...g, title: "lazygit", command: "lazygit" },
      { ...g, title: "gh pr view --web", command: "gh pr view --web", detail: "open this branch's pull request" },
      { ...g, title: "gh browse", command: "gh browse", detail: "open the repository on GitHub" },
    );
  }
  for (const a of actions) {
    a.id = `${a.dir}\u0000${a.command}`;
    a.destructive = isDestructive(a.command) || isDestructive(a.body);
  }
  return { root, actions, dirs: dirs.map((d) => d.rel || "."), errors };
}

async function scanDir(root, { rel, names }, rootNames, readFile, errors) {
  const dir = rel ? join(root, rel) : root;
  const label = rel || base(root);
  const has = (n) => names.includes(n);
  const read = async (n) => {
    try { return await readFile(join(dir, n)); } catch (e) { errors.push(`${label}/${n}: ${e?.message ?? e}`); return null; }
  };
  const tasks = [];
  const out = (source, list) => list.map((a) => ({ group: `${label} · ${source}`, dir, source, ...a }));

  if (has("package.json")) tasks.push((async () => {
    const t = await read("package.json");
    if (t == null) return [];
    try {
      const { scripts, packageManager } = parsePackageScripts(t);
      const pm = runnerFor(names, rootNames, packageManager);
      return out("package.json", scripts.map((s) => ({
        title: `${pm} ${s.name}`,
        command: `${pm} run ${shq(s.name)}`,
        detail: s.body,
        body: s.body,
      })));
    } catch (e) { errors.push(`${label}/package.json: ${e.message}`); return []; }
  })());

  if (has("composer.json")) tasks.push((async () => {
    const t = await read("composer.json");
    if (t == null) return [];
    try {
      return out("composer.json", parseComposerScripts(t).map((s) => ({
        title: `composer ${s.name}`, command: `composer run ${shq(s.name)}`, detail: s.body, body: s.body,
      })));
    } catch (e) { errors.push(`${label}/composer.json: ${e.message}`); return []; }
  })());

  const makefile = ["GNUmakefile", "makefile", "Makefile"].find(has);
  if (makefile) tasks.push((async () => {
    const t = await read(makefile);
    if (t == null) return [];
    return out(makefile, parseMakefile(t).map((m) => ({
      title: `make ${m.name}`, command: `make ${m.name}`,
      detail: m.desc || m.body.split("\n")[0], body: m.body,
    })));
  })());

  const justfile = ["justfile", "Justfile", ".justfile"].find(has);
  if (justfile) tasks.push((async () => {
    const t = await read(justfile);
    if (t == null) return [];
    return out(justfile, parseJustfile(t).map((r) => ({
      title: `just ${r.name}`, command: `just ${r.name}`, detail: r.desc || r.params,
    })));
  })());

  const taskfile = ["Taskfile.yml", "Taskfile.yaml"].find(has);
  if (taskfile) tasks.push((async () => {
    const t = await read(taskfile);
    if (t == null) return [];
    return out(taskfile, yamlChildKeys(t, "tasks").map((k) => ({ title: `task ${k}`, command: `task ${shq(k)}` })));
  })());

  if (has("go.mod")) tasks.push(Promise.resolve(out("go.mod", [
    ["go test", "go test ./..."],
    ["go test -race", "go test -race ./..."],
    ["go bench", "go test -bench=. -benchmem ./..."],
    ["go vet", "go vet ./..."],
    ["go build", "go build ./..."],
  ].map(([title, command]) => ({ title, command })))));

  if (has("Cargo.toml")) tasks.push(Promise.resolve(out("Cargo.toml", [
    ["cargo test", "cargo test"], ["cargo build", "cargo build"], ["cargo clippy", "cargo clippy"],
  ].map(([title, command]) => ({ title, command })))));

  const compose = COMPOSE_FILES.find(has);
  if (compose) tasks.push((async () => {
    const t = await read(compose);
    if (t == null) return [];
    const services = yamlChildKeys(t, "services");
    return out(compose, [
      { title: "compose up", command: "docker compose up -d", detail: `${services.length} services` },
      { title: "compose ps", command: "docker compose ps" },
      { title: "compose logs", command: "docker compose logs -f --tail=200" },
      ...services.map((s) => ({ title: `compose logs ${s}`, command: `docker compose logs -f ${shq(s)}` })),
      ...services.map((s) => ({ title: `compose restart ${s}`, command: `docker compose restart ${shq(s)}` })),
    ]);
  })());

  return (await Promise.all(tasks)).flat();
}

// ---------------------------------------------------------------- search

const WORD = /[\s/:._@-]/;

/** Subsequence score of `q` in `s` (lowercase); -1 when it doesn't match. */
export function fuzzyScore(q, s) {
  if (!q) return 0;
  s = s.toLowerCase();
  let score = 0, si = 0, prev = -2;
  for (const ch of q) {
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

/** Best score of an action against a lowercase query; title counts most. */
export function scoreAction(q, a) {
  if (!q) return 0;
  const parts = q.trim().split(/\s+/);
  let total = 0;
  for (const p of parts) {
    const best = Math.max(fuzzyScore(p, a.title) * 1.5, fuzzyScore(p, a.command), fuzzyScore(p, a.group) * 0.8);
    if (best < 0) return -1;
    total += best;
  }
  return total;
}

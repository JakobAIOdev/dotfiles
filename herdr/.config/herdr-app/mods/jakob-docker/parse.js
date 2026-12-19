// Pure parsing and grouping for jakob-docker. No gpui/herdr imports, so it can be
// tested with plain node. Nothing here ever reads env vars or `docker inspect`.

/** One JSON object per line (docker's `--format '{{json .}}'`); bad lines are skipped. */
export function jsonLines(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a truncated line: skip it
    }
  }
  return out;
}

// "a=1,b=x,y,c=3": values may contain commas (compose's depends_on does), so a
// new label starts only at a comma followed by something that looks like a key.
export function parseLabels(s) {
  const out = {};
  for (const part of String(s ?? "").split(/,(?=[A-Za-z0-9][A-Za-z0-9._/-]*=)/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

// "127.0.0.1:4000->4000/tcp, :::4000->4000/tcp, 0.0.0.0:8000-8002->80-82/tcp, 5432/tcp"
// -> published host ports only: [{from, to, proto, local}] (deduplicated across IPv4/IPv6;
// `local` when every binding is loopback). Unpublished "5432/tcp" entries are dropped.
export function parsePorts(s) {
  const byKey = new Map();
  for (const part of String(s ?? "").split(",")) {
    const m = part.trim().match(/^(.*):(\d+)(?:-(\d+))?->\d+(?:-\d+)?\/(tcp|udp|sctp)$/);
    if (!m) continue;
    const ip = m[1].replace(/^\[|\]$/g, "");
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    const key = `${from}-${to}/${m[4]}`;
    const loop = ip === "127.0.0.1" || ip === "::1" || ip === "localhost";
    const prev = byKey.get(key);
    if (prev) prev.local = prev.local && loop;
    else byKey.set(key, { from, to, proto: m[4], local: loop });
  }
  return [...byKey.values()].sort((a, b) => a.from - b.from || a.proto.localeCompare(b.proto));
}

export function portsText(ports) {
  return ports.map((p) => (p.from === p.to ? String(p.from) : `${p.from}-${p.to}`) + (p.proto === "tcp" ? "" : `/${p.proto}`)).join(", ");
}

/** First published TCP host port, or null. */
export function firstHttpPort(ports) {
  return ports.find((p) => p.proto === "tcp")?.from ?? null;
}

// docker's human durations -> short form: "18 minutes" -> "18m", "About an hour" -> "1h".
export function shortDuration(s) {
  const t = String(s ?? "").trim().toLowerCase();
  if (!t) return "";
  if (/less than a second/.test(t)) return "<1s";
  const units = { second: "s", minute: "m", hour: "h", day: "d", week: "w", month: "mo", year: "y" };
  const m = t.match(/(about an?|an?|\d+)\s+(second|minute|hour|day|week|month|year)s?/);
  if (!m) return t;
  const n = /^\d+$/.test(m[1]) ? m[1] : "1";
  return n + units[m[2]];
}

// Status "Up 18 minutes (healthy)", "Exited (255) 7 weeks ago", "Up 2 hours (Paused)",
// "Restarting (1) 5 seconds ago", "Created" -> {since, exitCode}
export function parseStatus(status) {
  const s = String(status ?? "");
  let m = s.match(/^Up\s+(.*?)(?:\s+\(.*\))?$/);
  if (m) return { since: shortDuration(m[1]), exitCode: null, ago: false };
  m = s.match(/^(?:Exited|Restarting)\s+\((-?\d+)\)\s+(.*?)\s+ago$/);
  if (m) return { since: shortDuration(m[2]), exitCode: Number(m[1]), ago: true };
  return { since: "", exitCode: null, ago: false };
}

/** `docker ps -a --format '{{json .}}'` -> containers (only the fields the overlay shows). */
export function parseDockerPs(text) {
  return jsonLines(text).map((j) => {
    const labels = parseLabels(j.Labels);
    const state = String(j.State ?? "").toLowerCase();
    const st = parseStatus(j.Status);
    // HealthStatus is stale on stopped containers; the Status suffix is not.
    let health = null;
    const hm = String(j.Status ?? "").match(/\((healthy|unhealthy|health: starting)\)/);
    if (state === "running" && hm) health = hm[1] === "health: starting" ? "starting" : hm[1];
    const name = String(j.Names ?? "").split(",")[0];
    const ports = parsePorts(j.Ports);
    return {
      id: String(j.ID ?? ""),
      name,
      image: String(j.Image ?? ""),
      state,
      status: String(j.Status ?? ""),
      health,
      since: st.since,
      ago: st.ago,
      exitCode: st.exitCode,
      ports,
      project: labels["com.docker.compose.project"] || null,
      service: labels["com.docker.compose.service"] || null,
      workdir: labels["com.docker.compose.project.working_dir"] || null,
      configFiles: (labels["com.docker.compose.project.config_files"] || "").split(",").filter(Boolean),
      oneoff: labels["com.docker.compose.oneoff"] === "True",
    };
  }).filter((c) => c.id);
}

/** What the status column says: {word, tone}, tone one of ok, warn, bad, info, off. */
export function statusOf(c, pending = null) {
  if (pending) return { word: pending, tone: "warn" };
  switch (c.state) {
    case "running":
      if (c.health === "unhealthy") return { word: "unhealthy", tone: "bad" };
      if (c.health === "starting") return { word: "starting", tone: "warn" };
      if (c.health === "healthy") return { word: "healthy", tone: "ok" };
      return { word: "running", tone: "ok" };
    case "restarting": return { word: "restarting", tone: "warn" };
    case "paused": return { word: "paused", tone: "info" };
    case "exited": return { word: c.exitCode ? `exited (${c.exitCode})` : "exited", tone: c.exitCode ? "bad" : "off" };
    case "dead": return { word: "dead", tone: "bad" };
    case "removing": return { word: "removing", tone: "warn" };
    case "created": return { word: "created", tone: "off" };
    default: return { word: c.state || "unknown", tone: "off" };
  }
}

export function isRunning(c) {
  return c.state === "running" || c.state === "restarting" || c.state === "paused";
}

// "19.66MiB", "7.748GiB", "160kB", "0B" -> bytes
export function parseSize(s) {
  const m = String(s ?? "").trim().match(/^([\d.]+)\s*([KMGTP]?i?B|kB)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] ?? "B").toLowerCase();
  const pow = { b: 0, kb: 1, kib: 1, mb: 2, mib: 2, gb: 3, gib: 3, tb: 4, tib: 4, pb: 5, pib: 5 }[u];
  if (pow == null || !Number.isFinite(n)) return null;
  return n * Math.pow(u.includes("i") ? 1024 : 1000, pow);
}

export function formatBytes(n) {
  if (n == null || !Number.isFinite(n)) return "–";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function formatCpu(n) {
  if (n == null || !Number.isFinite(n)) return "–";
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)}%`;
}

/** `docker stats --no-stream --format '{{json .}}'` -> Map<shortId, {cpu, mem, memLimit}> */
export function parseStats(text) {
  const map = new Map();
  for (const j of jsonLines(text)) {
    const id = String(j.ID ?? j.Container ?? "").slice(0, 12);
    if (!id) continue;
    const [used, limit] = String(j.MemUsage ?? "").split("/").map((x) => parseSize(x));
    const cpu = parseFloat(String(j.CPUPerc ?? "").replace("%", ""));
    map.set(id, { cpu: Number.isFinite(cpu) ? cpu : null, mem: used ?? null, memLimit: limit ?? null });
  }
  return map;
}

/** `docker system df --format '{{json .}}'` -> [{type, total, active, size, reclaimable}] */
export function parseSystemDf(text) {
  return jsonLines(text).map((j) => ({
    type: String(j.Type ?? ""),
    total: String(j.TotalCount ?? ""),
    active: String(j.Active ?? ""),
    size: String(j.Size ?? ""),
    reclaimable: String(j.Reclaimable ?? "").replace(/\s*\(.*\)$/, ""),
  })).filter((d) => d.type);
}

export function isUnder(path, dir) {
  if (!path || !dir) return false;
  const d = dir.length > 1 ? dir.replace(/\/+$/, "") : dir;
  return path === d || path.startsWith(d + "/");
}

// Containers -> compose projects: [{key, name, workdir, configFiles, containers, running,
// current}]. The project whose working dir holds `cwd` comes first, then projects with
// running containers, then the rest by name; containers outside compose go last.
export function groupProjects(containers, cwd = null) {
  const byKey = new Map();
  for (const c of containers) {
    const key = c.project ? `p:${c.project}` : "standalone";
    let g = byKey.get(key);
    if (!g) {
      g = { key, name: c.project, workdir: c.workdir, configFiles: c.configFiles, containers: [], running: 0, current: false };
      byKey.set(key, g);
    }
    if (!g.workdir && c.workdir) g.workdir = c.workdir;
    if (!g.configFiles.length && c.configFiles.length) g.configFiles = c.configFiles;
    g.containers.push(c);
    if (isRunning(c)) g.running++;
  }
  const groups = [...byKey.values()];
  // The deepest working dir containing cwd wins (a monorepo with nested stacks).
  let best = null;
  for (const g of groups) {
    if (g.name && isUnder(cwd, g.workdir) && (!best || g.workdir.length > best.workdir.length)) best = g;
  }
  if (best) best.current = true;
  for (const g of groups) {
    g.containers.sort((a, b) => Number(isRunning(b)) - Number(isRunning(a))
      || (a.oneoff ? 1 : 0) - (b.oneoff ? 1 : 0)
      || (a.service ?? a.name).localeCompare(b.service ?? b.name));
  }
  const rank = (g) => (g.current ? 0 : !g.name ? 3 : g.running ? 1 : 2);
  groups.sort((a, b) => rank(a) - rank(b) || String(a.name ?? "").localeCompare(String(b.name ?? "")));
  return groups;
}

/** Search field: every word must appear in name, service, image, project, ports or status. */
export function matches(c, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  const hay = [c.name, c.service, c.image, c.project, portsText(c.ports), statusOf(c).word, c.id].filter(Boolean).join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

// Flat display rows: a header per group, then its containers when expanded (or when a
// filter is active: then only matching containers and groups with a match).
export function buildRows(groups, expanded, query) {
  const q = String(query ?? "").trim();
  const rows = [];
  for (const g of groups) {
    const hit = q ? g.containers.filter((c) => matches(c, q)) : g.containers;
    if (q && !hit.length) continue;
    const open = q ? true : expanded.has(g.key);
    rows.push({ kind: "group", key: g.key, group: g, open });
    if (open) for (const c of hit) rows.push({ kind: "container", key: `c:${c.id}`, c, group: g });
  }
  return rows;
}

/** Totals over running containers with stats. */
export function totals(containers, stats) {
  let running = 0, cpu = 0, mem = 0, have = 0;
  for (const c of containers) {
    if (!isRunning(c)) continue;
    running++;
    const s = stats?.get(c.id);
    if (!s) continue;
    have++;
    cpu += s.cpu ?? 0;
    mem += s.mem ?? 0;
  }
  return { running, total: containers.length, cpu: have ? cpu : null, mem: have ? mem : null };
}

/** argv prefix for compose commands on a project, independent of the cwd. */
export function composeArgs(g) {
  return ["compose", "-p", g.name, ...(g.configFiles ?? []).flatMap((f) => ["-f", f])];
}

/** Short, user-facing reason from docker's stderr. */
export function daemonError(stderr) {
  const s = String(stderr ?? "");
  if (/cannot connect to the docker daemon|error during connect|is the docker daemon running|connection refused|no such file or directory/i.test(s)) {
    return "Docker daemon not reachable";
  }
  if (/permission denied/i.test(s)) return "No permission to talk to the Docker daemon";
  const line = s.trim().split("\n").pop() ?? "";
  return line ? `docker: ${line.slice(0, 160)}` : "docker ps failed";
}

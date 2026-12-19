// Pure parsing and matching for jakob-ports. No gpui/herdr imports, so it can be
// tested with plain node.

// `lsof -nP -iTCP -sTCP:LISTEN -F pcuLtn` -> [{pid, process, uid, user, type, address, port}]
// -F output is one field per line, the first character names the field:
// p (pid) starts a process set, c/u/L belong to it; f starts a file set, t/n belong to it.
export function parseLsofListen(text) {
  const out = [];
  let proc = null;
  let file = null;
  const flush = () => {
    if (!proc || !file || !file.name) return;
    const ep = splitEndpoint(file.name);
    if (ep) out.push({ pid: proc.pid, process: proc.process, uid: proc.uid, user: proc.user, type: file.type, address: ep.address, port: ep.port });
  };
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === "p") {
      flush();
      file = null;
      proc = { pid: Number(val), process: "", uid: null, user: null };
    } else if (!proc) {
      continue;
    } else if (tag === "c") proc.process = val;
    else if (tag === "u") proc.uid = Number(val);
    else if (tag === "L") proc.user = val;
    else if (tag === "f") {
      flush();
      file = { type: null, name: null };
    } else if (file && tag === "t") file.type = val;
    else if (file && tag === "n") file.name = val;
  }
  flush();
  return out.filter((r) => Number.isFinite(r.pid) && Number.isFinite(r.port));
}

// "127.0.0.1:5432", "*:80", "[::1]:5432", "[fe80::1%lo0]:631", "0.0.0.0:22",
// "[::]:22", "*:*" (no port) -> {address, port} or null. "->" (connections) are ignored.
export function splitEndpoint(name) {
  if (!name || name.includes("->")) return null;
  const i = name.lastIndexOf(":");
  if (i <= 0) return null;
  const port = Number(name.slice(i + 1));
  if (!Number.isInteger(port) || port <= 0) return null;
  let address = name.slice(0, i);
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  return { address: normalizeAddress(address), port };
}

export function normalizeAddress(a) {
  if (a === "0.0.0.0" || a === "::" || a === "*" || a === "") return "*";
  return a;
}

// `lsof -a -p 1,2,3 -d cwd -Fn` -> Map<pid, cwd>
export function parseLsofCwd(text) {
  const map = new Map();
  let pid = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid != null && !map.has(pid)) map.set(pid, line.slice(1));
  }
  return map;
}

// `ss -ltnpH` (Linux) -> same shape as parseLsofListen. Process info needs
// permission for other users' sockets; such rows come without pid.
// LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=812,fd=5))
export function parseSsListen(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    // With -H there is no header; the local address is the 4th column.
    const local = cols[3];
    if (!local) continue;
    let ep = splitEndpoint(local.replace(/%[^:\]]+(?=[:\]])/, ""));
    if (!ep) continue;
    const users = line.match(/users:\(\((.*)\)\)/);
    const procs = [];
    if (users) {
      const re = /"((?:[^"\\]|\\.)*)",pid=(\d+)/g;
      let m;
      while ((m = re.exec(users[1]))) procs.push({ process: m[1], pid: Number(m[2]) });
    }
    if (!procs.length) procs.push({ process: "", pid: null });
    const seen = new Set();
    for (const p of procs) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      out.push({ pid: p.pid, process: p.process, uid: null, user: null, type: local.includes("[") ? "IPv6" : "IPv4", address: ep.address, port: ep.port });
    }
  }
  return out;
}

// `ps -axo pid=,ppid=,uid=` -> Map<pid, {ppid, uid}>
export function parsePs(text) {
  const map = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const m = raw.trim().match(/^(\d+)\s+(\d+)\s+(\d+)/);
    if (m) map.set(Number(m[1]), { ppid: Number(m[2]), uid: Number(m[3]) });
  }
  return map;
}

// Walks up the parent chain of `pid` until a pid in `targets` (Map<pid, value>) is found.
export function findAncestor(pid, ps, targets, maxDepth = 64) {
  let cur = pid;
  for (let i = 0; i < maxDepth && cur != null && cur > 1; i++) {
    if (targets.has(cur)) return targets.get(cur);
    cur = ps.get(cur)?.ppid ?? null;
  }
  return null;
}

// `docker ps --format '{{json .}}'` -> [{name, project, workdir, ports: [{address, port}]}]
export function parseDockerPs(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const labels = parseLabels(j.Labels ?? "");
    out.push({
      name: String(j.Names ?? "").split(",")[0],
      project: labels["com.docker.compose.project"] ?? null,
      workdir: labels["com.docker.compose.project.working_dir"] ?? null,
      ports: parseDockerPorts(j.Ports ?? ""),
    });
  }
  return out;
}

function parseLabels(s) {
  const out = {};
  for (const part of String(s).split(",")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

// "127.0.0.1:4000->4000/tcp, :::5432->5432/tcp, 0.0.0.0:8000-8002->8000-8002/tcp"
export function parseDockerPorts(s) {
  const out = [];
  for (const part of String(s).split(",")) {
    const m = part.trim().match(/^(.*):(\d+)(?:-(\d+))?->\d+(?:-\d+)?\/tcp$/);
    if (!m) continue;
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    for (let p = from; p <= to && p - from < 1024; p++) out.push({ address: normalizeAddress(m[1].replace(/^\[|\]$/g, "")), port: p });
  }
  return out;
}

export function isDockerProcess(name) {
  return /^com\.docker|vpnkit|docker-proxy|^OrbStack|^Docker/i.test(name ?? "");
}

// Groups raw listeners into rows. First per (pid, port) with every address it
// binds, then prefork workers (same process name, port and addresses, e.g.
// httpd, php-fpm, nginx) fold into one row whose `pid` is the group's parent
// and `pids` lists all of them. `shared` marks ports more than one such row
// listens on (a real conflict, e.g. a local postgres and a container on 5432).
// `ps` (optional, Map from parsePs) picks the parent of a worker group.
export function groupListeners(list, ps = null) {
  const byKey = new Map();
  for (const l of list) {
    const key = `${l.pid}:${l.port}`;
    let row = byKey.get(key);
    if (!row) {
      row = { pid: l.pid, port: l.port, process: l.process, uid: l.uid, user: l.user, addresses: [] };
      byKey.set(key, row);
    }
    if (!row.addresses.includes(l.address)) row.addresses.push(l.address);
  }
  const groups = new Map();
  for (const r of byKey.values()) {
    r.addresses.sort((a, b) => addrRank(a) - addrRank(b) || a.localeCompare(b));
    const gk = `${r.port}|${r.process}|${r.addresses.join(",")}|${r.pid == null ? "?" : "p"}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(r);
  }
  const rows = [];
  for (const members of groups.values()) {
    const pids = members.map((m) => m.pid).filter((p) => p != null).sort((a, b) => a - b);
    const set = new Set(pids);
    // The parent: a member whose parent is not in the group; else the lowest pid.
    const root = (ps && pids.find((p) => !set.has(ps.get(p)?.ppid))) ?? pids[0] ?? null;
    const head = members.find((m) => m.pid === root) ?? members[0];
    rows.push({ ...head, pid: root, pids, key: `${root}:${head.port}:${head.addresses.join(",")}` });
  }
  const perPort = new Map();
  for (const r of rows) perPort.set(r.port, (perPort.get(r.port) ?? 0) + 1);
  for (const r of rows) r.shared = perPort.get(r.port) > 1;
  rows.sort((a, b) => a.port - b.port || (a.pid ?? 0) - (b.pid ?? 0));
  return rows;
}

function addrRank(a) {
  if (a === "*") return 0;
  if (a.includes(".")) return 1;
  return 2;
}

// Roots: [{path, name, weight?}] (space folders and live pane cwds). The longest
// matching path wins; on the same path the name with the most weight wins (give
// pane cwds more weight than space folders: a folder can be stale), and a path
// whose basename equals the name counts extra. Paths equal to or above `home`
// (and "/") never count as a project.
export function projectFor(cwd, roots, home) {
  if (!cwd) return null;
  const h = trimSlash(home);
  let bestLen = -1;
  let score = new Map();
  for (const r of roots) {
    const p = trimSlash(r.path);
    if (!p || p === "/" || (h && (p === h || h.startsWith(p + "/")))) continue;
    if (!(cwd === p || cwd.startsWith(p + "/"))) continue;
    if (p.length < bestLen) continue;
    if (p.length > bestLen) { bestLen = p.length; score = new Map(); }
    const base = p.slice(p.lastIndexOf("/") + 1);
    const w = (r.weight ?? 1) + (base === r.name ? 0.5 : 0);
    score.set(r.name, (score.get(r.name) ?? 0) + w);
  }
  let best = null;
  for (const [name, w] of score) if (!best || w > best.w) best = { name, w };
  return best?.name ?? null;
}

function trimSlash(p) {
  if (!p) return "";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

// Lowercase haystack for the search field.
export function matches(row, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  const hay = [row.port, row.process, row.pid, row.project, row.container, row.addresses?.join(" ")].filter((x) => x != null && x !== "").join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

// Why terminating this row is refused, or null when allowed.
export function terminateBlocker(row, selfPids = []) {
  if (row.pid == null) return "No PID known for this listener";
  if (row.pid < 500) return `PID ${row.pid} is a system process`;
  if (row.uid === 0) return "Owned by root";
  if (selfPids.includes(row.pid) || /herdr/i.test(row.process ?? "")) return "That is part of Herdr";
  if (isDockerProcess(row.process)) return row.container ? `Managed by Docker: stop ${row.container} instead` : "Managed by Docker";
  return null;
}

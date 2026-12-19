// Compose service health for the bar: one `docker ps -a` every poll (only while the window is
// visible), a chip for the focused repo's compose project, and crash / recovery toasts with a
// cooldown. Read-only: never starts, stops or removes anything.
import { exec } from "herdr";

const COOLDOWN_MS = 5 * 60_000;
// Exit codes from a deliberate stop: 0 (clean), 130 (SIGINT), 143 (SIGTERM), and 255, which is
// what containers show after Docker Desktop itself quit while they were running.
const CLEAN_EXIT = new Set([0, 130, 143, 255]);

// Pure: one `docker ps -a --format '{{json .}}'` line -> container. Exported for tests.
export function parseContainer(line) {
  let d;
  try { d = JSON.parse(line); } catch { return null; }
  const labels = {};
  // Label values can contain commas (depends_on); split on ",key=" boundaries only.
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

// Pure: container -> "up" | "starting" | "done" | "down" | "unhealthy" | "restarting" | "paused" | "created"
export function verdict(c) {
  if (c.state === "running") return c.health === "unhealthy" ? "unhealthy" : c.health === "starting" ? "starting" : "up";
  if (c.state === "restarting") return "restarting";
  if (c.state === "paused") return "paused";
  if (c.state === "created") return "created";
  if (c.state === "exited" || c.state === "dead") return c.exitCode != null && CLEAN_EXIT.has(c.exitCode) ? "done" : "down";
  return c.state || "unknown";
}

const BAD = new Set(["down", "unhealthy", "restarting"]);

// Pure: previous verdicts + current containers -> events. Exported for tests.
export function transitions(prev, containers) {
  const events = [];
  for (const c of containers) {
    if (c.oneoff || !c.project) continue;
    const before = prev.get(c.id);
    const now = verdict(c);
    if (before === undefined || before === now) continue;
    if (BAD.has(now) && !BAD.has(before)) events.push({ kind: "bad", c, now, before });
    else if (!BAD.has(now) && BAD.has(before) && (now === "up")) events.push({ kind: "recovered", c, now, before });
  }
  return events;
}

export class ServiceTracker {
  constructor() {
    this.containers = [];
    this.prev = new Map(); // id -> verdict
    this.alerted = new Map(); // id -> last bad alert ms
    this.available = null; // null unknown, false daemon down / no CLI
    this.busy = false;
  }

  async refresh() {
    if (this.busy) return [];
    this.busy = true;
    try {
      const r = await exec("docker", ["ps", "-a", "--format", "{{json .}}"], { timeout: 5000 });
      if (r.code !== 0) { this.available = false; this.containers = []; return []; }
      this.available = true;
      const list = r.stdout.split("\n").filter(Boolean).map(parseContainer).filter(Boolean);
      const first = this.prev.size === 0 && this.containers.length === 0;
      const events = first ? [] : transitions(this.prev, list);
      this.prev = new Map(list.map((c) => [c.id, verdict(c)]));
      this.containers = list;
      const now = Date.now();
      return events.filter((e) => {
        if (e.kind === "bad") {
          if (now - (this.alerted.get(e.c.id) ?? 0) < COOLDOWN_MS) return false;
          this.alerted.set(e.c.id, now);
          return true;
        }
        // Only announce recovery for something we alerted on.
        return this.alerted.has(e.c.id);
      });
    } catch {
      this.available = false;
      this.containers = [];
      return [];
    } finally {
      this.busy = false;
    }
  }

  // Compose project whose working dir contains cwd (or the reverse for monorepo subfolders).
  projectFor(cwd) {
    if (!cwd) return null;
    let best = null;
    for (const c of this.containers) {
      if (!c.workdir || c.oneoff) continue;
      if (cwd === c.workdir || cwd.startsWith(c.workdir + "/")) {
        if (!best || c.workdir.length > best.workdir.length) best = { project: c.project, workdir: c.workdir };
      }
    }
    if (!best) return null;
    const list = this.containers.filter((c) => c.project === best.project && !c.oneoff);
    return { ...best, list, verdicts: list.map((c) => ({ c, v: verdict(c) })) };
  }
}

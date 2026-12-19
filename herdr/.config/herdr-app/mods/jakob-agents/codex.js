// Copy of jakob-bar/codex.js (Herdr refuses cross-mod imports) — keep both in sync.
// Codex context + rate limits from its own rollout files (~/.codex/sessions/Y/M/D/rollout-*.jsonl).
// No hook needed: a Codex terminal is matched to the rollout whose session_meta cwd equals the
// terminal's folder and that was created closest after the process started.
import { exec, hc, home } from "herdr";

const TAIL_BYTES = 262144;
// Codex's TUI reserves a fixed baseline (system prompt, tools) when it shows "context left".
const BASELINE_TOKENS = 12_000;

// Pure: rollout text -> last token_count event { context, window, pct, limits, at }. Exported for tests.
export function lastTokenCount(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"token_count"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const p = d?.payload;
    if (p?.type !== "token_count") continue;
    const last = p.info?.last_token_usage;
    const window = p.info?.model_context_window ?? null;
    const context = last?.total_tokens ?? null;
    return {
      context,
      window,
      pct: context != null && window ? codexUsedPct(context, window) : null,
      limits: normalizeCodexLimits(p.rate_limits),
      at: Date.parse(d.timestamp) || null,
    };
  }
  return null;
}

// Same arithmetic as Codex's "% context left", expressed as used.
export function codexUsedPct(tokens, window) {
  if (window <= BASELINE_TOKENS) return 100;
  const effective = window - BASELINE_TOKENS;
  const used = Math.max(0, tokens - BASELINE_TOKENS);
  return Math.min(100, Math.max(0, Math.round((used / effective) * 100)));
}

export function normalizeCodexLimits(r) {
  if (!r) return null;
  const win = (w) => w && typeof w.used_percent === "number"
    ? { pct: Math.round(w.used_percent), resets: w.resets_at ? w.resets_at * 1000 : null, minutes: w.window_minutes ?? null }
    : null;
  return { source: "codex", plan: r.plan_type ?? null, short: win(r.primary), long: win(r.secondary), reached: r.rate_limit_reached_type ?? null };
}

export function normalizeClaudeLimits(r) {
  if (!r) return null;
  const win = (w, minutes) => w && typeof w.used_percentage === "number"
    ? { pct: Math.round(w.used_percentage), resets: w.resets_at ? w.resets_at * 1000 : null, minutes }
    : null;
  return { source: "claude", plan: null, short: win(r.five_hour, 300), long: win(r.seven_day, 10080), reached: null };
}

// "5h" / "wk" labels from the window length.
export function windowLabel(minutes) {
  if (!minutes) return "";
  if (minutes % 10080 === 0) return minutes === 10080 ? "wk" : `${minutes / 10080}wk`;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

// Pure: pick the rollout for a process. candidates: [{ path, cwd, created }] (created = ms).
export function pickRollout(candidates, cwd, startedMs) {
  const same = candidates.filter((c) => c.cwd === cwd);
  if (!same.length) return null;
  const after = same.filter((c) => c.created >= startedMs - 10_000);
  const pool = after.length ? after : same; // resumed sessions append to an older file
  return pool.sort((a, b) => Math.abs(a.created - startedMs) - Math.abs(b.created - startedMs))[0];
}

// rollout-2026-12-19T20-53-30-<uuid>.jsonl -> local time ms
export function createdFromName(path) {
  const m = path.match(/rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

export class CodexTracker {
  constructor() {
    this.info = new Map(); // address -> { context, window, pct, limits, path, at, status }
    this.map = new Map(); // address -> { pid, path }
    this.busy = false;
  }

  isCodex(a) {
    return /codex/i.test(`${a.app ?? ""} ${a.program ?? ""}`);
  }

  async processInfo(address) {
    const r = await hc(["get", address, "--json"]);
    const d = JSON.parse(r.stdout);
    const pid = d?.foreground?.pid ?? null;
    let cwd = d?.foreground?.cwd ?? d?.cwd ?? null;
    let started = null;
    if (pid) {
      const ps = await exec("ps", ["-o", "lstart=", "-p", String(pid)], { timeout: 2000 });
      started = Date.parse(ps.stdout.trim()) || null;
      if (!cwd) {
        const l = await exec("lsof", ["-a", "-d", "cwd", "-p", String(pid), "-Fn"], { timeout: 3000 });
        cwd = l.stdout.split("\n").find((x) => x.startsWith("n"))?.slice(1) ?? null;
      }
    }
    return { pid, cwd, started };
  }

  async candidates(sinceMs) {
    const minutes = Math.max(2, Math.ceil((Date.now() - sinceMs) / 60_000) + 2);
    // Recently written rollouts only; first line (session_meta) cut short, cwd read by regex.
    const script = 'find "$1" -name "rollout-*.jsonl" -mmin "-$2" 2>/dev/null | head -50 | while read -r f; do printf "%s\\t" "$f"; head -c 6000 "$f" | head -n 1 | grep -o \'"cwd":"[^"]*"\' | head -1; echo; done';
    const r = await exec("sh", ["-c", script, "sh", `${home()}/.codex/sessions`, String(minutes)], { timeout: 5000 });
    const out = [];
    for (const line of r.stdout.split("\n")) {
      const [path, cwdPart] = line.split("\t");
      if (!path || !cwdPart) continue;
      const cwd = cwdPart.match(/"cwd":"([^"]*)"/)?.[1];
      const created = createdFromName(path);
      if (cwd && created) out.push({ path, cwd, created });
    }
    return out;
  }

  async refresh(agentList, force = false) {
    if (this.busy) return;
    this.busy = true;
    try {
      const list = agentList.filter((a) => this.isCodex(a));
      const live = new Set(list.map((a) => a.address));
      for (const k of [...this.info.keys()]) if (!live.has(k)) { this.info.delete(k); this.map.delete(k); }
      await Promise.all(list.map(async (a) => {
        const prev = this.info.get(a.address);
        if (!force && prev?.context != null && a.status !== "working" && prev.status === a.status) return;
        try {
          let m = this.map.get(a.address);
          const p = await this.processInfo(a.address);
          if (!m || m.pid !== p.pid) {
            if (!p.pid || !p.cwd || !p.started) return;
            const pick = pickRollout(await this.candidates(p.started), p.cwd, p.started);
            if (!pick) { this.info.set(a.address, { unmapped: true, status: a.status }); return; }
            m = { pid: p.pid, path: pick.path };
            this.map.set(a.address, m);
          }
          const r = await exec("tail", ["-c", String(TAIL_BYTES), m.path], { timeout: 3000 });
          const tc = r.code === 0 ? lastTokenCount(r.stdout) : null;
          this.info.set(a.address, tc ? { ...tc, path: m.path, status: a.status } : { path: m.path, status: a.status });
        } catch { /* one agent failing must not hide the others */ }
      }));
    } finally {
      this.busy = false;
    }
  }

  get(address) {
    return this.info.get(address) ?? null;
  }
}

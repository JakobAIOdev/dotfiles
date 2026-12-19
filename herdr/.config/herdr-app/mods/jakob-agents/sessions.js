// Copied from mods/jakob-bar/sessions.js (cross-mod imports are not allowed). Keep in sync by hand.
// Claude Code session insight for Herdr agents.
// Mapping: agent terminal --(hc get: foreground.pid)--> claude pid
//          --(~/.local/state/jakob-herdr/sessions/<pid>.json, written by the
//          jakob-session-map hook)--> transcript --(last assistant usage)--> context.
// Everything shown is measured from the transcript except the context window size,
// which Claude Code does not record: percentages are therefore marked as estimates.
import { agents, hc, exec, readTextFile, home } from "herdr";

const TAIL_BYTES = 262144;
const DEFAULT_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

// Pure: last assistant usage in a JSONL tail. Exported for tests.
export function lastUsage(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; } // first line of a tail is usually cut
    const m = d?.message;
    if (d?.type !== "assistant" || !m?.usage) continue;
    const u = m.usage;
    const context = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    return { model: m.model ?? null, context, output: u.output_tokens ?? 0, at: Date.parse(d.timestamp) || null };
  }
  return null;
}

// Context window is never reported; infer the smallest window consistent with what we saw.
export function windowFor(model, context) {
  if (model && /\[1m\]|-1m\b/i.test(model)) return { size: LARGE_WINDOW, inferred: false };
  return { size: context > DEFAULT_WINDOW ? LARGE_WINDOW : DEFAULT_WINDOW, inferred: true };
}

// used_percentage is an integer, so back-computing the window is imprecise at low usage.
// Pick the known window size that reproduces Claude Code's percentage exactly.
export function effectiveWindow(used, pct, reported) {
  const sizes = [...new Set([200_000, 400_000, 500_000, 800_000, 1_000_000, reported].filter((n) => typeof n === "number" && n > 0))];
  const fit = sizes.filter((n) => [Math.round, Math.floor, Math.ceil].some((f) => f((used / n) * 100) === pct));
  if (fit.length) return fit.reduce((a, b) => (Math.abs(used * 100 / pct - a) <= Math.abs(used * 100 / pct - b) ? a : b));
  return null;
}

export function level(pct) {
  if (pct >= 90) return "critical";
  if (pct >= 80) return "warning";
  if (pct >= 60) return "elevated";
  return "normal";
}

export function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export class SessionTracker {
  constructor() {
    this.pidByAddress = new Map(); // address -> { pid, at }
    this.info = new Map();         // address -> { session, model, context, window, pct, level, output, at }
    this.notified = new Set();     // `${session}:${threshold}`
    this.busy = false;
  }

  isClaude(a) {
    return a.app === "claude-code" || a.program?.key === "claude";
  }

  async pidFor(address) {
    const cached = this.pidByAddress.get(address);
    if (cached && Date.now() - cached.at < 60_000) return cached.pid;
    const r = await hc(["get", address, "--json"]);
    let pid = null;
    try { pid = JSON.parse(r.stdout)?.foreground?.pid ?? null; } catch { /* fail soft */ }
    this.pidByAddress.set(address, { pid, at: Date.now() });
    return pid;
  }

  // Claude Code's own numbers, recorded by the silent statusLine
  // (~/.claude/hooks/jakob-context-capture.py). Its used_percentage is measured against the
  // effective window (e.g. 400k for a 1M model), so derive that window from it.
  async reportedWindow(pid, session) {
    try {
      const rec = JSON.parse(await readTextFile(`${home()}/.local/state/jakob-herdr/context/${pid}.json`) ?? "null");
      const cw = rec?.session_id === session ? rec.context_window : null;
      // Account-wide: keep the most recently reported numbers across sessions.
      if (rec?.session_id === session && rec.rate_limits && (rec.updated_ms ?? 0) >= (this.rateLimits?.at ?? 0)) {
        this.rateLimits = { ...rec.rate_limits, at: rec.updated_ms ?? 0 };
      }
      const used = cw?.total_input_tokens, pct = cw?.used_percentage;
      if (typeof used === "number" && typeof pct === "number" && pct >= 1 && used > 0) {
        const size = effectiveWindow(used, pct, cw.context_window_size);
        if (size) return { size, inferred: false, source: "claude" };
      }
      if (typeof cw?.context_window_size === "number") return { size: cw.context_window_size, inferred: false, source: "claude" };
    } catch { /* fall back to inference */ }
    return null;
  }

  // Refresh all Claude agents; `force` re-reads idle ones too.
  async refresh(force = false) {
    if (this.busy) return [];
    this.busy = true;
    const crossings = [];
    try {
      const list = agents().filter((a) => this.isClaude(a));
      const live = new Set(list.map((a) => a.address));
      for (const k of [...this.info.keys()]) if (!live.has(k)) this.info.delete(k);
      await Promise.all(list.map(async (a) => {
        const prev = this.info.get(a.address);
        // Skip idle agents we already resolved; keep retrying unmapped ones (hook registers on next prompt).
        if (!force && prev?.session && prev?.context && a.status !== "working" && prev.status === a.status) return;
        try {
          const pid = await this.pidFor(a.address);
          if (!pid) return;
          const rec = JSON.parse(await readTextFile(`${home()}/.local/state/jakob-herdr/sessions/${pid}.json`) ?? "null");
          if (!rec?.transcript_path) { this.info.set(a.address, { unmapped: true, status: a.status }); return; }
          const r = await exec("tail", ["-c", String(TAIL_BYTES), rec.transcript_path], { timeout: 3000 });
          const u = r.code === 0 ? lastUsage(r.stdout) : null;
          if (!u) { this.info.set(a.address, { session: rec.session_id, status: a.status }); return; }
          const win = (await this.reportedWindow(pid, rec.session_id)) ?? windowFor(u.model, u.context);
          const pct = Math.min(100, Math.round((u.context / win.size) * 100));
          const info = { session: rec.session_id, ...u, window: win, pct, level: level(pct), status: a.status };
          this.info.set(a.address, info);
          for (const t of [80, 90]) {
            const key = `${rec.session_id}:${t}`;
            if (pct >= t && !this.notified.has(key)) {
              this.notified.add(key);
              if (prev?.pct !== undefined && prev.pct < t) crossings.push({ agent: a, info, threshold: t });
            }
          }
        } catch { /* one agent failing must not hide the others */ }
      }));
    } finally {
      this.busy = false;
    }
    return crossings;
  }

  get(address) {
    return this.info.get(address) ?? null;
  }
}

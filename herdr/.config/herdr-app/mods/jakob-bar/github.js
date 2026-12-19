// GitHub status for the focused repo/branch via the user's `gh` (existing auth, no tokens here).
// One request per (repo, branch) at most every 90 s; nothing for remote spaces.
import { exec } from "herdr";

const TTL_MS = 90_000;
const FAIL = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

// Pure: statusCheckRollup -> { total, failed, pending, firstFailUrl }. Exported for tests.
export function summarizeChecks(rollup) {
  const s = { total: 0, failed: 0, pending: 0, firstFailUrl: null };
  for (const c of rollup ?? []) {
    s.total++;
    const done = c.__typename === "StatusContext" ? c.state !== "PENDING" && c.state !== "EXPECTED" : c.status === "COMPLETED";
    const verdict = c.__typename === "StatusContext" ? c.state : c.conclusion;
    if (!done) s.pending++;
    else if (FAIL.has(verdict)) {
      s.failed++;
      s.firstFailUrl ??= c.detailsUrl ?? c.targetUrl ?? null;
    }
  }
  return s;
}

export function ciState(sum) {
  if (!sum || sum.total === 0) return "none";
  if (sum.failed) return "failed";
  if (sum.pending) return "pending";
  return "passed";
}

export class GitHubTracker {
  constructor() {
    this.cache = new Map(); // key -> { at, data }
    this.inflight = new Set();
    this.lastState = new Map(); // key -> ci state, for transition toasts
  }

  get(cwd, branch) {
    return this.cache.get(`${cwd}|${branch}`)?.data ?? null;
  }

  // Returns { key, prev, next, data } when the CI state changed, else null.
  async refresh(cwd, branch, force = false) {
    if (!cwd || !branch) return null;
    const key = `${cwd}|${branch}`;
    const hit = this.cache.get(key);
    if (!force && hit && Date.now() - hit.at < TTL_MS) return null;
    if (this.inflight.has(key)) return null;
    this.inflight.add(key);
    let data = null;
    try {
      const pr = await exec("gh", ["pr", "view", "--json", "number,title,state,isDraft,url,reviewDecision,statusCheckRollup"], { cwd, timeout: 10_000 });
      if (pr.code === 0) {
        const d = JSON.parse(pr.stdout);
        const checks = summarizeChecks(d.statusCheckRollup);
        data = { kind: "pr", number: d.number, title: d.title, state: d.state, draft: d.isDraft, url: d.url, review: d.reviewDecision || null, checks, ci: ciState(checks) };
      } else if (/no pull requests found/i.test(pr.stderr)) {
        // No PR: show the latest workflow run of this branch, if any (e.g. main).
        const run = await exec("gh", ["run", "list", "--branch", branch, "--limit", "1", "--json", "status,conclusion,workflowName,url"], { cwd, timeout: 10_000 });
        const r = run.code === 0 ? JSON.parse(run.stdout)[0] : null;
        if (r) {
          const ci = r.status !== "completed" ? "pending" : r.conclusion === "success" ? "passed" : ["skipped", "neutral"].includes(r.conclusion) ? "none" : "failed";
          data = { kind: "run", workflow: r.workflowName, url: r.url, ci };
        } else data = { kind: "none" };
      } else data = { kind: "error", message: pr.stderr.trim().split("\n")[0] };
    } catch (e) {
      data = { kind: "error", message: String(e?.message ?? e) };
    } finally {
      this.inflight.delete(key);
    }
    this.cache.set(key, { at: Date.now(), data });
    const prev = this.lastState.get(key);
    const next = data?.ci ?? "none";
    this.lastState.set(key, next);
    return prev && prev !== next ? { key, prev, next, data } : null;
  }
}

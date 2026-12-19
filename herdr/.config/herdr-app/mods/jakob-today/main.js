// Today: a calm start-of-session briefing. Opened as a dialog with `mod.open {name: "jakob-today"}`.
// Sections load on their own and fill in: agents needing you (live), your commits since
// yesterday 00:00 across ~/GitRepos/* and ~/Coding/* (+ launcher profiles), open PRs via `gh`,
// compose projects with containers down/unhealthy, and Claude / Codex usage limits.
// Keys: up/down select an actionable row, Enter acts, r refreshes, Esc closes.
// Read-only: never fetches, pulls, pushes or touches containers. Results are cached in memory
// for 5 min; reopening within that window shows them at once and refreshes in the background.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, exec, run, theme, props, closeOverlay, home, checking, readTextFile } from "herdr";
import * as fs from "fs/promises";
import {
  yesterdayStart, ago, shortAgo, runPool, attention, PROBE_SCRIPT, parseProbe, repoDirs,
  summarizeRepos, repoTotals, parsePrs, safeUrl, ghAuthMissing, serviceProblems,
  newestClaudeLimits, codexLimits, fmtLimit, limitLevel,
} from "./model.js";

const ARM_MS = 700;
const CACHE_MS = 5 * 60_000;
const REPO_CONCURRENCY = 6;
const REPO_TIMEOUT_MS = 8000;
const COMMITS_SHOWN = 4;
const REVIEWS_SHOWN = 6;
const COMPACT_SHOWN = 6;
const SECTIONS = ["git", "github", "services", "usage"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Shared by every copy of this module version, so a reopened dialog starts from it.
// section -> { state: "loading" | "ok" | "error", data, error, at, ms }
const CACHE = {};
// section -> { started, promise }: a reopen joins a load that is still running.
const INFLIGHT = {};

function tilde(p) {
  const h = home();
  return p && h && p.startsWith(h) ? "~" + p.slice(h.length) : p ?? "";
}

// ---- loaders (return data or throw) -----------------------------------------

async function loadGit() {
  const h = home();
  const since = yesterdayStart();
  const [found, profiles] = await Promise.all([
    exec("find", [`${h}/GitRepos`, `${h}/Coding`, "-mindepth", "2", "-maxdepth", "2", "-name", ".git"], { timeout: 5000 }),
    readTextFile(`${h}/.config/jakob-herdr/projects.json`).catch(() => null),
  ]);
  let extra = [];
  try { extra = (JSON.parse(profiles ?? "{}").projects ?? []).map((p) => p.folder).filter(Boolean); } catch { /* no profiles */ }
  const dirs = repoDirs(found.stdout, extra, h);
  let failed = 0;
  const results = await runPool(dirs, REPO_CONCURRENCY, async (dir) => {
    try {
      const r = await exec("sh", ["-c", PROBE_SCRIPT, "sh", since.arg], { cwd: dir, timeout: REPO_TIMEOUT_MS });
      return { dir, probe: parseProbe(r.stdout) };
    } catch {
      failed++; // timeout or folder gone: skip it, count it
      return { dir, probe: null };
    }
  });
  const repos = summarizeRepos(results);
  return { repos, totals: repoTotals(repos), scanned: dirs.length, failed, since: since.date.getTime() };
}

async function loadGitHub() {
  const fields = "repository,number,title,url,isDraft,updatedAt";
  const gh = (args) => exec("gh", ["search", "prs", ...args], { timeout: 15_000 });
  const [mine, review, failing] = await Promise.all([
    gh(["--author=@me", "--state=open", "--limit", "30", "--json", fields]),
    gh(["--review-requested=@me", "--state=open", "--limit", "30", "--json", fields]),
    // Check status, the cheap way: one more search instead of one call per PR.
    gh(["--author=@me", "--state=open", "--checks=failure", "--limit", "30", "--json", "repository,number"]).catch(() => null),
  ]);
  if (mine.code !== 0) {
    if (ghAuthMissing(mine.stderr)) return { auth: false };
    throw new Error(mine.stderr.trim().split("\n")[0] || `gh exited ${mine.code}`);
  }
  const failingKeys = new Set((failing?.code === 0 ? parsePrs(failing.stdout) ?? [] : []).map((p) => `${p.repo}#${p.number}`));
  const mark = (list) => (list ?? []).map((p) => ({ ...p, failing: failingKeys.has(`${p.repo}#${p.number}`) }));
  return {
    auth: true,
    mine: mark(parsePrs(mine.stdout)),
    review: review.code === 0 ? mark(parsePrs(review.stdout)) : null,
    checks: failing?.code === 0,
  };
}

async function loadServices() {
  let r;
  try {
    r = await exec("docker", ["ps", "-a", "--format", "{{json .}}"], { timeout: 5000 });
  } catch {
    return { available: false };
  }
  if (r.code !== 0) return { available: false };
  return { available: true, ...serviceProblems(r.stdout) };
}

async function loadUsage() {
  const h = home();
  const dir = `${h}/.local/state/jakob-herdr/context`;
  let claude = null;
  try {
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).slice(0, 64);
    const texts = await Promise.all(names.map((n) => readTextFile(`${dir}/${n}`).catch(() => null)));
    claude = newestClaudeLimits(texts.filter(Boolean));
  } catch { /* no captures yet */ }

  let codex = null;
  try {
    // Newest rollouts of the last 8 days by mtime; the first that carries rate limits wins.
    const script = 'find "$1" -name "rollout-*.jsonl" -mtime -8 -exec stat -f "%m %N" {} + 2>/dev/null | sort -rn | head -3 | cut -d" " -f2-';
    const list = await exec("sh", ["-c", script, "sh", `${h}/.codex/sessions`], { timeout: 5000 });
    for (const path of list.stdout.split("\n").filter(Boolean)) {
      const tail = await exec("tail", ["-c", "262144", path], { timeout: 3000 });
      codex = tail.code === 0 ? codexLimits(tail.stdout) : null;
      if (codex) break;
    }
  } catch { /* no Codex sessions */ }
  return { claude, codex };
}

const LOADERS = { git: loadGit, github: loadGitHub, services: loadServices, usage: loadUsage };

function load(section) {
  const f = INFLIGHT[section];
  // A copy closed mid-load has its calls cancelled; don't wait on that forever.
  if (f && Date.now() - f.started < 30_000) return f.promise;
  const started = Date.now();
  const promise = (async () => {
    try {
      const data = await LOADERS[section]();
      CACHE[section] = { state: "ok", data, error: null, at: Date.now(), ms: Date.now() - started };
    } catch (e) {
      const prev = CACHE[section];
      CACHE[section] = { state: "error", data: prev?.data ?? null, error: String(e?.message ?? e), at: Date.now(), ms: Date.now() - started };
    } finally {
      if (INFLIGHT[section]?.started === started) delete INFLIGHT[section];
    }
  })();
  INFLIGHT[section] = { started, promise };
  return promise;
}

// ---- view -------------------------------------------------------------------

export default class Today extends View {
  init(_props, cx) {
    // Ignore Enter and letters right after opening: typing into a terminal must not act here.
    this.openedAt = Date.now();
    this.selKey = null;
    this.msg = null; // { text, level }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.handle.focus();
    if (checking()) return;
    cx.timer.after(600, () => this.handle.focus());
    const now = Date.now();
    for (const s of SECTIONS) if (CACHE[s] && now - CACHE[s].at > CACHE_MS) delete CACHE[s];
    this.refresh(cx);
    // Durations and "resets in" age with the clock; once a minute is enough.
    cx.timer.every(60_000, (cx) => cx.notify());
  }

  refresh(cx) {
    for (const s of SECTIONS) {
      cx.spawn(async (cx) => {
        await load(s);
        cx.notify();
      });
    }
  }

  armed() {
    return Date.now() - this.openedAt >= ARM_MS;
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  // Actionable rows in display order: { key, kind, ... }.
  actions() {
    const out = [];
    for (const a of attention(agents())) out.push({ key: `a:${a.address}`, kind: "agent", a });
    const gh = CACHE.github?.data;
    if (gh?.auth) {
      for (const p of gh.mine ?? []) out.push({ key: `p:${p.url}`, kind: "pr", p });
      for (const p of (gh.review ?? []).slice(0, REVIEWS_SHOWN)) out.push({ key: `r:${p.url}`, kind: "pr", p });
    }
    const sv = CACHE.services?.data;
    if (sv?.available) for (const g of sv.problems) out.push({ key: `s:${g.project}`, kind: "service", g });
    return out;
  }

  selected(list = this.actions()) {
    return list.find((r) => r.key === this.selKey) ?? list[0] ?? null;
  }

  act(row) {
    if (!row || !this.armed()) return;
    if (row.kind === "agent") {
      this.close();
      run("agent.focus", { terminal: row.a.address });
    } else if (row.kind === "pr") {
      const url = safeUrl(row.p.url);
      if (!url) { this.msg = { text: "Not a GitHub link; not opened", level: "error" }; return; }
      this.close();
      exec("open", [url]).catch(() => {});
    } else if (row.kind === "service") {
      this.close();
      run("mod.open", { name: "jakob-docker" });
    }
  }

  key(e, cx) {
    const m = e.modifiers ?? {};
    const plain = !m.platform && !m.control && !m.alt;
    const list = this.actions();
    const row = this.selected(list);
    const i = Math.max(0, list.indexOf(row));
    const k = e.key;
    if (k === "escape") return this.close();
    if (k === "down" || k === "up" || (plain && (k === "j" || k === "k"))) {
      if (!list.length) return;
      const j = k === "down" || k === "j" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
      this.selKey = list[j].key;
      const idx = this.childIndex.get(this.selKey);
      if (idx != null) this.scroll.scroll_to_item(idx);
    } else if (k === "enter") this.act(row);
    else if (plain && k === "r") {
      if (!this.armed()) return;
      this.msg = null;
      this.refresh(cx);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const list = this.actions();
    const sel = this.selected(list);
    const now = Date.now();

    // Every line is a direct child of the scroll area, so scroll_to_item can reach a row.
    const items = [];
    this.childIndex = new Map();
    const push = (el, key = null) => {
      if (key) this.childIndex.set(key, items.length);
      items.push(el);
    };
    const ctx = { t, sel, now, push };

    this.attentionSection(ctx);
    this.gitSection(ctx);
    this.githubSection(ctx);
    this.servicesSection(ctx);
    this.usageSection(ctx);

    const d = new Date(now);
    const loading = SECTIONS.some((s) => INFLIGHT[s]);
    const oldest = Math.min(...SECTIONS.map((s) => CACHE[s]?.at ?? now));
    const head = h_flex().items_center().gap(10)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Today"))
      .child(div().text_size(12).text_color(t.muted).child(`${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`))
      .child(div().flex_1())
      .child(div().text_size(11.5).text_color(t.dim).child(
        checking() ? "" : loading ? "updating…" : now - oldest > 30_000 ? `updated ${ago(oldest, now)} ago` : ""))
      .child(div().id("td-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const body = v_flex().id("td-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(items);

    const footer = h_flex().h(32).flex_none().pt(8).gap(14).items_center().border_t(1).border_color(t.border)
      .text_size(11.5).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().text_color(this.msg?.level === "error" ? t.ansi1 : t.dim)
        .child(this.msg?.text ?? (sel ? this.hint(sel) : "")))
      .child(div().flex_none().child("↑↓ select · ↵ open · r refresh · Esc close"));

    return v_flex().id("today").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .child(body)
      .child(footer);
  }

  hint(sel) {
    if (sel.kind === "agent") return `Enter: go to ${sel.a.space} · ${sel.a.place}`;
    if (sel.kind === "pr") return `Enter: open ${sel.p.repo}#${sel.p.number} in the browser`;
    return `Enter: open Docker for ${sel.g.project}`;
  }

  // ---- building blocks ----

  header(ctx, title, right = "", status = null) {
    const { t } = ctx;
    ctx.push(h_flex().h(28).flex_none().pt(10).px(8).gap(8).items_center()
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(title))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(right))
      .when(Boolean(status), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(status))));
  }

  line(ctx, text, color = null) {
    const { t } = ctx;
    ctx.push(div().h(24).flex_none().px(8).flex().items_center().text_size(12.5)
      .text_color(color ?? t.dim).child(div().truncate().child(text)));
  }

  // Shared state line for a section that hasn't produced data yet.
  pending(ctx, section, what) {
    const c = CACHE[section];
    if (checking()) { this.line(ctx, `${what} load in the app`); return true; }
    if (!c) { this.line(ctx, "loading…"); return true; }
    if (c.state === "error" && !c.data) { this.line(ctx, `Could not load: ${c.error}`, ctx.t.ansi1); return true; }
    return false;
  }

  errorNote(ctx, section) {
    const c = CACHE[section];
    if (c?.state === "error" && c.data) this.line(ctx, `Last refresh failed: ${c.error}`, ctx.t.ansi1);
  }

  actionRow(ctx, key, onClick, children) {
    const { t, sel } = ctx;
    const on = sel?.key === key;
    ctx.push(h_flex().id(`td-${key}`).h(28).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.selKey = key; onClick(); cx.notify(); })
      .children(children), key);
  }

  status(t, color, word, w = 64) {
    return h_flex().w(w).flex_none().gap(6).items_center()
      .child(div().size(7).flex_none().rounded(4).bg(color))
      .child(div().text_size(12).text_color(t.foreground).child(word));
  }

  // ---- sections ----

  attentionSection(ctx) {
    const { t } = ctx;
    const list = attention(agents(), ctx.now);
    const waiting = list.filter((a) => a.status === "blocked").length;
    const summary = list.length ? [waiting ? `${waiting} waiting` : null, list.length - waiting ? `${list.length - waiting} done` : null].filter(Boolean).join(" · ") : "";
    this.header(ctx, "Attention now", summary);
    if (!list.length) return this.line(ctx, "No agent is waiting for you");
    for (const a of list) {
      const row = { key: `a:${a.address}`, kind: "agent", a };
      this.actionRow(ctx, row.key, () => this.act(row), [
        this.status(t, a.status === "blocked" ? t.blocked : t.done, a.label),
        h_flex().flex_1().min_w(0).gap(4).items_center()
          .child(div().flex_none().max_w(160).truncate().text_color(t.foreground).child(a.space))
          .child(div().flex_none().text_color(t.dim).child("·"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(a.place)),
        div().w(90).flex_none().truncate().text_size(12).text_color(t.dim).child(a.program),
        div().w(64).flex_none().text_size(12).text_color(a.status === "blocked" ? t.blocked : t.muted).child(a.for ? `for ${a.for}` : ""),
      ]);
    }
  }

  gitSection(ctx) {
    const { t } = ctx;
    const c = CACHE.git;
    const d = c?.data;
    const right = d ? (d.totals.commits
      ? `${d.totals.commits} ${d.totals.commits === 1 ? "commit" : "commits"} in ${d.totals.repos} ${d.totals.repos === 1 ? "repo" : "repos"}`
      : "no commits") : "";
    this.header(ctx, "Your commits since yesterday", right, d ? `${d.scanned} repos scanned${d.failed ? `, ${d.failed} timed out` : ""}` : null);
    if (this.pending(ctx, "git", "Repos")) return;
    this.errorNote(ctx, "git");
    const withCommits = d.repos.filter((r) => r.commits.length);
    if (!withCommits.length) this.line(ctx, "Nothing committed since yesterday 00:00");
    for (const r of withCommits) {
      ctx.push(h_flex().h(26).flex_none().px(8).gap(8).items_center()
        .child(div().flex_none().text_color(t.foreground).child(r.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim)
          .child(r.worktrees > 1 ? `${r.branches.join(", ")} (${r.worktrees} worktrees)` : r.branch ?? "detached"))
        .when(r.ahead > 0, (el) => el.child(div().flex_none().text_size(12).text_color(t.ansi3).child(`${r.ahead} unpushed`)))
        .when(r.dirty > 0, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(`${r.dirty} uncommitted`)))
        .child(div().w(70).flex_none().text_size(12).text_color(t.muted).child(`${r.commits.length} ${r.commits.length === 1 ? "commit" : "commits"}`)));
      for (const cm of r.commits.slice(0, COMMITS_SHOWN)) {
        ctx.push(h_flex().h(20).flex_none().pl(20).pr(8).gap(8).items_center().text_size(12)
          .child(div().w(56).flex_none().text_color(t.dim).child(cm.hash))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(cm.subject)));
      }
      if (r.commits.length > COMMITS_SHOWN) {
        ctx.push(div().h(20).flex_none().pl(84).text_size(12).text_color(t.dim).child(`+${r.commits.length - COMMITS_SHOWN} more`));
      }
    }
    // Repos without commits but with local state: one compact line each kind.
    const rest = d.repos.filter((r) => !r.commits.length);
    const unpushed = rest.filter((r) => r.ahead > 0);
    const dirty = rest.filter((r) => r.dirty > 0).sort((a, b) => b.dirty - a.dirty);
    if (unpushed.length) this.compact(ctx, "Unpushed", unpushed.map((r) => `${r.name} ${r.ahead}`), t.ansi3);
    if (dirty.length) this.compact(ctx, "Uncommitted", dirty.map((r) => `${r.name} ${r.dirty}`), t.muted);
  }

  compact(ctx, label, all, color) {
    const { t } = ctx;
    const parts = all.length > COMPACT_SHOWN ? [...all.slice(0, COMPACT_SHOWN), `+${all.length - COMPACT_SHOWN} more`] : all;
    ctx.push(h_flex().id(`td-c-${label}`).min_h(24).flex_none().px(8).gap(8).items_start().py(4).text_size(12)
      .tooltip(all.join("\n"))
      .child(div().w(84).flex_none().text_color(color).child(label))
      .child(div().flex_1().min_w(0).text_color(t.dim).child(parts.join("  ·  "))));
  }

  githubSection(ctx) {
    const { t } = ctx;
    const d = CACHE.github?.data;
    const right = d?.auth ? `${d.mine.length} open · ${d.review ? d.review.length : "?"} to review${d.checks ? "" : " · checks unknown"}` : "";
    this.header(ctx, "GitHub", right);
    if (this.pending(ctx, "github", "Pull requests")) return;
    this.errorNote(ctx, "github");
    if (!d.auth) return this.line(ctx, "gh is not signed in; run gh auth login to see pull requests");
    const pr = (p, kind) => {
      const row = { key: `${kind}:${p.url}`, kind: "pr", p };
      this.actionRow(ctx, row.key, () => this.act(row), [
        div().w(48).flex_none().text_size(12).text_color(t.dim).child(`#${p.number}`),
        div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.title),
        p.failing ? this.status(t, t.ansi1, "checks failing", 104) : p.draft ? div().flex_none().text_size(12).text_color(t.dim).child("draft") : div(),
        div().w(150).flex_none().truncate().text_size(12).text_color(t.dim).child(p.repo.split("/").pop()),
        div().w(40).flex_none().truncate().text_size(12).text_color(t.dim).child(p.updated ? shortAgo(p.updated, ctx.now) : ""),
      ]);
    };
    ctx.push(div().h(20).flex_none().px(8).pt(2).text_size(11.5).text_color(t.dim).child("Your open pull requests"));
    if (!d.mine.length) this.line(ctx, "None open");
    for (const p of d.mine) pr(p, "p");
    ctx.push(div().h(20).flex_none().px(8).pt(2).text_size(11.5).text_color(t.dim).child("Review requested"));
    if (!d.review) this.line(ctx, "Could not load review requests", t.ansi1);
    else if (!d.review.length) this.line(ctx, "Nothing to review");
    else {
      for (const p of d.review.slice(0, REVIEWS_SHOWN)) pr(p, "r");
      if (d.review.length > REVIEWS_SHOWN) this.line(ctx, `+${d.review.length - REVIEWS_SHOWN} more on github.com`);
    }
  }

  servicesSection(ctx) {
    const { t } = ctx;
    const d = CACHE.services?.data;
    this.header(ctx, "Services", d?.available ? `${d.projects} compose ${d.projects === 1 ? "project" : "projects"} · ${d.running} running` : "");
    if (this.pending(ctx, "services", "Containers")) return;
    if (!d.available) return this.line(ctx, "Docker is not running");
    if (!d.problems.length) return this.line(ctx, "No compose project has a container down or unhealthy");
    for (const g of d.problems) {
      const row = { key: `s:${g.project}`, kind: "service", g };
      const worst = g.bad.some((b) => b.verdict === "down") ? "down" : g.bad[0].verdict;
      this.actionRow(ctx, row.key, () => this.act(row), [
        this.status(t, worst === "down" ? t.ansi1 : t.ansi3, worst, 92),
        div().flex_none().text_color(t.foreground).child(g.project),
        div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
          .child(g.bad.map((b) => `${b.service} ${b.verdict}`).join(" · ")),
        div().w(150).flex_none().truncate().text_size(12).text_color(t.dim).child(tilde(g.workdir)),
      ]);
    }
  }

  usageSection(ctx) {
    const { t, now } = ctx;
    this.header(ctx, "Usage", "");
    if (this.pending(ctx, "usage", "Limits")) return;
    const d = CACHE.usage.data;
    const color = (w) => ({ critical: t.ansi1, warning: t.ansi3, normal: t.foreground })[limitLevel(w?.pct)];
    const one = (name, l, source) => {
      const el = h_flex().h(26).flex_none().px(8).gap(12).items_center().text_size(12.5)
        .child(div().w(56).flex_none().text_color(t.muted).child(name));
      if (!l) return ctx.push(el.child(div().text_color(t.dim).child(`No reading yet from ${source}`)));
      const short = fmtLimit(l.short, { now });
      const long = fmtLimit(l.long, { now, resets: false });
      ctx.push(el
        .when(Boolean(short), (e) => e.child(div().flex_none().text_color(color(l.short)).child(short)))
        .when(Boolean(long), (e) => e.child(div().flex_none().text_color(color(l.long)).child(long)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11.5).text_color(t.dim)
          .child(`as reported by ${source}${l.at ? ` · ${ago(l.at, now)} ago` : ""}`)));
    };
    one("Claude", d.claude, "Claude Code");
    one("Codex", d.codex, "Codex");
  }
}

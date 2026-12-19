// Jakob's status bar: git/CI/services of the focused pane, agent context and limits, quick launch, clock.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  agents, spaces, panes, focused, theme, run, exec, home, window,
  nextCommand, setBadge, setWindowTitle, checking,
  layoutOptions, readTextFile, writeTextFile, appHome, notify,
} from "herdr";

import { SessionTracker, fmtTokens } from "./sessions.js";
import { ConflictTracker } from "./conflicts.js";
import { GitHubTracker } from "./github.js";
import { Handoffs, resumeTask } from "./handoff.js";
import { ServiceTracker } from "./services.js";
import { CodexTracker, normalizeClaudeLimits, windowLabel } from "./codex.js";
import { level as ctxLevel } from "./sessions.js";

const DENSITIES = ["compact", "comfortable", "minimal"];

const ICONS = "mods/workspace-chrome";

function shortPath(p) {
  if (!p) return "";
  const h = home();
  const rel = p.startsWith(h) ? "~" + p.slice(h.length) : p;
  const parts = rel.split("/").filter(Boolean);
  return parts.length > 3 ? "…/" + parts.slice(-2).join("/") : rel;
}

function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

function openUrl(url) {
  if (/^https:\/\//.test(url)) exec("open", [url]).catch(() => {});
}

// Parses `git status --porcelain=v2 --branch`.
function parseGit(out) {
  const g = { branch: null, ahead: 0, behind: 0, staged: 0, changed: 0, untracked: 0 };
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) g.branch = line.slice(14);
    else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+) -(\d+)/);
      if (m) { g.ahead = +m[1]; g.behind = +m[2]; }
    } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
      const xy = line.slice(2, 4);
      if (xy[0] !== ".") g.staged++;
      if (xy[1] !== ".") g.changed++;
    } else if (line.startsWith("u ")) g.changed++;
    else if (line.startsWith("? ")) g.untracked++;
  }
  return g;
}

export default class JakobBar extends View {
  init(_props, cx) {
    this.git = null;
    this.gitFor = null;
    this.lastBadge = undefined;
    this.lastTitle = undefined;
    this.jump = { blocked: 0, done: 0 };
    this.width = 1400;
    this.sessions = new SessionTracker();
    this.codex = new CodexTracker();
    this.services = new ServiceTracker();
    this.conflicts = new ConflictTracker();
    this.github = new GitHubTracker();
    this.handoffs = new Handoffs();
    this.agentSig = "";
    if (checking()) return;

    this.refreshSessions(cx, true);
    cx.timer.every(8000, (cx) => {
      if (window()?.visible === false) return;
      this.refreshSessions(cx, false);
    });
    this.refreshServices(cx);
    cx.timer.every(10000, (cx) => {
      if (window()?.visible === false) return;
      this.refreshServices(cx);
    });
    cx.timer.every(15000, (cx) => {
      if (window()?.visible === false) return;
      this.refreshConflicts(cx);
    });

    this.refreshGit(cx);
    // Git state and the clock: every 5 s, only while the window is visible.
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false) return;
      this.refreshGit(cx);
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        this.command(c, cx);
        cx.notify();
      }
    });
  }

  refreshSessions(cx, force) {
    cx.spawn(async (cx) => {
      const crossings = await this.sessions.refresh(force);
      await this.codex.refresh(agents(), force);
      if (this.handoffs.pending.size) {
        const byAddr = new Map(agents().map((a) => [a.address, a]));
        for (const h of await this.handoffs.poll(byAddr)) {
          notify({
            title: `Handoff ready · ${h.space}`,
            body: "Click to start a fresh Claude session from the note (⌘⌥⇧N).",
            level: "success",
            action: { name: "jakob-bar.resume" },
          });
        }
      }
      for (const { agent, info, threshold } of crossings) {
        notify({
          title: `${agent.space_name} · context ${threshold}%`,
          body: `${fmtTokens(info.context)} tokens in context (${info.window.inferred ? "≈" : ""}${info.pct}% of ${fmtTokens(info.window.size)}). Consider a handoff (⌘⌥⇧H) or /compact.`,
          level: threshold >= 90 ? "error" : "warning",
          action: { name: "agent.focus", args: { terminal: agent.address } },
        });
      }
      cx.notify();
    });
  }

  // Ask the focused Claude agent to write a handoff note (user-triggered only).
  handoff(cx) {
    const f = focused();
    const a = agents().find((x) => x.address === f?.terminal);
    const info = a ? this.sessions.get(a.address) : null;
    if (!a || !info?.session) {
      notify({ title: "Handoff", body: "Focus a Claude session that is registered (it registers on its next prompt).", level: "warning" });
      return;
    }
    cx.spawn(async (cx) => {
      const pid = await this.sessions.pidFor(a.address);
      const r = pid ? await this.handoffs.request(a, info.session, pid) : { ok: false, message: "no process" };
      notify(r.ok
        ? { title: "Handoff requested", body: `Claude writes ${shortPath(r.message)}; you'll get a toast when it's ready.`, level: "info" }
        : { title: "Handoff not sent", body: `${r.message} (only sent while the agent is idle)`, level: "warning" });
      cx.notify();
    });
  }

  resume() {
    const h = this.handoffs.ready;
    if (!h) { notify({ title: "Handoff", body: "No finished handoff note yet.", level: "info" }); return; }
    run("tab.new", { argv: ["claude"], name: "claude · handoff", task: resumeTask(h.path), ...(h.cwd ? { folder: h.cwd } : {}) });
  }

  refreshServices(cx) {
    cx.spawn(async (cx) => {
      const events = await this.services.refresh();
      for (const e of events) {
        const who = `${e.c.project} · ${e.c.service ?? e.c.name}`;
        const what = e.kind === "recovered" ? "recovered"
          : e.now === "down" ? `stopped (exit ${e.c.exitCode ?? "?"})`
          : e.now === "unhealthy" ? "is unhealthy" : "is restarting";
        notify({
          title: `${who} ${what}`,
          body: e.kind === "recovered" ? e.c.status : `${e.c.status}. Click to open the container overview.`,
          level: e.kind === "recovered" ? "success" : "error",
          action: { name: "mod.open", args: { name: "jakob-docker" } },
        });
      }
      cx.notify();
    });
  }

  refreshConflicts(cx) {
    cx.spawn(async (cx) => {
      const bySession = new Map();
      for (const a of agents()) {
        const s = this.sessions.get(a.address)?.session;
        if (s) bySession.set(s, a);
      }
      if (bySession.size < 2) { this.conflicts.list = []; cx.notify(); return; }
      const fresh = await this.conflicts.refresh(bySession);
      for (const c of fresh) {
        const who = c.agents.map((x) => x.agent ? `${x.agent.space_name} · ${x.agent.tab_name}` : "unknown session").join(" and ");
        const latest = c.agents.at(-1)?.agent;
        notify({
          title: `Overlapping edits: ${c.file.split("/").pop()}`,
          body: `${who} both changed ${shortPath(c.file)} (uncommitted). Consider separate worktrees.`,
          level: "warning",
          action: latest ? { name: "agent.focus", args: { terminal: latest.address } } : undefined,
        });
      }
      cx.notify();
    });
  }

  where() {
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space);
    return { cwd: f?.cwd ?? space?.folder ?? null, machine: space?.machine ?? null, space };
  }

  refreshGit(cx) {
    const { cwd, machine } = this.where();
    if (!cwd) { this.git = null; return; }
    const key = `${machine ?? ""}:${cwd}`;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", ["status", "--porcelain=v2", "--branch"], { cwd, on: machine, timeout: 4000 });
        this.git = r.code === 0 ? parseGit(r.stdout) : null;
      } catch { this.git = null; }
      this.gitFor = key;
      cx.notify();
      // GitHub: local repos only, cached 90 s per branch; toasts on CI state changes.
      const branch = this.git?.branch;
      if (!machine && branch && branch !== "(detached)") {
        const change = await this.github.refresh(cwd, branch);
        if (change && ["failed", "passed"].includes(change.next) && change.prev === "pending") {
          const d = change.data;
          this.ciUrl = d.checks?.firstFailUrl ?? d.url;
          notify({
            title: change.next === "failed" ? `CI failed · ${branch}` : `CI passed · ${branch}`,
            body: d.kind === "pr" ? `#${d.number} ${d.title}` : d.workflow ?? "",
            level: change.next === "failed" ? "error" : "success",
            action: { name: "jakob-bar.ci" },
          });
        }
        cx.notify();
      }
    });
  }

  // Oldest first: whoever waited longest gets attention first.
  waiting(status) {
    return agents().filter((a) => a.status === status).sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  }

  jumpTo(status) {
    const list = this.waiting(status);
    if (!list.length) return false;
    const i = this.jump[status] % list.length;
    this.jump[status] = i + 1;
    run("agent.focus", { terminal: list[i].address });
    return true;
  }

  launch(argv) {
    const { space, cwd } = this.where();
    run("tab.new", { argv, space: space?.id, folder: cwd ?? undefined });
  }

  command(c, cx) {
    switch (c) {
      case "attention": if (!this.jumpTo("blocked")) this.jumpTo("done"); break;
      case "claude": this.launch(["claude"]); break;
      case "codex": this.launch(["codex", "--no-daemon"]); break;
      case "ci": {
        // Toast target / ⌘⇧I: failing check if any, else the PR or run of the focused branch.
        const { cwd } = this.where();
        const gh = this.git?.branch ? this.github.get(cwd, this.git.branch) : null;
        const url = this.ciUrl ?? (gh?.ci === "failed" ? gh.checks?.firstFailUrl : null) ?? gh?.url;
        this.ciUrl = null;
        if (url) openUrl(url);
        break;
      }
      case "lazygit": run("pane.split", { direction: "right", argv: ["lazygit"] }); break;
      case "handoff": this.handoff(cx); break;
      case "resume": this.resume(); break;
      case "zen": this.setOption("zen", (o) => !o, cx); break;
      case "density": this.setOption("density", (o) => DENSITIES[(DENSITIES.indexOf(o) + 1) % DENSITIES.length], cx); break;
      case "compact": case "comfortable": case "minimal": this.setOption("density", () => c, cx); break;
    }
  }

  // No app command sets layout options, so write settings.json (Herdr applies it live).
  // Compare-and-swap via writeTextFile's `expected` so a concurrent edit is never clobbered.
  setOption(key, next, cx) {
    const path = `${appHome()}/settings.json`;
    const current = layoutOptions()[key];
    cx.spawn(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const text = await readTextFile(path);
        let doc;
        try { doc = text ? JSON.parse(text) : {}; } catch { notify({ title: "settings.json is invalid", level: "error" }); return; }
        doc.layouts ??= {};
        doc.layouts.jakob ??= {};
        doc.layouts.jakob[key] = next(doc.layouts.jakob[key] ?? current);
        try { await writeTextFile(path, JSON.stringify(doc, null, 2) + "\n", text); return; } catch { /* changed underneath: retry */ }
      }
      notify({ title: `Could not change ${key}`, level: "warning" });
    });
  }

  // Dock badge + window title follow how many agents need me.
  publish(space, blocked, done) {
    const n = blocked + done;
    const badge = n ? String(n) : null;
    if (badge !== this.lastBadge) { this.lastBadge = badge; setBadge(badge); }
    const bits = [space?.name ?? "Herdr"];
    if (blocked) bits.push(`${blocked} waiting`);
    else if (done) bits.push(`${done} done`);
    const title = bits.join(" · ");
    if (title !== this.lastTitle) { this.lastTitle = title; setWindowTitle(title); }
  }

  render(cx) {
    const t = theme();
    const { cwd, machine, space } = this.where();
    const list = agents();
    const working = list.filter((a) => a.status === "working");
    const blocked = this.waiting("blocked");
    const done = this.waiting("done");
    if (!checking()) this.publish(space, blocked.length, done.length);
    const sig = list.map((a) => `${a.address}:${a.status}`).join(",");
    if (!checking() && sig !== this.agentSig) { this.agentSig = sig; this.refreshSessions(cx, false); }

    // Refresh git right away when focus moves to another folder.
    const key = `${machine ?? ""}:${cwd}`;
    if (!checking() && cwd && key !== this.gitFor && key !== this.pending) {
      this.pending = key;
      this.refreshGit(cx);
    }

    const opts = layoutOptions();
    const slim = opts.zen === true || opts.density === "minimal";
    const w = this.width;
    // Priority hiding: least important first.
    const show = {
      clock: !slim && w >= 980,
      codex: !slim && w >= 900,
      claude: !slim && w >= 760,
      cwd: !slim && w >= 820,
      gitCounts: w >= 620,
      extras: !slim && w >= 700,
    };
    const sep = () => div().w(1).h(12).bg(t.border);
    const icon = (name, color) => svg(`${ICONS}/${name}.svg`).size(12).text_color(color ?? t.dim);
    const button = (id, label, tip, onClick, color) =>
      h_flex().id(id).h(20).px(7).gap(5).items_center().rounded(5).cursor_pointer()
        .text_color(color ?? t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip).on_click(onClick).child(label);

    // Left: folder + git
    const g = this.git;
    const gitBits = [];
    if (g?.branch) {
      gitBits.push(h_flex().gap(4).items_center().child(icon("git-branch", t.accent)).child(div().text_color(t.foreground).child(g.branch)));
      if (show.gitCounts && g.ahead) gitBits.push(div().text_color(t.muted).child(`↑${g.ahead}`));
      if (show.gitCounts && g.behind) gitBits.push(div().text_color(t.muted).child(`↓${g.behind}`));
      if (show.gitCounts && g.staged) gitBits.push(div().text_color(t.ansi2).child(`●${g.staged}`));
      if (show.gitCounts && g.changed) gitBits.push(div().text_color(t.ansi3).child(`✎${g.changed}`));
      if (show.gitCounts && g.untracked) gitBits.push(div().text_color(t.ansi4).child(`?${g.untracked}`));
      if (!g.staged && !g.changed && !g.untracked) gitBits.push(icon("check", t.done));
    }
    const gh = !machine && g?.branch ? this.github.get(cwd, g.branch) : null;
    let ghChip = null;
    if (gh && (gh.kind === "pr" || gh.kind === "run") && show.gitCounts) {
      const ciColor = { passed: t.done, failed: t.ansi1, pending: t.blocked, none: t.dim }[gh.ci] ?? t.dim;
      const ciWord = { passed: "passed", failed: "failed", pending: "running", none: "no checks" }[gh.ci];
      const label = gh.kind === "pr"
        ? `#${gh.number}${gh.draft ? " draft" : ""}${gh.state === "MERGED" ? " merged" : gh.state === "CLOSED" ? " closed" : ""}`
        : "CI";
      const tip = gh.kind === "pr"
        ? `PR #${gh.number}: ${gh.title}\nChecks: ${gh.checks.total - gh.checks.failed - gh.checks.pending} ok, ${gh.checks.failed} failed, ${gh.checks.pending} running` +
          (gh.review ? `\nReview: ${gh.review.toLowerCase().replace(/_/g, " ")}` : "") + "\nClick: open on GitHub"
        : `Latest ${gh.workflow} run on this branch: ${ciWord}\nClick: open on GitHub`;
      const url = gh.ci === "failed" && gh.checks?.firstFailUrl ? gh.checks.firstFailUrl : gh.url;
      ghChip = h_flex().id("gh").gap(5).items_center().px(6).h(20).rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(tip).on_click(() => openUrl(url))
        .child(div().size(6).rounded(3).bg(ciColor))
        .child(div().text_color(t.muted).child(label))
        .when(gh.ci !== "passed", (el) => el.child(div().text_color(ciColor).child(ciWord)));
    }
    let svcChip = null;
    const svc = !machine ? this.services.projectFor(cwd) : null;
    if (svc && svc.list.length && show.gitCounts) {
      const count = (k) => svc.verdicts.filter((x) => x.v === k).length;
      const up = count("up"), bad = count("down") + count("unhealthy") + count("restarting"), starting = count("starting");
      const total = svc.verdicts.filter((x) => x.v !== "done").length;
      const color = bad ? t.ansi1 : starting ? t.blocked : up === total ? t.done : t.dim;
      svcChip = h_flex().id("svc").gap(5).items_center().px(6).h(20).rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(`Compose project ${svc.project}\n` + svc.verdicts.map((x) => `${x.c.service ?? x.c.name}: ${x.v} · ${x.c.status}`).join("\n") + "\nClick: container overview (⌘⌥C)")
        .on_click(() => run("mod.open", { name: "jakob-docker" }))
        .child(icon("layers", color))
        .child(div().text_color(bad ? t.ansi1 : t.muted).child(bad ? `${bad} down` : total ? `${up}/${total}` : "stopped"));
    }
    const left = h_flex().gap(8).items_center().min_w(0).flex_shrink(1)
      .when(show.cwd || Boolean(machine), (el) => el.child(h_flex().gap(5).items_center().min_w(0)
        .child(icon(machine ? "server" : "folder"))
        .child(div().truncate().child((machine ? machine + ":" : "") + (show.cwd ? shortPath(cwd) : "")))))
      .when(gitBits.length > 0, (el) => el.child(
        h_flex().id("git").gap(7).items_center().px(6).h(20).rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Open lazygit beside this pane (⌘⇧G)")
          .on_click(() => this.command("lazygit")).children(gitBits)))
      .when(Boolean(ghChip), (el) => el.child(ghChip))
      .when(Boolean(svcChip), (el) => el.child(svcChip));

    // Context: focused Claude agent + any session running hot.
    const f = focused();
    const focusedAgent = list.find((a) => a.address === f?.terminal) ?? list.find((a) => a.focused);
    let ctx = focusedAgent ? this.sessions.get(focusedAgent.address) : null;
    const isCodex = focusedAgent ? this.codex.isCodex(focusedAgent) : false;
    if (isCodex) {
      const c = this.codex.get(focusedAgent.address);
      ctx = c?.context != null && c.window
        ? { model: "Codex", context: c.context, window: { size: c.window, inferred: false }, pct: c.pct, level: ctxLevel(c.pct), output: 0, session: c.path?.split("/").pop().slice(-42, -6) }
        : c?.unmapped ? { unmapped: true } : null;
    }
    // Account limits of the focused agent's provider, as that tool reports them.
    const limits = !focusedAgent ? null
      : isCodex ? this.codex.get(focusedAgent.address)?.limits ?? null
      : this.sessions.isClaude(focusedAgent) ? normalizeClaudeLimits(this.sessions.rateLimits) : null;
    const levelColor = { normal: t.dim, elevated: t.muted, warning: t.blocked, critical: t.ansi1 };
    const hot = list.filter((a) => ["warning", "critical"].includes(this.sessions.get(a.address)?.level));
    let ctxChip = null;
    if (ctx?.context) {
      const c = levelColor[ctx.level];
      const est = ctx.window.inferred ? "≈" : "";
      ctxChip = h_flex().id("ctx").h(20).px(8).gap(6).items_center().rounded(10)
        .tooltip(`${ctx.model ?? "model ?"} · ${ctx.context.toLocaleString()} tokens in context (measured)\n` +
          `${est}${ctx.pct}% of ${fmtTokens(ctx.window.size)}${ctx.window.inferred ? " (window inferred, not reported)" : ""}\n` +
          `last turn output ${ctx.output.toLocaleString()} · session ${ctx.session?.slice(0, 8) ?? "?"}`)
        .child(div().text_color(t.dim).child("ctx"))
        .when(show.extras, (el) => el.child(div().w(36).h(4).rounded(2).bg(t.raised)
          .child(div().h(4).rounded(2).w(Math.max(2, Math.round(36 * ctx.pct / 100))).bg(c))))
        .child(div().text_color(ctx.level === "normal" ? t.muted : c).child(`${fmtTokens(ctx.context)}${slim ? "" : ` ${est}${ctx.pct}%`}`));
      if (["elevated", "warning", "critical"].includes(ctx.level) && !slim && !isCodex && focusedAgent.status !== "working") {
        const pending = this.handoffs.pending.has(focusedAgent.address);
        ctxChip = h_flex().gap(4).items_center().child(ctxChip)
          .child(div().id("handoff").h(20).px(7).rounded(10).cursor_pointer().text_color(pending ? t.dim : t.accent)
            .hover((s) => s.bg(t.hover)).tooltip(pending ? "Handoff note is being written" : "Ask Claude to write a handoff note, then continue in a fresh session (⌘⌥⇧H)")
            .on_click((_e, cx) => { if (!pending) this.handoff(cx); }).child(pending ? "handoff…" : "handoff"));
      }
    } else if (ctx?.unmapped && !slim) {
      ctxChip = div().id("ctx").text_color(t.dim).tooltip("Session not mapped yet: it registers on its next prompt").child("ctx —");
    }
    let limitChip = null;
    const lims = [limits?.short, limits?.long].filter(Boolean);
    if (lims.length && show.extras && !slim) {
      const worst = Math.max(...lims.map((l) => l.pct));
      const lc = levelColor[ctxLevel(worst)];
      const until = (ms) => {
        if (!ms) return "?";
        const m = Math.max(0, Math.round((ms - Date.now()) / 60_000));
        return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
      };
      limitChip = h_flex().id("limits").h(20).px(8).gap(6).items_center().rounded(10)
        .tooltip(`${limits.source === "codex" ? "Codex" : "Claude"} usage limits (account-wide, as reported by ${limits.source === "codex" ? "Codex" : "Claude Code"})\n` +
          lims.map((l) => `${windowLabel(l.minutes)}: ${l.pct}% used · resets in ${until(l.resets)}`).join("\n") +
          (limits.plan ? `\nplan: ${limits.plan}` : "") + (limits.reached ? `\nlimit reached: ${limits.reached}` : ""))
        .children(lims.map((l) => h_flex().gap(3).items_center()
          .child(div().text_color(t.dim).child(windowLabel(l.minutes)))
          .child(div().text_color(ctxLevel(l.pct) === "normal" ? t.muted : levelColor[ctxLevel(l.pct)]).child(`${l.pct}%`))))
        .when(worst >= 90, (el) => el.text_color(lc));
    }
    const overlapList = this.conflicts.list;
    const overlapChip = overlapList.length
      ? h_flex().id("overlap").h(20).px(8).gap(5).items_center().rounded(10).bg(t.raised).cursor_pointer()
          .hover((s) => s.bg(t.hover)).text_color(t.ansi3)
          .tooltip(overlapList.slice(0, 8).map((c) => `${shortPath(c.file)}${c.uncertain ? " (repo unknown)" : ""}\n  ` +
            c.agents.map((x) => `${x.agent ? `${x.agent.space_name} · ${x.agent.tab_name}` : "unknown"} ${ago(x.ts)} ago`).join(", ")).join("\n") +
            "\nClick: jump to the agent that edited last")
          .on_click(() => { const a = overlapList[0].agents.at(-1)?.agent; if (a) run("agent.focus", { terminal: a.address }); })
          .child(slim ? `${overlapList.length}⇄` : `${overlapList.length} overlap${overlapList.length === 1 ? "" : "s"}`)
      : null;
    const hotChip = hot.length && !(hot.length === 1 && hot[0].address === focusedAgent?.address)
      ? h_flex().id("hot").h(20).px(8).gap(5).items_center().rounded(10).bg(t.raised).cursor_pointer()
          .hover((s) => s.bg(t.hover)).text_color(t.blocked)
          .tooltip(hot.map((a) => `${a.space_name} · ${a.tab_name}: ${this.sessions.get(a.address).pct}%`).join("\n"))
          .on_click(() => run("agent.focus", { terminal: hot[0].address }))
          .child(`${hot.length} ctx ≥80%`)
      : null;

    // Middle: context, limits, warnings. Agent counts live in the sidebar (dock badge and ⌘⇧A stay).
    const middle = h_flex().gap(4).items_center()
      .when(Boolean(ctxChip), (el) => el.child(ctxChip))
      .when(Boolean(limitChip), (el) => el.child(limitChip))
      .when(Boolean(hotChip), (el) => el.child(hotChip))
      .when(Boolean(overlapChip), (el) => el.child(overlapChip));

    // Right: quick launch + clock
    const now = new Date();
    const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const right = h_flex().gap(2).items_center().flex_none()
      .when(show.claude, (el) => el.child(button("l-claude", "+ Claude", "New Claude Code tab in this folder (⌘⇧C)", () => this.command("claude"))))
      .when(show.codex, (el) => el.child(button("l-codex", "+ Codex", "New Codex tab in this folder (⌘⇧X)", () => this.command("codex"))))
      .when(opts.zen === true, (el) => el.child(button("zen", "zen", "Leave zen mode (⌘⇧Z)", (_e, cx) => this.command("zen", cx), t.dim)))
      .when(show.clock, (el) => el.child(div().w(6)).child(sep()).child(div().w(6))
        .child(div().text_color(t.dim).child(clock)));

    return h_flex().id("root").size_full().px(slim ? 8 : 12).gap(12).items_center().bg(t.chrome)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      .text_size(slim ? 11 : 11.5).text_color(t.muted).whitespace_nowrap()
      .child(left)
      .child(div().flex_1())
      .child(middle)
      .child(div().flex_1())
      .child(right);
  }
}

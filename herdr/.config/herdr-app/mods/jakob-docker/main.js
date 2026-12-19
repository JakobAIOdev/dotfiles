// Docker overlay: containers grouped by compose project, the focused repo's stack
// first. Opened as a dialog with `mod.open {name: "jakob-docker"}`.
// Type to filter, up/down to select, left/right fold a project. Enter: logs of the
// selected container (on a project row: fold). cmd-L logs, cmd-T shell, cmd-O open
// http://localhost:PORT, cmd-I copy ID, cmd-U start (project: compose up -d),
// cmd-R restart, cmd-K stop, cmd-D disk usage. Stop, restart and up ask first.
// Never removes anything and never shows env vars or `docker inspect` output.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, run, spaces, theme, props, closeOverlay, window, home, focused, checking } from "herdr";
import * as fs from "fs/promises";
import {
  parseDockerPs, parseStats, parseSystemDf, groupProjects, buildRows, totals, statusOf, isRunning,
  portsText, firstHttpPort, formatBytes, formatCpu, composeArgs, daemonError,
} from "./parse.js";

const REFRESH_MS = 5000;
const COL = { status: 104, ports: 72, since: 44, cpu: 52, mem: 72 };
const ARM_MS = 700;
const SHELL = "command -v bash >/dev/null && exec bash || exec sh";

function tilde(p) {
  const h = home();
  return p && h && p.startsWith(h) ? "~" + p.slice(h.length) : p ?? "";
}

export default class Docker extends View {
  init(_props, cx) {
    this.containers = [];
    this.groups = [];
    this.stats = new Map();
    this.expanded = new Set();
    this.known = new Set(); // groups whose fold state was already decided
    this.pending = new Map(); // container id -> "stopping…" while an action runs
    this.query = "";
    this.selKey = null;
    this.confirm = null; // { kind: "stop" | "restart" | "up", c?, g? }
    this.msg = null; // { text, level: "info" | "error" }
    this.down = null; // reason text while docker can't be reached
    this.loaded = false;
    this.busy = false;
    this.statsBusy = false;
    this.df = null; // null | "loading" | rows | { error }
    this.openedAt = Date.now();

    const f = focused();
    const space = spaces().find((s) => s.id === f?.space);
    this.space = f?.space ?? null;
    // Docker runs on this computer: a remote space's folder can't match a local stack.
    this.cwd = space?.machine ? null : f?.cwd ?? space?.folder ?? null;

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter by name, service, image, port, project…" });
    this.inputFocused = true;
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.confirm = null;
      const rows = this.rows();
      this.selKey = (rows.find((r) => r.kind === "container") ?? rows[0])?.key ?? null;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.enter(cx));
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.focus();

    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    this.refresh(cx, true);
    // The copy only lives while the dialog is open; also skip while the window is hidden.
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx, true);
    });
  }

  // ---- data -------------------------------------------------------------

  refresh(cx, withStats = false) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      await this.load();
      this.loaded = true;
      this.busy = false;
      cx.notify();
      if (withStats) this.loadStats(cx);
    });
  }

  async load() {
    let r;
    try {
      r = await exec("docker", ["ps", "-a", "--format", "{{json .}}"], { timeout: 8000 });
    } catch (e) {
      const m = String(e?.message ?? e);
      this.down = /timed? ?out/i.test(m) ? "Docker daemon not reachable" : /not found|no such file|spawn/i.test(m) ? "docker CLI not found" : "Docker daemon not reachable";
      this.downDetail = m.slice(0, 200);
      return;
    }
    if (r.code !== 0) {
      this.down = daemonError(r.stderr);
      this.downDetail = r.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "";
      return;
    }
    this.down = null;
    this.containers = parseDockerPs(r.stdout);
    this.groups = groupProjects(this.containers, this.cwd);
    for (const g of this.groups) {
      if (this.known.has(g.key)) continue;
      this.known.add(g.key);
      if (g.current || g.running > 0) this.expanded.add(g.key);
    }
    const rows = this.rows();
    if (!this.selKey || !rows.some((x) => x.key === this.selKey)) {
      // Start on the first container of the stack that comes first.
      this.selKey = (rows[1]?.kind === "container" ? rows[1] : rows[0])?.key ?? null;
      this.scroll.scroll_to_item(0);
    }
    if (this.confirm?.c && !this.containers.some((c) => c.id === this.confirm.c.id)) this.confirm = null;
  }

  // Stats sample for ~2 s; it never blocks a render and skips a tick while one runs.
  loadStats(cx) {
    if (this.statsBusy || this.down || !this.containers.some(isRunning)) {
      if (!this.containers.some(isRunning)) this.stats = new Map();
      return;
    }
    this.statsBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("docker", ["stats", "--no-stream", "--format", "{{json .}}"], { timeout: 15000 });
        if (r.code === 0) this.stats = parseStats(r.stdout);
      } catch {
        // keep the last sample
      }
      this.statsBusy = false;
      cx.notify();
    });
  }

  loadDf(cx) {
    if (this.down || this.df === "loading") return;
    this.df = "loading";
    cx.spawn(async (cx) => {
      try {
        const r = await exec("docker", ["system", "df", "--format", "{{json .}}"], { timeout: 20000 });
        this.df = r.code === 0 ? parseSystemDf(r.stdout) : { error: daemonError(r.stderr) };
      } catch (e) {
        this.df = { error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  rows() {
    return buildRows(this.groups, this.expanded, this.query);
  }

  selected(rows = this.rows()) {
    return rows.find((r) => r.key === this.selKey) ?? rows[0] ?? null;
  }

  // ---- actions ----------------------------------------------------------

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  say(text, level = "info") {
    this.msg = { text, level };
  }

  platform() {
    return window()?.platform ?? "macos";
  }

  enter(cx) {
    // An Enter typed into the terminal right as the dialog opens must not launch anything.
    if (Date.now() - this.openedAt < ARM_MS) return;
    if (this.confirm) return this.doConfirm(cx);
    const row = this.selected();
    if (!row) return;
    if (row.kind === "group") this.toggle(row.group, !row.open);
    else this.logs(row.c, cx);
    cx.notify();
  }

  toggle(g, open) {
    if (this.query.trim()) return; // a filter shows every match unfolded
    if (open) this.expanded.add(g.key);
    else this.expanded.delete(g.key);
  }

  // Opens a tab (tab.new keeps the shell open after the program ends), in the stack's
  // folder when it still exists, then closes the dialog.
  openTab(cx, { argv, name, folder }) {
    cx.spawn(async () => {
      let dir = null;
      if (folder) {
        try { if (await fs.exists(folder)) dir = folder; } catch { /* gone */ }
      }
      run("tab.new", { argv, name, ...(dir ? { folder: dir } : {}), ...(this.space ? { space: this.space } : {}) });
      this.close();
    });
  }

  logs(c, cx) {
    if (!c) return;
    this.openTab(cx, { argv: ["docker", "logs", "-f", "--tail", "200", c.name], name: `logs · ${c.service ?? c.name}`, folder: c.workdir });
  }

  shell(c, cx) {
    if (!c) return;
    if (c.state !== "running") return this.say(`${c.name} is not running`, "error");
    this.openTab(cx, { argv: ["docker", "exec", "-it", c.name, "sh", "-c", SHELL], name: `sh · ${c.service ?? c.name}`, folder: c.workdir });
  }

  logsAll(g, cx) {
    if (!g?.name) return;
    this.openTab(cx, { argv: ["docker", "compose", "-p", g.name, "logs", "-f", "--tail", "100"], name: `logs · ${g.name}`, folder: g.workdir });
  }

  open(c) {
    const port = c && firstHttpPort(c.ports);
    if (!port) return this.say("No published TCP port", "error");
    exec(this.platform() === "macos" ? "open" : "xdg-open", [`http://localhost:${port}`]).catch(() => {});
    this.close();
  }

  copyId(c, cx) {
    if (!c) return;
    const script = this.platform() === "macos"
      ? 'printf %s "$1" | pbcopy'
      : 'if command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy; else printf %s "$1" | xclip -selection clipboard; fi';
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", script, "sh", c.id], { timeout: 3000 });
        this.say(r.code === 0 ? `Copied container ID ${c.id}` : `Copy failed: ${r.stderr.trim()}`, r.code === 0 ? "info" : "error");
      } catch (e) {
        this.say(`Copy failed: ${e?.message ?? e}`, "error");
      }
      cx.notify();
    });
  }

  ask(kind, row) {
    if (!row) return;
    this.msg = null;
    if (kind === "up") {
      if (row.kind !== "group" || !row.group.name) return;
      if (!row.group.workdir) return this.say("No compose working directory known", "error");
      this.confirm = { kind, g: row.group };
      return;
    }
    if (row.kind !== "container") return;
    const c = row.c;
    if (this.pending.has(c.id)) return;
    if (!isRunning(c)) return this.say(`${c.name} is not running`, "error");
    this.confirm = { kind, c };
  }

  doConfirm(cx) {
    const k = this.confirm;
    this.confirm = null;
    if (!k) return;
    if (k.kind === "up") {
      const g = k.g;
      this.openTab(cx, { argv: ["docker", ...composeArgs(g), "up", "-d"], name: `up · ${g.name}`, folder: g.workdir });
      return;
    }
    this.containerAction(k.kind, k.c, cx);
  }

  start(c, cx) {
    if (!c || this.pending.has(c.id)) return;
    if (isRunning(c)) return this.say(`${c.name} is already running`, "error");
    this.containerAction("start", c, cx);
  }

  containerAction(kind, c, cx) {
    const word = { start: "starting…", stop: "stopping…", restart: "restarting…" }[kind];
    const done = { start: "Started", stop: "Stopped", restart: "Restarted" }[kind];
    this.pending.set(c.id, word);
    this.msg = null;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("docker", [kind, c.id], { timeout: 120000 });
        this.say(r.code === 0 ? `${done} ${c.name}` : `docker ${kind} failed: ${r.stderr.trim().split("\n").pop()}`, r.code === 0 ? "info" : "error");
      } catch (e) {
        this.say(`docker ${kind} failed: ${e?.message ?? e}`, "error");
      }
      this.pending.delete(c.id);
      cx.notify();
      this.refresh(cx, true);
    });
  }

  key(e, cx) {
    const rows = this.rows();
    const m = e.modifiers ?? {};
    const cmd = m.platform || (this.platform() !== "macos" && m.control);
    const row = this.selected(rows);
    const c = row?.kind === "container" ? row.c : null;
    const i = Math.max(0, rows.indexOf(row));
    const k = e.key;
    if (k === "escape") {
      if (this.confirm) this.confirm = null;
      else return this.close();
    } else if (k === "down" || k === "up") {
      if (!rows.length) return;
      const n = k === "down" ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
      this.selKey = rows[n].key;
      this.confirm = null;
      this.scroll.scroll_to_item(n);
    } else if ((k === "left" || k === "right") && !this.query && row) {
      this.confirm = null;
      if (k === "left") {
        this.toggle(row.group, false);
        this.selKey = row.group.key;
        this.scroll.scroll_to_item(Math.max(0, this.rows().findIndex((r) => r.key === row.group.key)));
      } else if (row.kind === "group") this.toggle(row.group, true);
    } else if (k === "enter" && !this.inputFocused) this.enter(cx);
    else if (cmd && k === "l" && row) row.kind === "group" ? this.logsAll(row.group, cx) : this.logs(c, cx);
    else if (cmd && k === "t" && c) this.shell(c, cx);
    else if (cmd && k === "o" && c) this.open(c);
    else if (cmd && k === "i" && c) this.copyId(c, cx);
    else if (cmd && k === "u" && row) row.kind === "group" ? this.ask("up", row) : this.start(c, cx);
    else if (cmd && k === "r" && c) this.ask("restart", row);
    else if (cmd && k === "backspace" && c && (!this.inputFocused || !this.input.value())) this.ask("stop", row);
    else if (cmd && k === "d") this.loadDf(cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- view -------------------------------------------------------------

  tone(t, tone) {
    return { ok: t.ansi2, warn: t.ansi3, bad: t.ansi1, info: t.ansi4, off: t.dim }[tone] ?? t.dim;
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const sel = this.selected(rows);
    const sum = totals(this.containers, this.stats);

    const summary = !this.loaded || this.down ? ""
      : [`${sum.running} running / ${sum.total}`, sum.cpu != null ? `CPU ${formatCpu(sum.cpu)}` : null, sum.mem != null ? `RAM ${formatBytes(sum.mem)}` : null]
        .filter(Boolean).join("  ·  ");

    const head = h_flex().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Docker"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(summary))
      .when(!this.down && this.loaded, (el) => el.child(div().id("dk-df").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { this.loadDf(cx); this.input.focus(); cx.notify(); })
        .child("Disk usage ⌘D")))
      .child(div().id("dk-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const search = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(this.inputFocused ? t.accent : t.input).bg(t.background)
      .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    const columns = h_flex().h(20).flex_none().px(10).gap(8).items_center().text_size(11).text_color(t.muted)
      .child(div().w(COL.status).child("Status"))
      .child(div().flex_1().child("Container"))
      .child(div().w(COL.ports).child("Ports"))
      .child(div().w(COL.since).child("Since"))
      .child(div().w(COL.cpu).child("CPU"))
      .child(div().w(COL.mem).child("Memory"));

    let body;
    if (this.down) {
      body = v_flex().flex_1().items_center().justify_center().gap(6)
        .child(div().text_size(13).text_color(t.ansi1).child(this.down))
        .child(div().text_size(11.5).text_color(t.dim).child("Start Docker Desktop or your engine; this view retries every 5 s."));
    } else if (!this.loaded) {
      body = this.notice(t, checking() ? "Containers load in the app" : "Reading containers…", t.dim);
    } else if (!rows.length) {
      body = this.notice(t, this.containers.length ? "No container matches the filter" : "No containers", t.dim);
    } else {
      body = v_flex().id("dk-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows.map((r) => (r.kind === "group" ? this.groupRow(t, r, r === sel) : this.containerRow(t, r.c, r === sel))));
    }

    return v_flex().id("docker").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .when(this.df != null && !this.down, (el) => el.child(this.dfLine(t)))
      .child(search)
      .child(v_flex().flex_1().min_h(0).gap(2).when(!this.down, (el) => el.child(columns)).child(body))
      .child(this.footer(t, sel));
  }

  notice(t, text, color) {
    return v_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(color).child(text);
  }

  dfLine(t) {
    const d = this.df;
    const text = d === "loading" ? "Reading disk usage…"
      : d.error ? d.error
      : d.map((x) => `${x.type} ${x.size} (${x.reclaimable} reclaimable)`).join("  ·  ");
    return div().flex_none().truncate().text_size(11.5).text_color(d?.error ? t.ansi1 : t.dim).child(text);
  }

  select(key, cx) {
    this.selKey = key;
    this.confirm = null;
    this.input.focus();
    cx.notify();
  }

  groupRow(t, r, on) {
    const g = r.group;
    let cpu = null, mem = null;
    for (const c of g.containers) {
      const s = this.stats.get(c.id);
      if (!s || !isRunning(c)) continue;
      cpu = (cpu ?? 0) + (s.cpu ?? 0);
      mem = (mem ?? 0) + (s.mem ?? 0);
    }
    return h_flex().id(`dk-${r.key}`).h(30).flex_none().mt(4).px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.toggle(g, !r.open); this.select(r.key, cx); })
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(svg(`mods/workspace-chrome/chevron-${r.open ? "down" : "right"}.svg`).flex_none().size(12).text_color(t.dim))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(g.name ?? "Standalone containers"))
        .when(g.current, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.accent).child("this repo")))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(tilde(g.workdir))))
      .child(div().flex_none().text_size(11.5).text_color(g.running ? t.muted : t.dim).child(`${g.running}/${g.containers.length} running`))
      .child(div().w(COL.cpu).text_size(12).text_color(t.muted).child(cpu != null ? formatCpu(cpu) : ""))
      .child(div().w(COL.mem).text_size(12).text_color(t.muted).child(mem != null ? formatBytes(mem) : ""));
  }

  containerRow(t, c, on) {
    const st = statusOf(c, this.pending.get(c.id));
    const color = this.tone(t, st.tone);
    const s = isRunning(c) ? this.stats.get(c.id) : null;
    const ports = portsText(c.ports);
    return h_flex().id(`dk-c-${c.id}`).h(30).flex_none().pl(30).pr(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.select(`c:${c.id}`, cx))
      .child(h_flex().w(COL.status - 20).flex_none().gap(6).items_center()
        .child(div().flex_none().w(7).h(7).rounded(4).bg(color))
        .child(div().min_w(0).truncate().text_size(12).text_color(st.tone === "off" ? t.muted : color).child(st.word)))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(div().flex_shrink(0).max_w(220).truncate().text_color(isRunning(c) ? t.foreground : t.muted).child(c.name))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(c.image)))
      .child(div().w(COL.ports).truncate().text_size(12).text_color(ports ? t.foreground : t.dim).child(ports || "–"))
      .child(div().w(COL.since).truncate().text_size(12).text_color(t.dim).child(c.since ? (c.ago ? `${c.since} ago` : c.since) : "–"))
      .child(div().w(COL.cpu).text_size(12).text_color(s ? t.muted : t.dim).child(s ? formatCpu(s.cpu) : isRunning(c) ? "…" : ""))
      .child(div().w(COL.mem).truncate().text_size(12).text_color(s ? t.muted : t.dim).child(s ? formatBytes(s.mem) : isRunning(c) ? "…" : ""));
  }

  button(t, id, label, hint, onClick, color = null) {
    return h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(color ?? t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(cx); this.input.focus(); cx.notify(); })
      .child(label)
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
  }

  msgEl(t) {
    return div().flex_1().min_w(0).truncate().px(6).text_size(11.5)
      .text_color(this.msg?.level === "error" ? t.ansi1 : t.dim).child(this.msg?.text ?? "");
  }

  footer(t, sel) {
    const bar = h_flex().h(36).flex_none().pt(8).gap(2).items_center().border_t(1).border_color(t.border);
    if (this.confirm) {
      const k = this.confirm;
      const text = k.kind === "up"
        ? `Run docker compose up -d for ${k.g.name} in ${tilde(k.g.workdir)}?`
        : `${k.kind === "stop" ? "Stop" : "Restart"} ${k.c.name}?`;
      const label = { up: "Up", stop: "Stop", restart: "Restart" }[k.kind];
      const color = k.kind === "up" ? t.foreground : t.ansi1;
      return bar
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(color).child(text))
        .child(div().flex_none().px(6).text_size(11).text_color(t.dim).child("Enter to confirm · Esc to cancel"))
        .child(this.button(t, "dk-no", "Cancel", null, () => { this.confirm = null; }))
        .child(this.button(t, "dk-yes", label, null, (cx) => this.doConfirm(cx), color));
    }
    if (!sel || this.down) return bar.child(this.msgEl(t));
    if (sel.kind === "group") {
      const g = sel.group;
      return bar
        .child(this.button(t, "dk-fold", sel.open ? "Collapse" : "Expand", "↵", () => this.toggle(g, !sel.open)))
        .when(Boolean(g.name), (el) => el.child(this.button(t, "dk-logs-all", "Logs (all)", "⌘L", (cx) => this.logsAll(g, cx))))
        .child(this.msgEl(t))
        .when(Boolean(g.name && g.workdir), (el) => el.child(this.button(t, "dk-up", "Up", "⌘U", () => this.ask("up", sel))));
    }
    const c = sel.c;
    const running = isRunning(c);
    const busy = this.pending.has(c.id);
    const port = firstHttpPort(c.ports);
    return bar
      .child(this.button(t, "dk-logs", "Logs", "↵", (cx) => this.logs(c, cx)))
      .when(c.state === "running", (el) => el.child(this.button(t, "dk-shell", "Shell", "⌘T", (cx) => this.shell(c, cx))))
      .when(port != null, (el) => el.child(this.button(t, "dk-open", `Open :${port}`, "⌘O", () => this.open(c))))
      .child(this.button(t, "dk-id", "Copy ID", "⌘I", (cx) => this.copyId(c, cx)))
      .child(this.msgEl(t))
      .when(!running && !busy, (el) => el.child(this.button(t, "dk-start", "Start", "⌘U", (cx) => this.start(c, cx), t.ansi2)))
      .when(running && !busy, (el) => el
        .child(this.button(t, "dk-restart", "Restart", "⌘R", () => this.ask("restart", sel), t.ansi3))
        .child(this.button(t, "dk-stop", "Stop", "⌘⌫", () => this.ask("stop", sel), t.ansi1)));
  }
}

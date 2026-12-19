// Port manager: listening TCP ports, who owns them, which Herdr project and
// pane they belong to. Opened as a dialog with `mod.open {name: "jakob-ports"}`.
// Type to filter, up/down to select, Enter opens http://localhost:PORT,
// cmd-L copies the URL, cmd-E the port, cmd-J jumps to the owning pane,
// cmd-Backspace asks to terminate (SIGTERM only, confirmed inside the dialog).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, hc, run, spaces, panes, terminals, theme, props, closeOverlay, window, home, checking } from "herdr";
import {
  parseLsofListen, parseLsofCwd, parseSsListen, parsePs, parseDockerPs,
  groupListeners, projectFor, findAncestor, isDockerProcess, matches, terminateBlocker,
} from "./parse.js";

const REFRESH_MS = 3000;
const COL = { port: 64, addr: 116, pid: 64, project: 128 };

export default class Ports extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.rows = [];
    this.query = "";
    this.selKey = null;
    this.confirm = null; // the row waiting for a terminate confirmation
    this.msg = null; // { text, level: "info" | "error" }
    this.error = null;
    this.loaded = false;
    this.busy = false;
    this.backend = null; // "lsof" | "ss"
    this.termPids = new Map(); // terminal address -> shell pid
    this.docker = [];
    this.dockerAt = 0;

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter by port, process, project…" });
    this.inputFocused = true;
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.confirm = null;
      const list = this.visible();
      this.selKey = list[0]?.key ?? null;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.enter(cx));
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.focus();

    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    this.refresh(cx);
    // Only while the window is shown; the copy itself only lives while the dialog is open.
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx);
    });
  }

  platform() {
    return window()?.platform ?? "macos";
  }

  // ---- data -------------------------------------------------------------

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.load();
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.loaded = true;
      this.busy = false;
      cx.notify();
    });
  }

  async listeners() {
    // lsof first (macOS, most Linux desktops), ss as the Linux fallback.
    const tries = this.platform() === "linux" ? ["ss", "lsof"] : ["lsof", "ss"];
    for (const tool of this.backend ? [this.backend] : tries) {
      try {
        if (tool === "lsof") {
          const r = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcuLtn"], { timeout: 5000 });
          // lsof exits 1 when nothing matches; that is an empty list, not a failure.
          if (r.code !== 0 && r.stdout.trim() === "" && r.stderr.trim() !== "") continue;
          this.backend = "lsof";
          return parseLsofListen(r.stdout);
        }
        const r = await exec("ss", ["-ltnpH"], { timeout: 5000 });
        if (r.code !== 0) continue;
        this.backend = "ss";
        return parseSsListen(r.stdout);
      } catch {
        // not installed: try the next one
      }
    }
    this.backend = null;
    throw new Error("lsof not available (and no ss fallback)");
  }

  async cwds(pids) {
    if (!pids.length) return new Map();
    try {
      if (this.backend === "lsof") {
        const r = await exec("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fn"], { timeout: 5000 });
        return parseLsofCwd(r.stdout);
      }
      const script = 'for p; do printf "p%s\\nn%s\\n" "$p" "$(readlink "/proc/$p/cwd" 2>/dev/null)"; done';
      const r = await exec("sh", ["-c", script, "sh", ...pids.map(String)], { timeout: 5000 });
      return parseLsofCwd(r.stdout);
    } catch {
      return new Map();
    }
  }

  async processTable() {
    try {
      const r = await exec("ps", ["-axo", "pid=,ppid=,uid="], { timeout: 5000 });
      return parsePs(r.stdout);
    } catch {
      return new Map();
    }
  }

  async dockerContainers(needed) {
    if (!needed) return [];
    // docker ps is the slowest call here: at most every 10 s.
    if (Date.now() - this.dockerAt < 10000) return this.docker;
    this.dockerAt = Date.now();
    try {
      const r = await exec("docker", ["ps", "--format", "{{json .}}"], { timeout: 4000 });
      this.docker = r.code === 0 ? parseDockerPs(r.stdout) : [];
    } catch {
      this.docker = [];
    }
    return this.docker;
  }

  // Shell pid of every local Herdr terminal, to find which pane started a listener.
  async terminalPids() {
    const live = terminals().filter((t) => t.state === "live" && t.address && !String(t.address).includes("/"));
    const want = new Set(live.map((t) => t.address));
    for (const a of [...this.termPids.keys()]) if (!want.has(a)) this.termPids.delete(a);
    for (const t of live) {
      const known = t.pid ?? t.foreground?.pid;
      if (Number.isFinite(known)) this.termPids.set(t.address, known);
      if (this.termPids.has(t.address)) continue;
      try {
        const r = await hc(["get", t.address, "--json"]);
        const pid = JSON.parse(r.stdout)?.pid;
        if (Number.isFinite(pid)) this.termPids.set(t.address, pid);
      } catch {
        // leave it out; jump falls back to folder matching
      }
    }
    return new Map([...this.termPids].map(([addr, pid]) => [pid, addr]));
  }

  async load() {
    const raw = await this.listeners();
    const pids = [...new Set(raw.map((l) => l.pid).filter((p) => p != null))];
    const needDocker = raw.some((l) => isDockerProcess(l.process));
    const [cwd, ps, docker, byPid] = await Promise.all([
      this.cwds(pids), this.processTable(), this.dockerContainers(needDocker), this.terminalPids(),
    ]);
    const rows = groupListeners(raw, ps);
    const roots = this.projectRoots();
    const h = home();
    for (const r of rows) {
      if (r.uid == null) r.uid = ps.get(r.pid)?.uid ?? null;
      r.cwd = cwd.get(r.pid) ?? null;
      r.project = projectFor(r.cwd, roots, h);
      r.container = null;
      if (isDockerProcess(r.process)) {
        const c = docker.find((d) => d.ports.some((p) => p.port === r.port));
        if (c) {
          r.container = c.name;
          r.project = projectFor(c.workdir, roots, h) ?? c.project ?? r.project;
        }
      }
      r.terminal = r.pid != null ? findAncestor(r.pid, ps, byPid) : null;
    }
    this.rows = rows;
    if (!this.selKey || !rows.some((r) => r.key === this.selKey)) this.selKey = this.visible()[0]?.key ?? null;
    if (this.confirm && !rows.some((r) => r.key === this.confirm.key)) this.confirm = null;
  }

  // Space folders and the live folders of their panes, local spaces only.
  projectRoots() {
    const roots = [];
    const spaceOfTab = new Map();
    for (const s of spaces()) {
      if (s.machine) continue;
      if (s.folder) roots.push({ path: s.folder, name: s.name });
      for (const t of s.tabs) spaceOfTab.set(t.id, s);
    }
    for (const p of panes()) {
      const s = spaceOfTab.get(p.tab);
      if (s && p.cwd) roots.push({ path: p.cwd, name: s.name, weight: 2 });
    }
    return roots;
  }

  visible() {
    return this.rows.filter((r) => matches(r, this.query));
  }

  // The pane to jump to: the terminal whose shell started the process, else
  // the one pane sitting in exactly the process's folder.
  paneFor(row) {
    const all = panes().filter((p) => p.terminal);
    if (row.terminal) {
      const p = all.find((p) => p.terminal === row.terminal);
      if (p) return p;
    }
    if (row.cwd && row.cwd !== "/" && row.cwd !== home()) {
      const same = all.filter((p) => p.cwd === row.cwd);
      if (same.length === 1) return same[0];
    }
    return null;
  }

  // ---- actions ----------------------------------------------------------

  selected(list = this.visible()) {
    return list.find((r) => r.key === this.selKey) ?? list[0] ?? null;
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  say(text, level = "info") {
    this.msg = { text, level };
  }

  enter(cx) {
    if (Date.now() - this.openedAt < 700) return;
    if (this.confirm) this.terminate(cx);
    else this.open(this.selected());
    cx.notify();
  }

  open(row) {
    if (!row) return;
    const url = `http://localhost:${row.port}`;
    exec(this.platform() === "macos" ? "open" : "xdg-open", [url]).catch(() => {});
    this.close();
  }

  copy(value, what, cx) {
    const script = this.platform() === "macos"
      ? 'printf %s "$1" | pbcopy'
      : 'if command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy; else printf %s "$1" | xclip -selection clipboard; fi';
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", script, "sh", value], { timeout: 3000 });
        this.say(r.code === 0 ? `Copied ${what}: ${value}` : `Copy failed: ${r.stderr.trim()}`, r.code === 0 ? "info" : "error");
      } catch (e) {
        this.say(`Copy failed: ${e?.message ?? e}`, "error");
      }
      cx.notify();
    });
  }

  jump(row) {
    const p = row && this.paneFor(row);
    if (!p) {
      this.say("No Herdr pane owns this process", "error");
      return;
    }
    this.close();
    run("tab.select", { id: p.tab });
    run("pane.focus", { pane: p.pane });
  }

  askTerminate(row) {
    if (!row) return;
    const why = terminateBlocker(row);
    if (why) {
      this.say(`Can't terminate: ${why}`, "error");
      return;
    }
    this.msg = null;
    this.confirm = row;
  }

  terminate(cx) {
    const row = this.confirm;
    this.confirm = null;
    if (!row || terminateBlocker(row)) return;
    cx.spawn(async (cx) => {
      try {
        // SIGTERM only. Never escalates to SIGKILL.
        const r = await exec("kill", [String(row.pid)], { timeout: 3000 });
        this.say(r.code === 0 ? `Sent SIGTERM to ${row.process} (PID ${row.pid})` : `kill failed: ${r.stderr.trim()}`, r.code === 0 ? "info" : "error");
      } catch (e) {
        this.say(`kill failed: ${e?.message ?? e}`, "error");
      }
      cx.notify();
      cx.timer.after(600, (cx) => this.refresh(cx));
    });
  }

  key(e, cx) {
    const list = this.visible();
    const m = e.modifiers ?? {};
    const cmd = m.platform || (this.platform() !== "macos" && m.control);
    const row = this.selected(list);
    const i = Math.max(0, list.indexOf(row));
    if (e.key === "escape") {
      if (this.confirm) this.confirm = null;
      else return this.close();
    } else if (e.key === "down" || e.key === "up") {
      if (!list.length) return;
      const n = e.key === "down" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
      this.selKey = list[n].key;
      this.confirm = null;
      this.scroll.scroll_to_item(n);
    } else if (e.key === "enter" && !this.inputFocused) this.enter(cx);
    else if (cmd && e.key === "l" && row) this.copy(`http://localhost:${row.port}`, "URL", cx);
    else if (cmd && e.key === "e" && row) this.copy(String(row.port), "port", cx);
    else if (cmd && e.key === "j" && row) this.jump(row);
    else if (cmd && e.key === "backspace" && row && (!this.inputFocused || !this.input.value())) this.askTerminate(row);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const list = this.visible();
    const sel = this.selected(list);

    const head = h_flex().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Listening ports"))
      .child(div().text_size(12).text_color(t.dim).child(this.loaded ? (this.query ? `${list.length} of ${this.rows.length}` : String(this.rows.length)) : ""))
      .child(div().flex_1())
      .child(div().id("pt-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const search = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(this.inputFocused ? t.accent : t.input).bg(t.background)
      .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    const columns = h_flex().h(20).flex_none().px(10).gap(8).items_center().text_size(11).text_color(t.muted)
      .child(div().w(COL.port).child("Port"))
      .child(div().w(COL.addr).child("Address"))
      .child(div().flex_1().child("Process"))
      .child(div().w(COL.pid).child("PID"))
      .child(div().w(COL.project).child("Project"));

    let body;
    if (this.error) {
      body = this.notice(t, this.error, t.ansi1);
    } else if (!this.loaded) {
      body = this.notice(t, checking() ? "Ports load in the app" : "Reading ports…", t.dim);
    } else if (!list.length) {
      body = this.notice(t, this.rows.length ? "No port matches the filter" : "Nothing is listening on TCP", t.dim);
    } else {
      body = v_flex().id("pt-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(list.map((r) => this.row(t, r, r === sel)));
    }

    return v_flex().id("ports").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .child(search)
      .child(v_flex().flex_1().min_h(0).gap(2).child(columns).child(body))
      .child(this.footer(t, sel));
  }

  notice(t, text, color) {
    return v_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(color).child(text);
  }

  row(t, r, on) {
    const addr = r.addresses.join(", ");
    const extra = r.pids.length > 1 ? `+${r.pids.length - 1}` : "";
    return h_flex().id(`pt-${r.key}`).h(30).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        this.selKey = r.key;
        this.confirm = null;
        this.input.focus();
        cx.notify();
      })
      .child(h_flex().w(COL.port).gap(5).items_center()
        .child(div().font_semibold().text_color(t.foreground).child(String(r.port)))
        .when(r.shared, (el) => el.child(div().text_size(10.5).text_color(t.ansi3).child("shared"))))
      .child(div().w(COL.addr).truncate().text_size(12).text_color(r.addresses.includes("*") ? t.foreground : t.muted).child(addr))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        // A Docker-published port: the container is what matters, the backend process is noise.
        .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.foreground).child(r.container ?? (r.process || "?")))
        .when(Boolean(r.container), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("docker")))
        .when(Boolean(extra), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(extra))))
      .child(div().w(COL.pid).text_size(12).text_color(t.dim).child(r.pid != null ? String(r.pid) : "–"))
      .child(div().w(COL.project).truncate().text_size(12).text_color(r.project ? t.muted : t.dim).child(r.project ?? "–"));
  }

  button(t, id, label, hint, onClick, color = null) {
    return h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(color ?? t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(cx); this.input.focus(); cx.notify(); })
      .child(label)
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
  }

  footer(t, sel) {
    const bar = h_flex().h(36).flex_none().pt(8).gap(2).items_center().border_t(1).border_color(t.border);
    if (this.confirm) {
      const r = this.confirm;
      return bar
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.ansi1).child(`Terminate ${r.process} (PID ${r.pid})?`))
        .child(div().flex_none().px(6).text_size(11).text_color(t.dim).child("Enter to confirm · Esc to cancel"))
        .child(this.button(t, "pt-no", "Cancel", null, () => { this.confirm = null; }))
        .child(this.button(t, "pt-yes", "Terminate", null, (cx) => this.terminate(cx), t.ansi1));
    }
    if (!sel) {
      return bar.child(div().text_size(12).text_color(t.dim).child(this.msg?.text ?? ""));
    }
    const pane = this.paneFor(sel);
    const blocked = terminateBlocker(sel);
    return bar
      .child(this.button(t, "pt-open", `Open http://localhost:${sel.port}`, "↵", () => this.open(sel)))
      .child(this.button(t, "pt-url", "Copy URL", "⌘L", (cx) => this.copy(`http://localhost:${sel.port}`, "URL", cx)))
      .child(this.button(t, "pt-port", "Copy port", "⌘E", (cx) => this.copy(String(sel.port), "port", cx)))
      .when(Boolean(pane), (el) => el.child(this.button(t, "pt-jump", "Jump to pane", "⌘J", () => this.jump(sel))))
      .child(div().flex_1().min_w(0).truncate().px(6).text_size(11.5)
        .text_color(this.msg?.level === "error" ? t.ansi1 : t.dim).child(this.msg?.text ?? ""))
      .child(this.button(t, "pt-kill", "Terminate", "⌘⌫", () => this.askTerminate(sel), blocked ? t.dim : t.ansi1));
  }
}

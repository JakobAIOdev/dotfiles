// Project actions: scripts, make/just/task targets, go/cargo/compose built-ins and
// git helpers for the focused project, run in a new Herdr terminal on request.
// Enter: new tab. Alt+Enter: split right. Destructive commands ask twice.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { focused, spaces, theme, run, exec, readTextFile, props, closeOverlay, checking, home } from "herdr";
import * as fs from "fs/promises";
import { discover, scoreAction, shq } from "./discover.js";

const CACHE_MS = 30_000;
const RECENT_MAX = 10;
const ROW_H = 30;
const HEAD_H = 26;
const LIST_MAX = 420;
// Discovery results per machine + root, shared by every open of the overlay.
const cache = new Map();

function tilde(p) {
  const h = home();
  return p && p.startsWith(h) ? "~" + p.slice(h.length) : p ?? "";
}

/** argv for tab.new: plain words run as-is in the user's shell, anything else through sh -c. */
function argvFor(command) {
  const words = command.split(" ");
  return words.every((w) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(w)) ? words : ["sh", "-c", command];
}

export default class Actions extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.filter = "";
    this.at = 0;
    this.confirm = null;
    this.alt = false;
    this.done = false;
    this.skipSubmit = false;
    this.result = null;
    this.error = null;
    this.loading = true;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Run a project action…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      this.confirm = null;
      cx.notify();
    });
    this.input.on("submit", (e, cx) => {
      if (this.skipSubmit) { this.skipSubmit = false; return; }
      this.activate(this.alt || Boolean(e?.secondary), cx);
    });
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());

    const f = focused();
    const space = spaces().find((s) => s.id === f?.space);
    this.machine = space?.machine ?? null;
    this.space = f?.space ?? null;
    this.cwd = f?.cwd ?? space?.folder ?? null;
    if (checking()) { this.loading = false; return; }
    cx.spawn(async (cx) => {
      try { await this.load(); } catch (e) { this.error = String(e?.message ?? e); }
      this.loading = false;
      cx.notify();
    });
  }

  async load() {
    if (!this.cwd) { this.error = "No focused terminal folder."; return; }
    const on = this.machine;
    let root = this.cwd, isGit = false;
    try {
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: this.cwd, on, timeout: 3000 });
      if (r.code === 0 && r.stdout.trim()) { root = r.stdout.trim(); isGit = true; }
    } catch {}
    this.root = root;
    const key = `${on ?? ""}:${root}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) { this.result = hit.result; this.ms = hit.ms; this.cached = true; return; }
    const t0 = Date.now();
    const listDir = on == null
      ? async (dir) => {
          try { return (await fs.readdir(dir, { withFileTypes: true })).map((d) => d.name + (d.isDirectory() ? "/" : "")); } catch { return null; }
        }
      : async (dir) => {
          try {
            const r = await exec("ls", ["-1Ap", dir], { on, timeout: 5000 });
            return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : null;
          } catch { return null; }
        };
    const readFile = async (p) => { try { return await readTextFile(p, { on }); } catch { return null; } };
    this.result = await discover(root, { readFile, listDir, isGit });
    this.ms = Date.now() - t0;
    cache.set(key, { at: Date.now(), result: this.result, ms: this.ms });
  }

  recentKey() { return `recent:${this.machine ?? ""}:${this.root}`; }

  recentIds() {
    try { return JSON.parse(localStorage.getItem(this.recentKey()) ?? "[]"); } catch { return []; }
  }

  remember(a) {
    const ids = [a.id, ...this.recentIds().filter((id) => id !== a.id)].slice(0, RECENT_MAX);
    localStorage.setItem(this.recentKey(), JSON.stringify(ids));
  }

  // Rows in display order: { kind: "head", label } | { kind: "action", a, recent }.
  rows() {
    const actions = this.result?.actions ?? [];
    const q = this.filter.trim().toLowerCase();
    const recent = this.recentIds().map((id) => actions.find((a) => a.id === id)).filter(Boolean);
    if (q) {
      const rank = new Map(recent.map((a, i) => [a.id, RECENT_MAX - i]));
      return actions
        .map((a) => ({ a, s: scoreAction(q, a) }))
        .filter((x) => x.s >= 0)
        .sort((x, y) => y.s + (rank.get(y.a.id) ?? 0) * 0.5 - (x.s + (rank.get(x.a.id) ?? 0) * 0.5))
        .map((x) => ({ kind: "action", a: x.a, showGroup: true }));
    }
    const out = [];
    if (recent.length) {
      out.push({ kind: "head", label: "Recent" });
      for (const a of recent) out.push({ kind: "action", a, showGroup: true });
    }
    let group = null;
    for (const a of actions) {
      if (a.group !== group) out.push({ kind: "head", label: (group = a.group) });
      out.push({ kind: "action", a });
    }
    return out;
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  activate(split, cx) {
    if (Date.now() - this.openedAt < 700) return;
    if (this.done) return;
    const picks = this.rows().filter((r) => r.kind === "action");
    const a = picks[this.at]?.a;
    if (!a) return;
    if (a.destructive && this.confirm !== a.id) {
      this.confirm = a.id;
      cx?.notify();
      return;
    }
    this.done = true;
    this.remember(a);
    this.close();
    const pane = focused()?.pane;
    if (split && pane) {
      // A split's program closes its pane on exit; keep an interactive shell there instead.
      // Ctrl-C stops the command, not the wrapper.
      const script = `trap : INT; cd ${shq(a.dir)} && ${a.command}; trap - INT; exec "\${SHELL:-/bin/sh}" -il`;
      run("pane.split", { direction: "right", pane, argv: ["sh", "-c", script] });
    } else {
      // tab.new runs argv in the user's interactive shell, which stays open afterwards.
      run("tab.new", { argv: argvFor(a.command), folder: a.dir, name: a.title.slice(0, 32), ...(this.space ? { space: this.space } : {}) });
    }
  }

  key(e, cx, count) {
    const k = e.key;
    if (k === "escape") { this.close(); cx.stop_propagation(); return; }
    if (k === "enter" && (e.modifiers.alt || e.modifiers.platform)) {
      this.skipSubmit = true;
      this.activate(true, cx);
      cx.stop_propagation();
      return;
    }
    if (!count) return;
    if (k === "down" || (k === "n" && e.modifiers.control)) this.at = (this.at + 1) % count;
    else if (k === "up" || (k === "p" && e.modifiers.control)) this.at = (this.at + count - 1) % count;
    else if (k === "pagedown") this.at = Math.min(count - 1, this.at + 10);
    else if (k === "pageup") this.at = Math.max(0, this.at - 10);
    else return;
    this.confirm = null;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const picks = rows.filter((r) => r.kind === "action");
    this.at = Math.max(0, Math.min(this.at, picks.length - 1));
    const sel = picks[this.at];
    const selIndex = rows.indexOf(sel);
    if (selIndex >= 0 && selIndex !== this.lastScrolled) {
      // Keep the group label above the first row of a group in view too.
      this.scroll.scroll_to_item(rows[selIndex - 1]?.kind === "head" ? selIndex - 1 : selIndex);
      this.lastScrolled = selIndex;
    }
    const total = rows.reduce((h, r) => h + (r.kind === "head" ? HEAD_H : ROW_H), 0);

    const row = (r, i) => {
      if (r.kind === "head") {
        return div().id(`ja-h-${i}`).h(HEAD_H).flex_none().px(12).pt(9).text_size(11).text_color(t.muted).truncate().child(r.label);
      }
      const a = r.a;
      const on = r === sel;
      const armed = on && this.confirm === a.id;
      const hint = armed ? "↵ confirm" : on ? "↵ tab  ⌥↵ split" : r.showGroup ? a.group : "";
      return h_flex()
        .id(`ja-${i}`)
        .h(ROW_H)
        .flex_none()
        .mx(4)
        .px(8)
        .gap(10)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((e, cx) => {
          this.at = picks.indexOf(r);
          this.activate(Boolean(e?.modifiers?.alt), cx);
          cx.notify();
        })
        .child(div().flex_none().max_w(220).truncate().text_color(a.destructive ? t.ansi1 : t.foreground).child(a.title))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim)
          .child(armed ? `Run destructive command: ${a.command}`
            : [a.command === a.title ? null : a.command, a.detail].filter(Boolean).join("  ·  ")))
        .when(Boolean(hint), (el) => el.child(div().flex_none().max_w(180).truncate().text_size(11).text_color(armed ? t.ansi1 : t.dim).child(hint)));
    };

    let body;
    if (this.loading) body = div().px(12).py(10).text_color(t.dim).child("Scanning project…");
    else if (this.error) body = div().px(12).py(10).text_color(t.ansi1).child(this.error);
    else if (!picks.length) body = div().px(12).py(10).text_color(t.dim).child(this.filter ? "No matching action." : "No actions found in this project.");
    else body = v_flex().id("ja-list").track_scroll(this.scroll).overflow_y_scrollbar().h(Math.min(LIST_MAX, total + 4)).pb(4)
      .children(rows.map(row));

    const r = this.result;
    const status = this.loading ? tilde(this.cwd)
      : r ? `${picks.length} of ${r.actions.length} · ${tilde(this.root)}${this.machine ? ` on ${this.machine}` : ""} · ${this.cached ? "cached" : `${this.ms} ms`}`
      : tilde(this.cwd);

    return v_flex()
      .id("jakob-actions")
      .track_focus(this.handle)
      .on_modifiers_changed((e, _cx) => { this.alt = Boolean(e.modifiers.alt); })
      .on_key_down((e, cx) => this.key(e, cx, picks.length))
      .w_full()
      .min_h(0)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(body)
      .child(h_flex().h(28).flex_none().px(12).gap(12).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(status))
        .child(div().flex_none().child(sel?.a.destructive ? "destructive: Enter twice" : "↵ new tab   ⌥↵ split right")));
  }
}

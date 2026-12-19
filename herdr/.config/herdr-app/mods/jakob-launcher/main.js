// Project launcher: one keystroke opens a project's whole workspace (a space with its tabs)
// from profiles in ~/.config/jakob-herdr/projects.json, plus plain git repos from
// ~/GitRepos and ~/Coding. Opened as a dialog with `mod.open {name: "jakob-launcher"}`.
//
// Enter opens; an already open project is switched to and only missing tabs are offered.
// Tabs marked "confirm" need a second Enter; Alt+Enter opens without them.
// Cmd+E opens the profiles file. Profiles are the user's own config: trusted. Nothing is
// ever read from inside a repo to run.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, run, spaces, panes, theme, props, closeOverlay, readTextFile, watchFolder, nextCommand, home, checking } from "herdr";
import {
  parseProfiles, otherRepos, findOpenSpace, missingTabs, newSpace, tabArgs,
  buildRows, remember, tilde,
} from "./model.js";

const ROW_H = 30;
const HEAD_H = 26;
const RECENT_KEY = "recent";
const REPO_ROOTS = ["GitRepos", "Coding"];

function profilesDir() { return `${home()}/.config/jakob-herdr`; }
function profilesPath() { return `${profilesDir()}/projects.json`; }

export default class Launcher extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.filter = "";
    this.selId = null;
    this.pending = null; // { kind: "confirm" | "missing", project, space?, tabs }
    this.busy = null; // text while opening
    this.msg = null;
    this.skipSubmit = false;
    this.profiles = [];
    this.repos = [];
    this.repoFolders = [];
    this.errors = [];
    this.warnings = [];
    this.loaded = false;

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Open a project…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.pending = null;
      this.selId = null;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      if (this.skipSubmit) { this.skipSubmit = false; return; }
      this.enter(false, cx);
    });
    this.input.focus();

    if (checking()) { this.loaded = true; return; }
    cx.timer.after(600, () => this.input.focus());
    // `jakob-launcher.open` / `.next` / `.prev` / `.skip`: the same as Enter, ↓, ↑, Alt+Enter
    // (for keys.json, scripts and tests).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const items = this.rows().filter((r) => r.kind === "item");
        if (c === "open") this.enter(false, cx);
        else if (c === "skip") this.enter(true, cx);
        else if ((c === "next" || c === "prev") && items.length) {
          const i = Math.max(0, items.findIndex((r) => r.p.id === this.selId));
          this.selId = items[(i + (c === "next" ? 1 : items.length - 1)) % items.length].p.id;
          this.pending = null;
        }
        cx.notify();
      }
    });
    cx.spawn(async (cx) => {
      await Promise.all([this.loadProfiles(), this.loadRepos()]);
      this.loaded = true;
      cx.notify();
      // Edits to projects.json (Cmd+E) show while the launcher stays open.
      for (;;) {
        try { await watchFolder(profilesDir()); } catch { return; }
        await this.loadProfiles();
        cx.notify();
      }
    });
  }

  async loadProfiles() {
    let text = null;
    try { text = await readTextFile(profilesPath()); } catch (e) { text = null; }
    const r = parseProfiles(text, home());
    this.profiles = r.projects;
    this.errors = r.missing ? [`No profiles yet: create ${tilde(profilesPath(), home())} (Cmd+E opens it)`] : r.errors;
    this.warnings = r.warnings;
    this.repos = otherRepos(this.repoFolders, this.profiles);
  }

  async loadRepos() {
    // One level below each root, folders with a .git entry. Only paths are read.
    const script = 'for r; do for d in "$HOME/$r"/*/; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done; done; true';
    try {
      const r = await exec("sh", ["-c", script, "sh", ...REPO_ROOTS], { timeout: 5000 });
      this.repoFolders = r.stdout.split("\n").filter(Boolean);
    } catch {
      this.repoFolders = [];
    }
    this.repos = otherRepos(this.repoFolders, this.profiles);
  }

  recentIds() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { return []; }
  }

  rows() {
    return buildRows(this.profiles, this.repos, this.recentIds(), this.filter, home());
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  // ---- opening ----------------------------------------------------------

  enter(skipConfirm, cx) {
    if (Date.now() - this.openedAt < 700) return;
    if (this.busy) return;
    const items = this.rows().filter((r) => r.kind === "item");
    const p = (items.find((r) => r.p.id === this.selId) ?? items[0])?.p;
    if (!p) return;

    if (this.pending?.project.id === p.id) {
      const pend = this.pending;
      this.pending = null;
      const tabs = skipConfirm ? pend.tabs.filter((t) => !t.confirm) : pend.tabs;
      if (pend.kind === "missing") this.addTabs(p, pend.space, tabs, cx);
      else this.openNew(p, tabs, cx);
      cx.notify();
      return;
    }

    const open = findOpenSpace(p, spaces(), panes());
    if (open) {
      const missing = missingTabs(p, open);
      if (p.kind === "repo" || !missing.length) {
        this.finish(p, () => run("space.select", { id: open.id }));
        return;
      }
      this.pending = { kind: "missing", project: p, space: open, tabs: missing };
    } else {
      const risky = p.tabs.filter((t) => t.confirm);
      if (!risky.length) { this.openNew(p, p.tabs, cx); return; }
      if (skipConfirm) { this.openNew(p, p.tabs.filter((t) => !t.confirm), cx); return; }
      this.pending = { kind: "confirm", project: p, tabs: p.tabs };
    }
    cx.notify();
  }

  finish(p, act) {
    localStorage.setItem(RECENT_KEY, JSON.stringify(remember(this.recentIds(), p.id)));
    this.close();
    act?.();
  }

  // A new space with the first tab, then the rest in the background; the first stays shown.
  openNew(p, tabs, cx) {
    if (!tabs.length) { this.msg = "Nothing to open: every tab needs confirmation"; cx.notify(); return; }
    const [first, ...rest] = tabs;
    const before = spaces();
    const args = { folder: first.folder };
    if (p.kind === "profile") {
      args.name = p.name;
      args.tab = first.name;
      if (first.argv) args.argv = first.argv;
    }
    run("space.new", args);
    if (!rest.length) { this.finish(p); return; }
    // run() returns null in mods: find the new space's id in spaces().
    this.busy = `Opening ${p.name}…`;
    cx.notify();
    let tries = 0;
    const attach = (cx) => {
      const s = newSpace(before, spaces(), p.name);
      if (!s) {
        if (++tries > 40) { this.busy = null; this.msg = `Opened ${p.name}, but couldn't find its space to add ${rest.length} tabs`; cx.notify(); return; }
        cx.timer.after(50, attach);
        return;
      }
      for (const t of rest) run("tab.new", tabArgs(t, s.id, false));
      this.finish(p);
    };
    attach(cx);
  }

  addTabs(p, space, tabs, cx) {
    this.finish(p, () => {
      run("space.select", { id: space.id });
      for (const t of tabs) run("tab.new", tabArgs(t, space.id, false));
    });
  }

  // ---- keys -------------------------------------------------------------

  key(e, cx, items) {
    const k = e.key;
    const m = e.modifiers ?? {};
    if (k === "escape") {
      const pend = this.pending;
      if (pend?.kind === "missing") this.finish(pend.project, () => run("space.select", { id: pend.space.id }));
      else if (pend) this.pending = null;
      else this.close();
    } else if (k === "enter" && m.alt) {
      this.skipSubmit = true;
      this.enter(true, cx);
    } else if (m.platform && k === "e") {
      exec("open", ["-t", profilesPath()]).catch(() => {});
      this.close();
    } else if (k === "down" || k === "up" || (m.control && (k === "n" || k === "p"))) {
      if (!items.length) return;
      const i = Math.max(0, items.findIndex((r) => r.p.id === this.selId));
      const down = k === "down" || k === "n";
      const n = (i + (down ? 1 : items.length - 1)) % items.length;
      this.selId = items[n].p.id;
      this.pending = null;
      this.msg = null;
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const rows = this.rows();
    const items = rows.filter((r) => r.kind === "item");
    const sel = items.find((r) => r.p.id === this.selId) ?? items[0] ?? null;
    if (sel && !this.selId) this.selId = sel.p.id;
    const selIndex = rows.indexOf(sel);
    if (selIndex >= 0 && selIndex !== this.lastScrolled) {
      this.scroll.scroll_to_item(rows[selIndex - 1]?.kind === "head" ? selIndex - 1 : selIndex);
      this.lastScrolled = selIndex;
    }
    const sp = spaces(), pn = panes();
    const openSpace = (p) => findOpenSpace(p, sp, pn);

    const head = h_flex().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Open project"))
      .child(div().text_size(12).text_color(t.dim).child(this.loaded ? `${this.profiles.length} profiles · ${this.repos.length} repos` : ""))
      .child(div().flex_1())
      .child(div().id("jl-edit").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => { exec("open", ["-t", profilesPath()]).catch(() => {}); this.close(); })
        .child("Edit profiles ⌘E"))
      .child(div().id("jl-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const search = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(t.accent).bg(t.background)
      .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    const problems = this.errors.length || this.warnings.length
      ? v_flex().flex_none().gap(2).px(10).py(6).rounded(6).bg(t.surface).text_size(11.5)
        .children([
          ...this.errors.slice(0, 3).map((e, i) => div().id(`jl-err-${i}`).truncate().text_color(t.ansi1).child(e)),
          ...(this.errors.length > 3 ? [div().text_color(t.ansi1).child(`${this.errors.length - 3} more errors`)] : []),
          ...(this.warnings.length ? [div().truncate().text_color(t.ansi3).child(
            this.warnings.length === 1 ? this.warnings[0] : `${this.warnings.length} warnings: ${this.warnings[0]}`)] : []),
        ])
      : null;

    let body;
    if (!this.loaded) body = this.notice(t, "Reading profiles…");
    else if (!items.length) body = this.notice(t, this.filter ? "No project matches" : "No profiles or repos found");
    else body = v_flex().id("jl-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
      .children(rows.map((r, i) => r.kind === "head"
        ? div().id(`jl-h-${i}`).h(HEAD_H).flex_none().px(10).pt(9).text_size(11).text_color(t.muted).truncate().child(r.label)
        : this.row(t, r, r === sel, i, openSpace(r.p))));

    return v_flex().id("jakob-launcher").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx, items))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .child(search)
      .when(Boolean(problems), (el) => el.child(problems))
      .child(v_flex().flex_1().min_h(0).child(body))
      .when(Boolean(sel), (el) => el.child(this.detail(t, sel.p, openSpace(sel.p))))
      .child(this.footer(t, sel?.p ?? null));
  }

  notice(t, text) {
    return v_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(t.dim).child(text);
  }

  row(t, r, on, i, open) {
    const p = r.p;
    const tabsText = p.kind === "repo" ? tilde(p.folder, home())
      : p.tabs.map((x) => x.name).join(" · ");
    return h_flex().id(`jl-${i}`).h(ROW_H).flex_none().px(10).gap(10).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        if (this.selId === p.id && Date.now() - this.openedAt >= 700) this.enter(false, cx);
        else { this.selId = p.id; this.pending = null; this.msg = null; }
        this.input.focus();
        cx.notify();
      })
      .child(div().flex_none().size(8).rounded(4).bg(p.accent ?? (p.kind === "repo" ? t.border : t.dim)))
      .child(div().flex_none().max_w(200).truncate().text_color(p.kind === "repo" ? t.muted : t.foreground).child(p.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(tabsText))
      .when(Boolean(open), (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child("open")))
      .when(Boolean(r.showGroup), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(p.group)));
  }

  // The selected project's tabs: agent tabs in accent, confirm tabs marked, present ones dimmed.
  detail(t, p, open) {
    const have = new Set((open?.tabs ?? []).map((x) => String(x.name).toLowerCase()));
    const chip = (x, j) => h_flex().id(`jl-t-${j}`).flex_none().h(20).px(6).gap(4).items_center().rounded(4)
      .bg(t.surface).text_size(11)
      .text_color(open && have.has(x.name.toLowerCase()) ? t.dim : x.agent ? t.accent : t.muted)
      .child(x.name)
      .when(x.confirm, (el) => el.child(div().text_color(t.ansi3).child("confirm")));
    return v_flex().flex_none().gap(6).pt(8).border_t(1).border_color(t.border)
      .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(tilde(p.folder, home())))
        .child(div().flex_none().child(open ? `open as “${open.name}”` : p.kind === "repo" ? "new space with a shell" : `${p.tabs.length} tabs`)))
      .when(p.kind === "profile", (el) => el.child(h_flex().flex_wrap().gap(4).children(p.tabs.map(chip))));
  }

  footer(t, p) {
    const bar = h_flex().h(28).flex_none().gap(8).items_center().text_size(11.5);
    const pend = this.pending;
    if (this.busy) return bar.child(div().text_color(t.muted).child(this.busy));
    if (pend?.kind === "missing") {
      const names = pend.tabs.map((x) => x.name).join(", ");
      const risky = pend.tabs.filter((x) => x.confirm);
      return bar
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
          .child(`${pend.project.name} is open · ${pend.tabs.length} tab${pend.tabs.length > 1 ? "s" : ""} missing: ${names}`
            + (risky.length ? ` · runs ${risky.map((x) => x.label).join(", ")}` : "")))
        .child(div().flex_none().text_color(t.dim).child(risky.length ? "↵ add  ⌥↵ without confirm tabs  Esc switch" : "↵ add  Esc just switch"));
    }
    if (pend?.kind === "confirm") {
      const risky = pend.tabs.filter((x) => x.confirm);
      return bar
        .child(div().flex_1().min_w(0).truncate().text_color(t.ansi3).child(`Runs: ${risky.map((x) => x.label).join(", ")}`))
        .child(div().flex_none().text_color(t.dim).child("↵ confirm  ⌥↵ open without  Esc cancel"));
    }
    if (this.msg) return bar.child(div().flex_1().truncate().text_color(t.ansi1).child(this.msg));
    const risky = p?.tabs.some((x) => x.confirm);
    return bar
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(tilde(profilesPath(), home())))
      .child(div().flex_none().text_color(t.dim).child(risky ? "↵ open (asks first)  ⌥↵ skip confirm tabs" : "↵ open  ↑↓ select"));
  }
}

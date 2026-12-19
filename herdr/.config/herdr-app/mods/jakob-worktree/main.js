// Worktree launcher: start an agent in its own git worktree so parallel sessions never
// edit the same working tree. Opened with `mod.open {name: "jakob-worktree"}`.
// Type a branch name: Enter creates <repo>.worktrees/<branch> next to the repo and starts
// Claude there (⌥Enter Codex, ⌘Enter just a shell). Existing worktrees: same keys open them.
// Never removes anything: ⌘C copies `git worktree remove <path>` (git refuses dirty trees).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, run, spaces, focused, theme, props, closeOverlay, home, checking } from "herdr";
import { parseWorktrees, cleanBranch, worktreePath, dirtyCount, matches, shq } from "./model.js";

const ARM_MS = 700;
const AGENTS = {
  claude: { label: "Claude", argv: ["claude"] },
  codex: { label: "Codex", argv: ["codex", "--no-daemon"] },
  shell: { label: "Shell", argv: null },
};

export default class Worktrees extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.root = null; // focused worktree's top level
    this.mainRoot = null; // the main worktree (first in the list)
    this.branch = null; // focused worktree's branch = base for new branches
    this.trees = [];
    this.dirty = new Map(); // path -> {changed, untracked}
    this.query = "";
    this.at = 0;
    this.msg = null;
    this.error = null;
    this.loaded = false;
    this.busy = false;
    this.skipSubmit = false;

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "New branch name, or filter worktrees…" });
    this.inputFocused = true;
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = 0;
      this.msg = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      if (this.skipSubmit) { this.skipSubmit = false; return; }
      this.activate("claude", cx);
    });
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.focus();

    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    this.load(cx);
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  load(cx) {
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space);
    const cwd = f?.cwd ?? space?.folder ?? null;
    if (space?.machine) { this.error = "Worktrees are local only; this space runs on another machine."; this.loaded = true; return; }
    if (!cwd) { this.error = "No folder for the focused pane."; this.loaded = true; return; }
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 4000 });
        if (top.code !== 0) { this.error = `Not a git repository: ${cwd.replace(home(), "~")}`; return; }
        this.root = top.stdout.trim();
        const [list, br] = await Promise.all([
          exec("git", ["worktree", "list", "--porcelain"], { cwd: this.root, timeout: 4000 }),
          exec("git", ["branch", "--show-current"], { cwd: this.root, timeout: 4000 }),
        ]);
        this.trees = parseWorktrees(list.stdout);
        this.mainRoot = this.trees[0]?.path ?? this.root;
        this.branch = br.stdout.trim() || null;
        cx.notify();
        // Dirty counts for live worktrees (in parallel, each bounded).
        await Promise.all(this.trees.filter((w) => !w.prunable && !w.bare).map(async (w) => {
          try {
            const r = await exec("git", ["status", "--porcelain=v1"], { cwd: w.path, timeout: 4000 });
            if (r.code === 0) this.dirty.set(w.path, dirtyCount(r.stdout));
          } catch { /* unreadable */ }
        }));
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.loaded = true;
        cx.notify();
      }
    });
  }

  // Rows: optional "create" row, then live worktrees, then stale (prunable) ones.
  rows() {
    const name = cleanBranch(this.query);
    const list = this.trees.filter((w) => matches(w, this.query));
    list.sort((a, b) => Number(a.prunable) - Number(b.prunable));
    const taken = this.trees.some((w) => w.branch === name && !w.prunable);
    const out = [];
    if (name && !taken && this.root) out.push({ kind: "create", branch: name, path: worktreePath(this.mainRoot, name) });
    for (const w of list) out.push({ kind: "tree", w });
    return out;
  }

  activate(agent, cx) {
    if (Date.now() - this.openedAt < ARM_MS || this.busy) return;
    const rows = this.rows();
    const r = rows[Math.min(this.at, rows.length - 1)];
    if (!r) return;
    if (r.kind === "create") return this.create(r, agent, cx);
    if (r.w.prunable) { this.say("This worktree's folder is gone (stale). Clean up with: git worktree prune", "error"); return; }
    this.launch(r.w.path, r.w.branch ?? "detached", agent);
  }

  launch(folder, branch, agent) {
    const a = AGENTS[agent];
    const name = `${a.label.toLowerCase()} · ${branch}`.slice(0, 40);
    run("tab.new", { folder, name, ...(a.argv ? { argv: a.argv } : {}) });
    this.close();
  }

  create(r, agent, cx) {
    this.busy = true;
    this.say(`Creating worktree ${r.branch}…`);
    cx.spawn(async (cx) => {
      try {
        const ok = await exec("git", ["check-ref-format", "--branch", r.branch], { cwd: this.root, timeout: 3000 });
        if (ok.code !== 0) { this.say(`Not a valid branch name: ${r.branch}`, "error"); return; }
        const exists = (await exec("git", ["show-ref", "--verify", "--quiet", `refs/heads/${r.branch}`], { cwd: this.root, timeout: 3000 })).code === 0;
        // New branches start at the focused worktree's HEAD.
        const args = exists ? ["worktree", "add", r.path, r.branch] : ["worktree", "add", "-b", r.branch, r.path];
        const add = await exec("git", args, { cwd: this.root, timeout: 60000 });
        if (add.code !== 0) { this.say((add.stderr.trim().split("\n").pop() || "git worktree add failed"), "error"); return; }
        this.launch(r.path, r.branch, agent);
      } catch (e) {
        this.say(String(e?.message ?? e), "error");
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  copyRemove(cx) {
    const rows = this.rows();
    const r = rows[Math.min(this.at, rows.length - 1)];
    if (r?.kind !== "tree" || r.w.main) return;
    const cmd = r.w.prunable ? "git worktree prune" : `git worktree remove ${shq(r.w.path)}`;
    cx.spawn(async (cx) => {
      await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", cmd], { timeout: 3000 }).catch(() => {});
      this.say(`Copied: ${cmd}`);
      cx.notify();
    });
  }

  say(text, level = "info") {
    this.msg = { text, level };
  }

  key(e, cx) {
    const m = e.modifiers ?? {};
    const count = this.rows().length;
    if (e.key === "escape") { this.close(); cx.stop_propagation(); return; }
    if (e.key === "enter" && (m.alt || m.platform)) {
      this.skipSubmit = this.inputFocused;
      this.activate(m.alt ? "codex" : "shell", cx);
    } else if (e.key === "enter" && !this.inputFocused) this.activate("claude", cx);
    else if (m.platform && e.key === "c" && !this.input.value()) this.copyRemove(cx);
    else if (m.platform && e.key === "c" && this.rows()[this.at]?.kind === "tree") this.copyRemove(cx);
    else if (e.key === "down" && count) this.at = Math.min(count - 1, this.at + 1);
    else if (e.key === "up" && count) this.at = Math.max(0, this.at - 1);
    else return;
    this.scroll.scroll_to_item(this.at);
    cx.stop_propagation();
    cx.notify();
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const rows = this.rows();
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    const sel = rows[this.at];
    const repo = this.mainRoot ? this.mainRoot.split("/").pop() : "";

    const head = h_flex().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("New agent in worktree"))
      .child(div().text_size(12).text_color(t.dim).child(repo ? `${repo}${this.branch ? ` · from ${this.branch}` : ""}` : ""))
      .child(div().flex_1())
      .child(div().id("wt-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const search = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(this.inputFocused ? t.accent : t.input).bg(t.background)
      .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    let body;
    if (this.error) body = this.notice(t, this.error, t.ansi1);
    else if (!this.loaded) body = this.notice(t, checking() ? "Worktrees load in the app" : "Reading worktrees…", t.dim);
    else if (!rows.length) body = this.notice(t, "Type a branch name to create a worktree", t.dim);
    else {
      body = v_flex().id("wt-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows.map((r, i) => this.row(t, r, i, i === this.at)));
    }

    return v_flex().id("worktrees").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .child(search)
      .child(body)
      .child(this.footer(t, sel));
  }

  notice(t, text, color) {
    return v_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(color).child(text);
  }

  short(p) {
    return p.replace(home(), "~");
  }

  row(t, r, i, on) {
    const base = h_flex().id(`wt-${i}`).h(r.kind === "create" ? 44 : 32).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.at = i; this.input.focus(); cx.notify(); });
    if (r.kind === "create") {
      return base
        .child(div().text_size(15).text_color(t.accent).child("+"))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).child(div().text_color(t.foreground).child(`Create ${r.branch}`))
            .child(div().text_size(11.5).text_color(t.dim).child(this.branch ? `from ${this.branch}` : "from HEAD")))
          .child(div().truncate().text_size(11.5).text_color(t.dim).child(`${this.short(r.path)} · untracked files like .env are not copied`)));
    }
    const w = r.w;
    const d = this.dirty.get(w.path);
    const state = w.prunable ? ["stale", t.dim] : d == null ? ["", t.dim]
      : d.changed || d.untracked ? [`${d.changed ? `✎${d.changed}` : ""}${d.changed && d.untracked ? " " : ""}${d.untracked ? `?${d.untracked}` : ""}`, t.ansi3]
      : ["clean", t.done];
    return base
      .child(div().w(150).flex_none().truncate().text_color(w.prunable ? t.dim : t.foreground).child(w.branch ?? (w.detached ? "detached" : "?")))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.short(w.path)))
      .when(w.main, (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child("main")))
      .when(w.path === this.root, (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("here")))
      .child(div().w(64).flex_none().text_size(11.5).text_color(state[1]).child(state[0]));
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
    const msg = div().flex_1().min_w(0).truncate().px(6).text_size(11.5)
      .text_color(this.msg?.level === "error" ? t.ansi1 : t.dim).child(this.msg?.text ?? "");
    if (!sel || (sel.kind === "tree" && sel.w.prunable)) {
      return bar.child(msg).when(sel?.kind === "tree", (el) => el.child(this.button(t, "wt-rm", "Copy prune command", "⌘C", (cx) => this.copyRemove(cx))));
    }
    return bar
      .child(this.button(t, "wt-claude", sel.kind === "create" ? "Create + Claude" : "Claude", "↵", (cx) => { this.openedAt = 0; this.activate("claude", cx); }))
      .child(this.button(t, "wt-codex", "Codex", "⌥↵", (cx) => { this.openedAt = 0; this.activate("codex", cx); }))
      .child(this.button(t, "wt-shell", "Shell", "⌘↵", (cx) => { this.openedAt = 0; this.activate("shell", cx); }))
      .child(msg)
      .when(sel.kind === "tree" && !sel.w.main, (el) => el.child(this.button(t, "wt-rm", "Copy remove command", "⌘C", (cx) => this.copyRemove(cx), t.muted)));
  }
}

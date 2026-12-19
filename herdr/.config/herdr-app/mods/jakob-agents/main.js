// Agent dashboard: every Herdr agent in one table with status, place, program,
// Claude session context, files edited and last activity.
// Opened as a dialog with `mod.open {name: "jakob-agents"}`.
// List focused: up/down or j/k select, Enter focuses the agent, s sort, g group,
// p pin, o peek, c copy session id, / filter. Filter focused: the same through
// cmd-S, cmd-G, cmd-U, cmd-O, cmd-I; Tab switches between filter and list.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, exec, run, theme, props, closeOverlay, window, home, checking } from "herdr";
import { SessionTracker, fmtTokens, level } from "./sessions.js";
import { CodexTracker } from "./codex.js";
import {
  SORTS, SORT_LABEL, ago, shortModel, parseEdits, baseName, placeOf, matches, sortRows, groupRows, summary,
} from "./model.js";

const REFRESH_MS = 5000;
const ABSENT_RETRY_MS = 30_000;
const COL = { status: 78, program: 84, model: 78, since: 44, context: 108, files: 34, active: 44, pin: 14 };
const BAR_W = 34;
const UNMAPPED = "Registers on its next prompt";

export default class Dashboard extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.query = "";
    this.sort = localStorage.getItem("sort") ?? "urgency";
    if (!SORTS.includes(this.sort)) this.sort = "urgency";
    this.grouped = localStorage.getItem("grouped") === "1";
    this.selKey = null;
    this.msg = null; // { text, level: "info" | "error" }
    this.loaded = false;
    this.busy = false;
    this.tracker = new SessionTracker();
    this.codex = new CodexTracker();
    this.edits = new Map(); // session id -> { count, last, at } | { absent: true, checked }

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter by project, tab, model, title…" });
    this.inputFocused = false;
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.selKey = this.visible()[0]?.agent.address ?? null;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => { this.focusAgent(this.selected()); cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.handle.focus();

    if (checking()) return;
    cx.timer.after(600, () => { if (!this.inputFocused) this.handle.focus(); });
    this.refresh(cx, true);
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx, false);
    });
  }

  // ---- data -------------------------------------------------------------

  // force: re-read every session (on open). Otherwise only working agents and
  // agents whose status changed, as SessionTracker does.
  refresh(cx, force) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.tracker.refresh(force);
        await this.codex.refresh(agents(), force);
        await this.loadEdits(force);
      } catch (e) {
        this.say(`Refresh failed: ${e?.message ?? e}`, "error");
      }
      this.loaded = true;
      this.busy = false;
      cx.notify();
    });
  }

  async loadEdits(force) {
    const now = Date.now();
    const dir = `${home()}/.local/state/jakob-herdr/edits`;
    const live = new Set();
    const jobs = [];
    for (const a of agents()) {
      const sid = this.tracker.get(a.address)?.session;
      if (!sid) continue;
      live.add(sid);
      const prev = this.edits.get(sid);
      const due = force || !prev || a.status === "working" || (prev.absent && now - prev.checked > ABSENT_RETRY_MS);
      if (!due) continue;
      jobs.push((async () => {
        try {
          const r = await exec("tail", ["-n", "500", `${dir}/${sid}.jsonl`], { timeout: 3000 });
          this.edits.set(sid, r.code === 0 ? parseEdits(r.stdout) : { absent: true, checked: now });
        } catch {
          this.edits.set(sid, { absent: true, checked: now });
        }
      })());
    }
    await Promise.all(jobs);
    for (const k of [...this.edits.keys()]) if (!live.has(k)) this.edits.delete(k);
  }

  isClaude(a) {
    return this.tracker.isClaude(a);
  }

  rows() {
    return agents().map((a) => {
      const codex = !this.isClaude(a) && this.codex.isCodex(a);
      let info = this.isClaude(a) ? this.tracker.get(a.address) : null;
      if (codex) {
        const c = this.codex.get(a.address);
        info = c?.unmapped || !c ? c
          : { session: c.path?.split("/").pop().slice(-42, -6), context: c.context, window: c.window ? { size: c.window, inferred: false } : null,
              pct: c.pct, level: c.pct != null ? level(c.pct) : "normal", model: null, at: c.at };
      }
      const ed = info?.session ? this.edits.get(info.session) ?? null : null;
      const edits = ed && !ed.absent ? ed : null;
      const activity = Math.max(info?.at ?? 0, edits?.at ?? 0) || null;
      return {
        agent: a,
        claude: this.isClaude(a),
        codex,
        info,
        model: shortModel(info?.model),
        context: typeof info?.context === "number" ? info.context : null,
        edits,
        editsKnown: Boolean(ed),
        activity,
      };
    });
  }

  visible() {
    const list = sortRows(this.rows().filter((r) => matches(r, this.query)), this.sort);
    return this.grouped ? groupRows(list).flatMap((g) => g.rows) : list;
  }

  selected(list = this.visible()) {
    return list.find((r) => r.agent.address === this.selKey) ?? list[0] ?? null;
  }

  // ---- actions ----------------------------------------------------------

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  say(text, level = "info") {
    this.msg = { text, level };
  }

  focusAgent(row) {
    if (Date.now() - this.openedAt < 700) return;
    if (!row) return;
    this.close();
    run("agent.focus", { terminal: row.agent.address });
  }

  togglePin(row) {
    if (!row) return;
    const pinned = !row.agent.pinned;
    run("terminal.pin", { terminal: row.agent.address, pinned });
    this.say(pinned ? "Pinned" : "Unpinned");
  }

  peek(row) {
    if (!row) return;
    this.close();
    run("terminal.peek", { terminal: row.agent.address });
  }

  copySession(row, cx) {
    const id = row?.info?.session;
    if (!id) {
      this.say(row?.claude ? `No session id yet. ${UNMAPPED}` : "Not a Claude session", "error");
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", id], { timeout: 3000 });
        this.say(r.code === 0 ? `Copied session id ${id}` : `Copy failed: ${r.stderr.trim()}`, r.code === 0 ? "info" : "error");
      } catch (e) {
        this.say(`Copy failed: ${e?.message ?? e}`, "error");
      }
      cx.notify();
    });
  }

  cycleSort() {
    this.sort = SORTS[(SORTS.indexOf(this.sort) + 1) % SORTS.length];
    localStorage.setItem("sort", this.sort);
    this.scroll.scroll_to_item(0);
  }

  toggleGroup() {
    this.grouped = !this.grouped;
    localStorage.setItem("grouped", this.grouped ? "1" : "0");
  }

  focusList() {
    this.input.blur();
    this.handle.focus();
    this.inputFocused = false;
  }

  key(e, cx) {
    const list = this.visible();
    const m = e.modifiers ?? {};
    const cmd = Boolean(m.platform);
    const plain = !this.inputFocused && !cmd && !m.control && !m.alt;
    const row = this.selected(list);
    const i = Math.max(0, list.indexOf(row));
    const k = e.key;
    const move = (n) => {
      if (!list.length) return;
      const j = Math.max(0, Math.min(list.length - 1, n));
      this.selKey = list[j].agent.address;
      this.scroll.scroll_to_item(this.itemIndex(list, j));
    };

    if (k === "escape") {
      if (this.inputFocused && this.query) { this.input.set_value(""); this.query = ""; }
      else if (this.inputFocused) this.focusList();
      else return this.close();
    } else if (k === "tab") {
      if (this.inputFocused) this.focusList();
      else this.input.focus();
    } else if (k === "down" || (plain && k === "j")) move(i + 1);
    else if (k === "up" || (plain && k === "k")) move(i - 1);
    else if (k === "enter" && !this.inputFocused) this.focusAgent(row);
    else if ((plain && k === "s") || (cmd && k === "s")) this.cycleSort();
    else if ((plain && k === "g") || (cmd && k === "g")) this.toggleGroup();
    else if ((plain && k === "p") || (cmd && k === "u")) this.togglePin(row);
    else if ((plain && k === "o") || (cmd && k === "o")) this.peek(row);
    else if ((plain && k === "c") || (cmd && k === "i")) this.copySession(row, cx);
    else if (plain && (k === "/" || k === "f")) this.input.focus();
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // Index of the j-th agent among the list's children (group headers count).
  itemIndex(list, j) {
    if (!this.grouped) return j;
    let heads = 0;
    let prev = null;
    for (let n = 0; n <= j; n++) {
      const s = list[n].agent.space_name;
      if (s !== prev) { heads++; prev = s; }
    }
    return j + heads;
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const all = this.rows();
    const list = this.visible();
    const sel = this.selected(list);
    const sum = summary(all);

    const bits = [`${sum.agents} ${sum.agents === 1 ? "agent" : "agents"}`];
    const counts = h_flex().gap(10).items_center().text_size(12)
      .child(div().text_color(t.muted).child(bits[0]))
      .children(["working", "blocked", "done"].map((s) =>
        h_flex().gap(5).items_center()
          .child(div().size(7).rounded(4).bg(t[s]))
          .child(div().text_color(sum[s] ? t.foreground : t.dim).child(`${sum[s]} ${s}`))))
      .child(div().text_color(t.muted).child(sum.sessions ? `${fmtTokens(sum.context)} in context` : ""));

    const head = h_flex().items_center().gap(12)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Agents"))
      .child(counts)
      .child(div().flex_1())
      .child(div().id("ag-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const chip = (id, label, on, onClick) => div().id(id).h(26).px(8).flex_none().rounded(6).cursor_pointer()
      .flex().items_center().text_size(12).text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(label);

    const search = h_flex().gap(8).items_center()
      .child(h_flex().h(32).flex_1().px(10).gap(8).items_center().rounded(8).border_1()
        .border_color(this.inputFocused ? t.accent : t.input).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
        .when(!this.inputFocused, (el) => el.child(div().text_size(11).text_color(t.dim).child("/"))))
      .child(chip("ag-sort", `Sort: ${SORT_LABEL[this.sort]}`, false, () => this.cycleSort()).tooltip("Cycle sort (s, ⌘S)"))
      .child(chip("ag-group", "Group by project", this.grouped, () => this.toggleGroup()).tooltip("Toggle grouping (g, ⌘G)"));

    const columns = h_flex().h(20).flex_none().px(10).gap(8).items_center().text_size(11).text_color(t.muted)
      .child(div().w(COL.status).child("Status"))
      .child(div().flex_1().min_w(0).child(this.grouped ? "Tab" : "Project · tab"))
      .child(div().w(COL.program).child("Program"))
      .child(div().w(COL.model).child("Model"))
      .child(div().w(COL.since).child("For"))
      .child(div().w(COL.context).child("Context"))
      .child(div().w(COL.files).child("Files"))
      .child(div().w(COL.active).child("Active"))
      .child(div().w(COL.pin));

    let body;
    if (!all.length) {
      body = this.notice(t, "No agents running");
    } else if (!list.length) {
      body = this.notice(t, "No agent matches the filter");
    } else {
      const items = [];
      let prev = null;
      for (const r of list) {
        if (this.grouped && r.agent.space_name !== prev) {
          prev = r.agent.space_name;
          const n = list.filter((x) => x.agent.space_name === prev).length;
          items.push(h_flex().id(`ag-h-${items.length}`).h(26).flex_none().px(10).pt(8).gap(6).items_center().text_size(11)
            .child(div().text_color(t.muted).child(prev || "(unnamed)"))
            .child(div().text_color(t.dim).child(String(n))));
        }
        items.push(this.row(t, r, r === sel));
      }
      body = v_flex().id("ag-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(items);
    }

    return v_flex().id("agents").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(head)
      .child(search)
      .child(v_flex().flex_1().min_h(0).gap(2).child(columns).child(body))
      .child(this.footer(t, sel));
  }

  notice(t, text) {
    return v_flex().flex_1().items_center().justify_center().text_size(12.5).text_color(t.dim).child(text);
  }

  // A dash with a reason. Never a made-up number.
  dash(t, id, why) {
    return div().id(id).text_color(t.dim).child("—").when(Boolean(why), (el) => el.tooltip(why));
  }

  contextCell(t, r, on) {
    const id = `ag-ctx-${r.agent.address}`;
    if (!r.claude && !r.codex) return div().w(COL.context).child(this.dash(t, id, "No session data for this program"));
    const info = r.info;
    if (!info || info.unmapped || !info.session) return div().w(COL.context).child(this.dash(t, id, r.codex ? "No Codex session file found for this folder yet" : UNMAPPED));
    if (r.context == null) return div().w(COL.context).child(this.dash(t, id, "No reply in this session yet"));
    const color = { normal: t.dim, elevated: t.muted, warning: t.blocked, critical: t.ansi1 }[info.level] ?? t.dim;
    const est = info.window?.inferred ? "≈" : "";
    const win = info.window ? `${fmtTokens(info.window.size)} window${est ? " (inferred)" : ""}` : "";
    return h_flex().id(id).w(COL.context).gap(6).items_center()
      .tooltip(`${r.context.toLocaleString("en-US")} tokens in context · ${win}`)
      .child(div().w(BAR_W).h(4).flex_none().rounded(2).bg(on ? t.input : t.border)
        .child(div().h_full().rounded(2).bg(info.level === "normal" ? t.muted : color).w(Math.max(1, Math.round((BAR_W * info.pct) / 100)))))
      .child(div().text_size(12).text_color(info.level === "normal" ? t.muted : color).truncate()
        .child(`${fmtTokens(r.context)} ${est}${info.pct}%`));
  }

  filesCell(t, r) {
    const id = `ag-files-${r.agent.address}`;
    if (!r.claude) return div().w(COL.files).child(this.dash(t, id, r.codex ? "Edits are tracked for Claude sessions only" : "No session data for this program"));
    if (!r.info?.session) return div().w(COL.files).child(this.dash(t, id, UNMAPPED));
    if (!r.edits) return div().w(COL.files).child(this.dash(t, id, r.editsKnown ? "No edit log for this session yet" : null));
    const last = r.edits.last;
    return div().id(id).w(COL.files).text_size(12).text_color(r.edits.count ? t.foreground : t.dim)
      .child(String(r.edits.count))
      .when(Boolean(last), (el) => el.tooltip(`Last edited: ${last.file}${last.ts ? ` (${ago(last.ts)} ago)` : ""} · counted from the last 500 edits`));
  }

  row(t, r, on) {
    const a = r.agent;
    const place = placeOf(a);
    return h_flex().id(`ag-${a.address}`).h(30).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((e, cx) => {
        if (this.selKey === a.address && e?.click_count >= 2) return this.focusAgent(r);
        this.selKey = a.address;
        cx.notify();
      })
      .child(h_flex().w(COL.status).gap(6).items_center()
        .child(div().size(7).flex_none().rounded(4).bg(t[a.status] ?? t.unknown))
        .child(div().text_size(12).text_color(a.status === "idle" ? t.muted : t.foreground).child(a.status)))
      .child(h_flex().flex_1().min_w(0).gap(4).items_center().id(`ag-pl-${a.address}`).tooltip(a.title || place)
        // Grouped: the header already names the project.
        .when(!this.grouped, (el) => el
          .child(div().flex_none().max_w(110).truncate().text_color(t.foreground).child(a.space_name || "?"))
          .child(div().flex_none().text_color(t.dim).child("·")))
        .child(div().flex_1().min_w(0).truncate().text_color(this.grouped ? t.foreground : t.muted).child(place)))
      .child(div().w(COL.program).truncate().text_size(12).text_color(t.muted).child(a.program?.name || a.app || "?"))
      .child(r.model
        ? div().w(COL.model).truncate().text_size(12).text_color(t.muted).child(r.model)
        : div().w(COL.model).text_size(12).text_color(t.dim).child(r.claude ? "—" : ""))
      .child(div().w(COL.since).text_size(12).text_color(a.status === "blocked" ? t.blocked : t.muted)
        .child(a.since ? ago(a.since) : "—"))
      .child(this.contextCell(t, r, on))
      .child(this.filesCell(t, r))
      .child(div().w(COL.active).text_size(12).text_color(t.dim).child(r.activity ? ago(r.activity) : "—"))
      .child(div().w(COL.pin).flex_none().when(a.pinned, (el) =>
        el.id(`ag-pin-${a.address}`).tooltip("Pinned").child(svg("mods/workspace-chrome/pin.svg").size(12).text_color(t.muted))));
  }

  button(t, id, label, hint, onClick) {
    return h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(cx); cx.notify(); })
      .child(label)
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
  }

  footer(t, sel) {
    const bar = h_flex().h(36).flex_none().pt(8).gap(2).items_center().border_t(1).border_color(t.border);
    const msg = div().flex_1().min_w(0).truncate().px(6).text_size(11.5)
      .text_color(this.msg?.level === "error" ? t.ansi1 : t.dim)
      .child(this.msg?.text ?? (checking() ? "Session data loads in the app" : !this.loaded ? "Reading sessions…" : ""));
    if (!sel) return bar.child(msg);
    const k = (plain, cmd) => (this.inputFocused ? cmd : plain);
    return bar
      .child(this.button(t, "ag-go", "Focus", "↵", () => this.focusAgent(sel)))
      .child(this.button(t, "ag-pin", sel.agent.pinned ? "Unpin" : "Pin", k("p", "⌘U"), () => this.togglePin(sel)))
      .child(this.button(t, "ag-peek", "Peek", k("o", "⌘O"), () => this.peek(sel)))
      .when(Boolean(sel.info?.session), (el) =>
        el.child(this.button(t, "ag-copy", "Copy session id", k("c", "⌘I"), (cx) => this.copySession(sel, cx))))
      .child(msg)
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.inputFocused ? "Tab: list" : "/ filter · s sort · g group"));
  }
}

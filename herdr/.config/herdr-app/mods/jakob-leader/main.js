// Leader menu (which-key): one letter runs an action from leader.json, "?" shows
// every key binding from keys() in a filterable list. Opened as a dialog with
// `mod.open {name: "jakob-leader"}` (meant for cmd-k).
// leader.json is read on every open, so edits apply the next time it opens.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { keys, commands, run, theme, props, closeOverlay, readTextFile, appHome, checking } from "herdr";
import {
  parseConfig, itemFor, guardOpen, shortcutFor, prettyKeys, bindingRows, filterRows, LIST_KEY,
} from "./model.js";

const ROW_H = 24;
const HEAD_H = 24;

export default class Leader extends View {
  init(_props, cx) {
    // Ignore keys right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.mode = "grid"; // "grid" | "list"
    this.listAt = 0;
    this.filter = "";
    this.done = false;
    this.config = null; // { groups, warnings, error }
    this.showAllWarnings = false;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter key bindings…" });
    this.input.on("change", (_e, cx) => {
      const v = this.input.value();
      // "?" into an empty filter goes back to the menu, like it came in.
      // Right after switching, it is the switching keystroke itself landing in the field.
      if (v === LIST_KEY) {
        this.input.set_value("");
        this.filter = "";
        if (Date.now() - this.listAt > 250) this.back(cx);
        else cx.notify();
        return;
      }
      this.filter = v;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.handle.focus();
    cx.timer.after(600, () => { if (this.mode === "grid") this.handle.focus(); });
    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
    });
  }

  async load() {
    const path = `${appHome()}/mods/jakob-leader/leader.json`;
    let text = null;
    try {
      text = await readTextFile(path);
    } catch (e) {
      this.config = { groups: [], warnings: [], error: `leader.json: ${e?.message ?? e}` };
      return;
    }
    let known;
    try { known = new Set(commands().map((c) => c.name)); } catch { known = undefined; }
    this.config = parseConfig(text, known);
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  fire(item) {
    if (this.done || !item) return;
    this.done = true;
    // Close first: an action may open its own overlay.
    this.close();
    if (checking()) return;
    if (item.args) run(item.action, item.args);
    else run(item.action);
  }

  showList(cx) {
    this.mode = "list";
    this.listAt = Date.now();
    this.input.focus();
    cx.notify();
  }

  back(cx) {
    this.mode = "grid";
    this.input.blur();
    this.handle.focus();
    cx.notify();
  }

  key(e, cx) {
    const k = e.key;
    const m = e.modifiers ?? {};
    if (k === "escape") {
      if (this.mode === "list") this.back(cx);
      else this.close();
      cx.stop_propagation();
      return;
    }
    if (this.mode === "list") return; // the filter input takes typing
    if (m.platform || m.control || m.alt || m.function) return;
    const ch = e.key_char ?? (k.length === 1 ? k : null);
    if (!ch || [...ch].length !== 1) return;
    cx.stop_propagation();
    if (!guardOpen(this.openedAt, Date.now())) return;
    if (ch === LIST_KEY) { this.showList(cx); return; }
    const item = itemFor(this.config?.groups ?? [], ch);
    if (item) this.fire(item);
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const body = this.mode === "list" ? this.renderList(t) : this.renderGrid(t);
    const hint = this.mode === "list" ? "Esc back   ? menu" : "letter run   ? all keys   Esc close";
    return v_flex()
      .id("jakob-leader")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .child(body)
      .child(h_flex().h(28).flex_none().px(12).gap(12).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(this.mode === "list" ? "All key bindings" : "mods/jakob-leader/leader.json"))
        .child(div().flex_none().child(hint)));
  }

  renderGrid(t) {
    const cfg = this.config;
    const head = h_flex().h(40).flex_none().px(14).items_center().gap(8).border_b(1).border_color(t.border)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Leader"))
      .child(div().text_size(12).text_color(t.dim).child("press a key"))
      .child(div().flex_1())
      .child(div().id("jl-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    if (!cfg) return v_flex().flex_1().min_h(0).child(head).child(div().px(14).py(10).text_color(t.dim).child("Loading…"));

    let bindings = [];
    try { bindings = keys(); } catch {}

    const item = (it) => {
      const sc = shortcutFor(bindings, it);
      return h_flex().id(`jl-${it.key}`).h(ROW_H).flex_none().px(6).gap(8).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.fire(it))
        .child(div().w(16).flex_none().text_color(t.accent).font_semibold().child(it.key))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(it.label))
        .when(Boolean(sc), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(prettyKeys(sc))));
    };
    const group = (g) => v_flex().flex_none()
      .child(div().h(HEAD_H).flex_none().px(6).pt(7).text_size(11).text_color(t.muted).child(g.title))
      .children(g.items.map(item));

    // Two columns, balanced by row count, groups kept in order.
    const groups = cfg.groups.filter((g) => g.items.length);
    const weight = (g) => g.items.length + 1;
    const total = groups.reduce((n, g) => n + weight(g), 0);
    const left = [], right = [];
    let acc = 0;
    for (const g of groups) {
      if (acc < total / 2 && (acc + weight(g) <= total / 2 + 1 || !left.length)) { left.push(g); acc += weight(g); }
      else right.push(g);
    }

    const notes = [];
    if (cfg.error) notes.push({ text: cfg.error, color: t.ansi1 });
    const ws = cfg.warnings;
    if (ws.length) {
      const more = ws.length > 1 ? `  (+${ws.length - 1} more)` : "";
      notes.push({ text: `Warning: ${ws[0]}${more}`, color: t.ansi3, all: ws });
    }

    return v_flex().flex_1().min_h(0)
      .child(head)
      .children(notes.map((n, i) => h_flex().id(`jl-note-${i}`).flex_none().px(14).py(5).gap(8).border_b(1).border_color(t.border)
        .text_size(11.5).text_color(n.color)
        .when(Boolean(n.all && n.all.length > 1), (el) => el.cursor_pointer().on_click((_e, cx) => { this.showAllWarnings = !this.showAllWarnings; cx.notify(); }))
        .child(v_flex().flex_1().min_w(0)
          .children(this.showAllWarnings && n.all ? n.all.map((w) => div().truncate().child(w)) : [div().truncate().child(n.text)]))))
      .child(h_flex().id("jl-grid").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(6).gap(12).items_start()
        .child(v_flex().flex_1().min_w(0).children(left.map(group)))
        .child(v_flex().flex_1().min_w(0).children(right.map(group))));
  }

  renderList(t) {
    let bindings = [];
    try { bindings = keys(); } catch {}
    const all = bindingRows(bindings);
    const rows = filterRows(all, this.filter);
    const search = h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(svg("mods/workspace-chrome/search.svg").size(14).text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.filter ? `${rows.length} of ${all.length}` : String(all.length)));
    const columns = h_flex().h(22).flex_none().px(14).gap(8).items_center().text_size(11).text_color(t.muted)
      .child(div().w(84).flex_none().child("Section"))
      .child(div().w(92).flex_none().child("Keys"))
      .child(div().flex_1().child("Action"));
    const row = (r, i) => h_flex().id(`jl-k-${i}`).h(ROW_H).flex_none().mx(4).px(10).gap(8).items_center().rounded(5)
      .hover((s) => s.bg(t.hover))
      .child(div().w(84).flex_none().truncate().text_size(11.5).text_color(t.dim).child(r.section))
      .child(div().w(92).flex_none().truncate().text_color(t.accent).child(r.pretty))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.action));
    const list = rows.length
      ? v_flex().id("jl-list").flex_1().min_h(0).track_scroll(this.scroll).overflow_y_scrollbar().pb(4).children(rows.map(row))
      : div().px(14).py(10).text_color(t.dim).child("No matching key binding.");
    return v_flex().flex_1().min_h(0).child(search).child(columns).child(list);
  }
}

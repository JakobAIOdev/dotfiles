// Send to Claude: take the last command and its output from the focused terminal, show it
// redacted, and send it (with an optional note) to a Claude session in the same project or to
// a new Claude tab. Nothing leaves without Enter; the preview is exactly what gets sent.
// Opened with `mod.open {name: "jakob-send"}`.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, hc, run, agents, focused, theme, props, closeOverlay, home, checking, settings } from "herdr";
import { lastBlock, clean, redact, clip, message } from "./model.js";

const ARM_MS = 700;
const SCOPES = ["command", 50, 120, 300]; // last command block, or the last N lines

export default class Send extends View {
  init(_props, cx) {
    // Ignore Enter right after opening: typing into a terminal must not trigger an action.
    this.openedAt = Date.now();
    this.source = null; // terminal address
    this.cwd = null;
    this.root = null;
    this.raw = "";
    this.scope = 0;
    this.targets = []; // [{ kind: "new" } | { kind: "agent", agent, cwd, same }]
    this.at = 0;
    this.error = null;
    this.msg = null;
    this.loaded = false;
    this.busy = false;

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Add a question (optional), e.g. why does this fail?" });
    this.inputFocused = true;
    this.input.on("submit", (_e, cx) => this.send(cx));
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
    this.source = f?.terminal ?? null;
    const self = agents().find((a) => a.address === this.source);
    if (!this.source) { this.error = "Focus the terminal with the output first."; this.loaded = true; return; }
    if (self) { this.error = `The focused pane is an agent (${self.program ?? self.app}). Focus the shell with the output.`; this.loaded = true; return; }
    cx.spawn(async (cx) => {
      try {
        const [read, get] = await Promise.all([
          hc(["read", this.source, "--lines", "400", "--json"]),
          hc(["get", this.source, "--json"]),
        ]);
        this.raw = JSON.parse(read.stdout)?.text ?? "";
        const g = JSON.parse(get.stdout);
        this.cwd = g?.foreground?.cwd ?? g?.cwd ?? f?.cwd ?? null;
        if (this.cwd) {
          const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: this.cwd, timeout: 3000 }).catch(() => null);
          this.root = r?.code === 0 ? r.stdout.trim() : this.cwd;
        }
        await this.loadTargets();
      } catch (e) {
        this.error = `Could not read the terminal: ${e?.message ?? e}`;
      } finally {
        this.loaded = true;
        cx.notify();
      }
    });
  }

  async loadTargets() {
    const claude = agents().filter((a) => /claude/i.test(`${a.app ?? ""} ${a.program ?? ""}`));
    const rows = await Promise.all(claude.map(async (a) => {
      let cwd = null;
      try { const g = JSON.parse((await hc(["get", a.address, "--json"])).stdout); cwd = g?.foreground?.cwd ?? g?.cwd ?? null; } catch { /* unknown */ }
      const same = Boolean(cwd && this.root && (cwd === this.root || cwd.startsWith(this.root + "/")));
      return { kind: "agent", agent: a, cwd, same };
    }));
    rows.sort((x, y) => Number(y.same) - Number(x.same) || Number(x.agent.status === "working") - Number(y.agent.status === "working"));
    this.targets = [{ kind: "new" }, ...rows];
    this.at = 0;
  }

  // What will be sent, exactly as previewed.
  payload() {
    const s = SCOPES[this.scope];
    let text, command = null, exact = false;
    if (s === "command") ({ text, command, exact } = lastBlock(this.raw));
    else text = clean(this.raw).split("\n").filter((l, i, a) => i < a.length - 1 || l.trim()).slice(-s).join("\n").trim();
    const red = redact(text);
    const cl = clip(red.text);
    return { text: cl.text, command, exact, redacted: red.count, clipped: cl.clipped, lines: cl.text ? cl.text.split("\n").length : 0 };
  }

  send(cx) {
    if (Date.now() - this.openedAt < ARM_MS || this.busy || !this.loaded || this.error) return;
    const p = this.payload();
    if (!p.text) { this.say("Nothing to send: the terminal is empty.", "error"); cx.notify(); return; }
    const target = this.targets[this.at];
    const text = message({ output: p.text, cwd: (this.cwd ?? "?").replace(home(), "~"), command: p.command, note: this.input.value() });
    if (!target || target.kind === "new") {
      run("tab.new", { argv: ["claude"], name: "claude · output", task: text, ...(this.cwd ? { folder: this.cwd } : {}) });
      this.close();
      return;
    }
    if (target.agent.status === "working") { this.say("That session is working; pick an idle one or a new tab.", "error"); cx.notify(); return; }
    this.busy = true;
    this.say("Sending…");
    cx.spawn(async (cx) => {
      try {
        // `hc send` waits for a person's unfinished draft and refuses blocked prompts.
        const r = await hc(["send", "--if", "idle", target.agent.address, text]);
        if (r.code === 0) {
          run("agent.focus", { terminal: target.agent.address });
          this.close();
          return;
        }
        this.say((r.stderr || r.stdout || "send refused").trim().split("\n")[0], "error");
      } catch (e) {
        this.say(String(e?.message ?? e), "error");
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  say(text, level = "info") {
    this.msg = { text, level };
  }

  key(e, cx) {
    const m = e.modifiers ?? {};
    const n = this.targets.length;
    if (e.key === "escape") { this.close(); cx.stop_propagation(); return; }
    if (e.key === "down" && n) this.at = Math.min(n - 1, this.at + 1);
    else if (e.key === "up" && n) this.at = Math.max(0, this.at - 1);
    else if ((e.key === "right" && m.platform) || (e.key === "]" && m.platform)) this.scope = Math.min(SCOPES.length - 1, this.scope + 1);
    else if ((e.key === "left" && m.platform) || (e.key === "[" && m.platform)) this.scope = Math.max(0, this.scope - 1);
    else if (e.key === "enter" && !this.inputFocused) this.send(cx);
    else return;
    this.msg = null;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- view -------------------------------------------------------------

  render() {
    const t = theme();
    const short = (p) => (p ?? "").replace(home(), "~");
    const head = h_flex().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Send to Claude"))
      .child(div().text_size(12).text_color(t.dim).truncate().child(this.cwd ? short(this.cwd) : ""))
      .child(div().flex_1())
      .child(div().id("sd-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc"));

    const root = v_flex().id("send").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground).child(head);

    if (this.error || !this.loaded) {
      return root.child(v_flex().flex_1().items_center().justify_center().text_size(12.5)
        .text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? (checking() ? "Loads in the app" : "Reading terminal…")));
    }

    const p = this.payload();
    const scope = SCOPES[this.scope];
    const scopeLabel = scope === "command" ? (p.exact ? `last command${p.command ? `: ${p.command}` : ""}` : "last 120 lines (no prompt found)") : `last ${scope} lines`;
    const meta = h_flex().gap(10).items_center().text_size(11.5)
      .child(div().text_color(t.muted).truncate().flex_1().min_w(0).child(scopeLabel))
      .child(div().text_color(t.dim).child(`${p.lines} lines`))
      .when(p.redacted > 0, (el) => el.child(div().text_color(t.ansi3).child(`${p.redacted} redacted`)))
      .when(p.clipped, (el) => el.child(div().text_color(t.dim).child("clipped to 12k chars")))
      .child(div().text_color(t.dim).child("⌘← ⌘→ range"));

    const tail = p.text.split("\n").slice(-200);
    const preview = v_flex().id("sd-preview").flex_1().min_h(0).p(8).rounded(8).bg(t.background).border_1().border_color(t.border)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .font_family(settings()?.font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .children(tail.map((l, i) => div().id(`sd-l-${i}`).whitespace_nowrap().truncate()
        .text_color(/REDACTED|\*\*\*@/.test(l) ? t.ansi3 : /error|fail|panic|exception|✘|✗/i.test(l) ? t.ansi1 : t.muted).child(l || " ")));
    if (!this.scrolled) { this.scrolled = true; this.scroll.scroll_to_item(Math.max(0, tail.length - 1)); }

    const note = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1()
      .border_color(this.inputFocused ? t.accent : t.input).bg(t.background)
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    const targets = v_flex().flex_none().gap(2).max_h(150).id("sd-targets").overflow_y_scrollbar()
      .children(this.targets.map((r, i) => {
        const on = i === this.at;
        const row = h_flex().id(`sd-t-${i}`).h(28).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
          .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { this.at = i; this.input.focus(); cx.notify(); });
        if (r.kind === "new") {
          return row.child(div().text_color(t.accent).child("+")).child(div().flex_1().child("New Claude tab in this folder"))
            .child(div().text_size(11).text_color(t.dim).child("safest: does not interrupt a session"));
        }
        const a = r.agent;
        const busy = a.status === "working";
        const color = { working: t.working, blocked: t.blocked, done: t.done }[a.status] ?? t.dim;
        return row.child(div().size(7).rounded_full().bg(color))
          .child(div().w(70).flex_none().text_size(12).text_color(t.muted).child(a.status ?? "idle"))
          .child(div().flex_1().min_w(0).truncate().text_color(busy ? t.dim : t.foreground).child(`${a.space_name} · ${a.tab_name ?? a.title ?? a.address}`))
          .child(div().flex_none().text_size(11).text_color(r.same ? t.accent : t.dim).child(r.same ? "same project" : short(r.cwd)));
      }));

    const footer = h_flex().h(30).flex_none().gap(10).items_center().border_t(1).border_color(t.border).pt(6).text_size(11.5)
      .child(div().flex_1().min_w(0).truncate().text_color(this.msg?.level === "error" ? t.ansi1 : t.dim)
        .child(this.msg?.text ?? "Review the preview: it is sent exactly as shown."))
      .child(div().text_color(t.dim).child("↑↓ target"))
      .child(div().id("sd-send").px(8).h(24).flex().items_center().rounded(6).cursor_pointer().text_color(t.foreground)
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.openedAt = 0; this.send(cx); }).child("Send ↵"));

    return root.child(meta).child(preview).child(note).child(targets).child(footer);
  }
}

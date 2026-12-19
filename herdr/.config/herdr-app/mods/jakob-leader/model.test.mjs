// node --test mods/jakob-leader/model.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseConfig, itemFor, guardOpen, shortcutFor, bindingMatches, prettyKeys, actionText, bindingRows, filterRows,
} from "./model.js";

const KEYS = [
  { section: "global", keys: "cmd-shift-a", action: "jakob-bar.attention" },
  { section: "global", keys: "cmd-alt-p", action: "mod.open:jakob-ports" },
  { section: "global", keys: "cmd-,", action: "app.settings" },
  { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
  { section: "terminal", keys: "alt-left", action: "send:\u001bb" },
  { section: "global", keys: "ctrl-shift-r", action: { command: "layout.resize", args: { px: 240, id: "sidebar" } } },
];

test("shipped leader.json is valid and complete", () => {
  const text = readFileSync(new URL("./leader.json", import.meta.url), "utf8");
  const known = new Set(["mod.open", "app.settings"]);
  const c = parseConfig(text, known);
  assert.equal(c.error, null);
  assert.deepEqual(c.warnings, []);
  assert.deepEqual(c.groups.map((g) => g.title), ["Agents", "Project", "Services", "View"]);
  const letters = c.groups.flatMap((g) => g.items.map((i) => i.key)).join("");
  assert.equal(letters, "acxdwhnorgipkzmts");
});

test("parse errors fail soft", () => {
  assert.match(parseConfig(null).error, /not found/);
  assert.match(parseConfig("{ nope").error, /leader\.json/);
  assert.match(parseConfig("[]").error, /groups/);
});

test("duplicates, unknown fields and bad items warn", () => {
  const c = parseConfig(JSON.stringify({
    groups: [
      { title: "A", color: "red", items: [
        { key: "a", label: "One", action: "x.one", extra: 1 },
        { key: "A", label: "Two", action: "x.two" },
        { key: "ab", action: "x.three" },
        { key: "?", action: "x.four" },
        { key: "b" },
        { key: "c", action: "x.c", args: [1] },
        { key: "d", action: "tab.bogus" },
      ] },
      { title: "B", items: "no" },
    ],
    version: 2,
  }), new Set(["tab.new"]));
  assert.equal(c.error, null);
  assert.deepEqual(c.groups[0].items.map((i) => i.key), ["a", "d"]);
  const w = c.warnings.join("\n");
  for (const re of [/top level/, /unknown field "color"/, /unknown field "extra"/, /duplicate key "A"/, /one character/, /reserved/, /missing "action"/, /"args" must be an object/, /unknown command "tab.bogus"/, /"items" must be an array/]) {
    assert.match(w, re);
  }
});

test("itemFor is case-insensitive and single-char", () => {
  const { groups } = parseConfig(JSON.stringify({ groups: [{ title: "G", items: [{ key: "k", action: "a.b" }] }] }));
  assert.equal(itemFor(groups, "K").action, "a.b");
  assert.equal(itemFor(groups, "q"), null);
  assert.equal(itemFor(groups, "kk"), null);
});

test("guard ignores keys for 700 ms", () => {
  assert.equal(guardOpen(1000, 1699), false);
  assert.equal(guardOpen(1000, 1700), true);
});

test("shortcut lookup matches name, name:value and object actions", () => {
  assert.equal(shortcutFor(KEYS, { action: "jakob-bar.attention", args: null }), "cmd-shift-a");
  assert.equal(shortcutFor(KEYS, { action: "mod.open", args: { name: "jakob-ports" } }), "cmd-alt-p");
  assert.equal(shortcutFor(KEYS, { action: "mod.open", args: { name: "jakob-docker" } }), null);
  assert.equal(shortcutFor(KEYS, { action: "app.settings", args: null }), "cmd-,");
  assert.equal(shortcutFor(KEYS, { action: "app.settings", args: { section: "look" } }), null);
  assert.equal(bindingMatches(KEYS[5].action, { action: "layout.resize", args: { id: "sidebar", px: 240 } }), true);
  assert.equal(bindingMatches("mod.open:x", { action: "mod.open", args: null }), false);
});

test("pretty keys", () => {
  assert.equal(prettyKeys("cmd-alt-shift-h"), "⌥⇧⌘H");
  assert.equal(prettyKeys("ctrl-shift-tab"), "⌃⇧⇥");
  assert.equal(prettyKeys("cmd--"), "⌘-");
  assert.equal(prettyKeys("cmd-+"), "⌘+");
  assert.equal(prettyKeys("cmd-shift-]"), "⇧⌘]");
  assert.equal(prettyKeys("cmd-shift-enter"), "⇧⌘↵");
  assert.equal(prettyKeys("cmd-alt-left"), "⌥⌘←");
  assert.equal(prettyKeys("shift-f2"), "⇧F2");
  assert.equal(prettyKeys("f2"), "F2");
  assert.equal(prettyKeys("cmd-,"), "⌘,");
  assert.equal(prettyKeys("ctrl-b c"), "⌃B C");
  assert.equal(prettyKeys("hyper-x"), "hyper-x");
});

test("rows and filter", () => {
  assert.equal(actionText("send:\u0001"), 'send "\\u0001"');
  assert.equal(actionText({ command: "layout.resize", args: { px: 1 } }), 'layout.resize {"px":1}');
  const rows = bindingRows(KEYS);
  assert.equal(rows[0].section, "global");
  assert.equal(rows.at(-1).section, "terminal");
  assert.deepEqual(filterRows(rows, "terminal copy").map((r) => r.keys), ["cmd-c"]);
  assert.deepEqual(filterRows(rows, "⌥⌘").map((r) => r.keys), ["cmd-alt-p"]);
  assert.deepEqual(filterRows(rows, "PORTS").map((r) => r.keys), ["cmd-alt-p"]);
  assert.equal(filterRows(rows, "  ").length, rows.length);
});

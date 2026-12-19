// Pure logic for the leader overlay: config validation, shortcut lookup,
// key pretty-printing and the key-binding filter. No herdr imports, so it
// runs under node for tests (model.test.mjs).

export const GUARD_MS = 700;
export const LIST_KEY = "?";

const TOP_FIELDS = new Set(["groups"]);
const GROUP_FIELDS = new Set(["title", "items"]);
const ITEM_FIELDS = new Set(["key", "label", "action", "args"]);
// App command namespaces: an action under one of these must be a known command.
const APP_NAMESPACES = new Set(["space", "tab", "pane", "terminal", "agent", "layout", "mod", "app", "overlay", "window"]);

/**
 * Parses and validates leader.json text.
 * Returns { groups: [{ title, items: [{ key, label, action, args }] }], warnings: string[], error: string | null }.
 * Broken items are dropped with a warning; a broken file gives an error and no groups.
 * `known`: optional Set of app command names (from commands()) to check app actions against.
 */
export function parseConfig(text, known) {
  const warnings = [];
  if (text == null) return { groups: [], warnings, error: "leader.json not found" };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { groups: [], warnings, error: `leader.json: ${e?.message ?? e}` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.groups)) {
    return { groups: [], warnings, error: "leader.json: expected { \"groups\": [...] }" };
  }
  for (const f of Object.keys(raw)) if (!TOP_FIELDS.has(f)) warnings.push(`unknown field "${f}" at top level`);

  const seen = new Map(); // key -> label of its first use
  const groups = [];
  raw.groups.forEach((g, gi) => {
    const where = `group ${gi + 1}`;
    if (!g || typeof g !== "object" || Array.isArray(g)) { warnings.push(`${where}: not an object`); return; }
    for (const f of Object.keys(g)) if (!GROUP_FIELDS.has(f)) warnings.push(`${where}: unknown field "${f}"`);
    const title = typeof g.title === "string" && g.title.trim() ? g.title.trim() : `Group ${gi + 1}`;
    if (!Array.isArray(g.items)) { warnings.push(`${title}: "items" must be an array`); return; }
    const items = [];
    g.items.forEach((it, ii) => {
      const at = `${title} #${ii + 1}`;
      if (!it || typeof it !== "object" || Array.isArray(it)) { warnings.push(`${at}: not an object`); return; }
      for (const f of Object.keys(it)) if (!ITEM_FIELDS.has(f)) warnings.push(`${at}: unknown field "${f}"`);
      const key = typeof it.key === "string" ? it.key : "";
      if ([...key].length !== 1 || /\s/.test(key)) { warnings.push(`${at}: "key" must be one character`); return; }
      if (key === LIST_KEY) { warnings.push(`${at}: "${LIST_KEY}" is reserved for the key list`); return; }
      if (typeof it.action !== "string" || !it.action.trim()) { warnings.push(`${at}: missing "action"`); return; }
      if (it.args !== undefined && (!it.args || typeof it.args !== "object" || Array.isArray(it.args))) {
        warnings.push(`${at}: "args" must be an object`);
        return;
      }
      const action = it.action.trim();
      const label = typeof it.label === "string" && it.label.trim() ? it.label.trim() : action;
      const k = key.toLowerCase();
      if (seen.has(k)) { warnings.push(`duplicate key "${key}": "${label}" ignored, "${seen.get(k)}" keeps it`); return; }
      if (known && known.size && !action.includes(":")) {
        const ns = action.split(".")[0];
        if (APP_NAMESPACES.has(ns) && !known.has(action)) warnings.push(`${at}: unknown command "${action}"`);
      }
      seen.set(k, label);
      items.push({ key: k, label, action, args: it.args ?? null });
    });
    groups.push({ title, items });
  });
  return { groups, warnings, error: null };
}

/** The item a typed character selects, or null. */
export function itemFor(groups, ch) {
  if (typeof ch !== "string" || [...ch].length !== 1) return null;
  const k = ch.toLowerCase();
  for (const g of groups) for (const it of g.items) if (it.key === k) return it;
  return null;
}

/** Whether a key press may run an action: guards against typing that was meant for a terminal. */
export function guardOpen(openedAt, now) {
  return now - openedAt >= GUARD_MS;
}

function sameArgs(a, b) {
  return JSON.stringify(sortKeys(a ?? {})) === JSON.stringify(sortKeys(b ?? {}));
}

function sortKeys(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
}

/** Whether a keys() action (string, or a {command, args} object) runs this item's action. */
export function bindingMatches(binding, item) {
  if (binding && typeof binding === "object") {
    return binding.command === item.action && sameArgs(binding.args, item.args);
  }
  if (typeof binding !== "string") return false;
  const i = binding.indexOf(":");
  const name = i < 0 ? binding : binding.slice(0, i);
  if (name !== item.action) return false;
  const args = item.args ?? {};
  const names = Object.keys(args);
  if (i < 0) return names.length === 0;
  // "name:value" fills the command's first argument; match a single-argument item.
  return names.length === 1 && String(args[names[0]]) === binding.slice(i + 1);
}

const SECTION_RANK = (s) => (s === "global" ? 0 : s.startsWith("layout:") ? 1 : 2);

/** The raw keys of the binding that runs this item (global first), or null. */
export function shortcutFor(bindings, item) {
  const hits = (bindings ?? []).filter((b) => bindingMatches(b.action, item));
  hits.sort((a, b) => SECTION_RANK(a.section) - SECTION_RANK(b.section));
  return hits[0]?.keys ?? null;
}

const MODS = { ctrl: "⌃", control: "⌃", alt: "⌥", option: "⌥", shift: "⇧", cmd: "⌘", super: "⌘", platform: "⌘", secondary: "⌘", fn: "fn" };
const ORDER = ["⌃", "⌥", "⇧", "⌘", "fn"];
const NAMED = {
  enter: "↵", return: "↵", escape: "Esc", esc: "Esc", tab: "⇥", space: "Space", backspace: "⌫", delete: "⌦",
  left: "←", right: "→", up: "↑", down: "↓", pageup: "PgUp", pagedown: "PgDn", home: "Home", end: "End",
};

/** keys.json syntax to macOS symbols: "cmd-alt-shift-h" -> "⌥⇧⌘H", "cmd--" -> "⌘-", chords joined by a space. */
export function prettyKeys(keys) {
  return String(keys ?? "").trim().split(/\s+/).filter(Boolean).map(prettyStroke).join(" ");
}

function prettyStroke(stroke) {
  const parts = stroke.split("-");
  let key;
  // A trailing "-" is the minus key: "cmd--" splits into ["cmd", "", ""].
  if (stroke.endsWith("-") && parts.length >= 2 && parts[parts.length - 1] === "") {
    parts.splice(parts.length - 2, 2);
    key = "-";
  } else {
    key = parts.pop();
  }
  const held = new Set();
  for (const p of parts) {
    const m = MODS[p.toLowerCase()];
    if (!m) return stroke; // not something we understand: show it as written
    held.add(m);
  }
  const lower = key.toLowerCase();
  const label = NAMED[lower] ?? (/^f\d{1,2}$/.test(lower) ? lower.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
  return ORDER.filter((m) => held.has(m)).join("") + label;
}

/** A keys() action as readable text. */
export function actionText(action) {
  if (action && typeof action === "object") {
    const a = action.args && Object.keys(action.args).length ? " " + JSON.stringify(action.args) : "";
    return `${action.command ?? "?"}${a}`;
  }
  const s = String(action ?? "");
  if (s.startsWith("send:")) return "send " + JSON.stringify(s.slice(5));
  return s;
}

/** keys() as rows for the list view, sorted by section (global first) then action. */
export function bindingRows(bindings) {
  return (bindings ?? [])
    .map((b) => ({ section: b.section, keys: b.keys, pretty: prettyKeys(b.keys), action: actionText(b.action) }))
    .sort((a, b) => SECTION_RANK(a.section) - SECTION_RANK(b.section) || a.section.localeCompare(b.section) || a.action.localeCompare(b.action) || a.keys.localeCompare(b.keys));
}

/** Rows matching every whitespace-separated word of the query (section, action, raw or pretty keys). */
export function filterRows(rows, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.section} ${r.action} ${r.keys} ${r.pretty}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

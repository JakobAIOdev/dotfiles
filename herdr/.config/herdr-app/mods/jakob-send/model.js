// Pure helpers for "Send to Claude" (no gpui/herdr imports, node-testable).

const PROMPT_CMD = /^\s*(?:❯|➜|\$|%|>|λ|›)\s+\S/; // a prompt line with a command typed after it
const PROMPT_BARE = /^\s*(?:❯|➜|\$|%|>|λ|›)\s*$/;

// Strip ANSI escapes and private-use glyphs (nerd-font icons in prompts).
export function clean(text) {
  return text
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/[-]|[\u{F0000}-\u{FFFFD}]/gu, "")
    .replace(/[ \t]+$/gm, "");
}

// The last command and its output: from the last prompt line that has a command, up to (not
// including) the trailing empty prompt. Falls back to the last `fallback` lines.
export function lastBlock(text, fallback = 120) {
  const lines = clean(text).split("\n");
  let end = lines.length;
  while (end > 0 && (lines[end - 1].trim() === "" || PROMPT_BARE.test(lines[end - 1]))) end--;
  // Two-line prompts (path/branch header above "❯"): drop the header line of the bare prompt.
  if (end < lines.length && end > 0 && /[~/].*\d{1,2}:\d{2}|\bgit\b|[~/]\S*\s/.test(lines[end - 1]) && !PROMPT_CMD.test(lines[end - 1])) {
    const header = lines[end - 1];
    // Only drop it if the same header shape appears right above an earlier prompt too.
    if (lines.some((l, i) => i < end - 1 && l.split(/\s+/)[0] === header.split(/\s+/)[0] && PROMPT_CMD.test(lines[i + 1] ?? ""))) end--;
  }
  for (let i = end - 1; i >= 0; i--) {
    if (PROMPT_CMD.test(lines[i])) {
      return { text: lines.slice(i, end).join("\n").trim(), command: lines[i].replace(/^\s*\S+\s+/, "").trim(), exact: true };
    }
  }
  const start = Math.max(0, end - fallback);
  return { text: lines.slice(start, end).join("\n").trim(), command: null, exact: false };
}

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED GITHUB TOKEN]"],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})\b/g, "[REDACTED API KEY]"],
  [/\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g, "[REDACTED SLACK TOKEN]"],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED AWS KEY]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED JWT]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{12,}/gi, "$1 [REDACTED]"],
  // scheme://user:password@host -> scheme://user:***@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+):[^\s@\/]+@/gi, "$1:***@"],
  // KEY=value / "key": "value" where the key looks secret
  [/\b([A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH)[A-Za-z0-9_.-]*)(\s*[=:]\s*["']?)(?!\[REDACTED|Bearer\b|Basic\b)([^\s"',;]{4,})/gi, "$1$2[REDACTED]"],
];

// Returns { text, count } — count = number of replacements.
export function redact(text) {
  let count = 0;
  let out = text;
  for (const [re, rep] of RULES) {
    out = out.replace(re, (...m) => {
      count++;
      return rep.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? "");
    });
  }
  return { text: out, count };
}

export const MAX_CHARS = 12_000;

// Keep the end of long output (errors are usually last).
export function clip(text, max = MAX_CHARS) {
  if (text.length <= max) return { text, clipped: false };
  const cut = text.slice(text.length - max);
  return { text: `[… ${text.length - max} earlier characters omitted …]\n${cut.slice(cut.indexOf("\n") + 1)}`, clipped: true };
}

export function message({ output, cwd, command, note }) {
  const ask = note?.trim() || "Find the root cause and propose a fix. Don't change files until I confirm.";
  return [
    `Output from a terminal in ${cwd}${command ? ` after running \`${command}\`` : ""}:`,
    "```",
    output,
    "```",
    ask,
  ].join("\n");
}

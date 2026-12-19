// Pure helpers for the worktree launcher (no gpui/herdr imports, node-testable).

// `git worktree list --porcelain` -> [{ path, head, branch, detached, bare, locked, prunable, main }]
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = { path: line.slice(9), head: null, branch: null, detached: false, bare: false, locked: false, prunable: false };
      out.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.detached = true;
    else if (line === "bare") cur.bare = true;
    else if (line.startsWith("locked")) cur.locked = true;
    else if (line.startsWith("prunable")) cur.prunable = true;
  }
  out.forEach((w, i) => { w.main = i === 0; });
  return out;
}

// Branch name as typed -> something git accepts (final check is `git check-ref-format`).
export function cleanBranch(input) {
  return input.trim()
    .replace(/\s+/g, "-")
    .replace(/[~^:?*\[\\\x00-\x1f\x7f]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/\/{2,}/g, "/")
    .replace(/^[-/.]+|[/.]+$/g, "")
    .replace(/\.lock$/, "")
    .replace(/@\{/g, "");
}

// Worktrees live next to the repo: <parent>/<repo>.worktrees/<branch with / -> ->
export function worktreePath(mainRoot, branch) {
  const parent = mainRoot.slice(0, mainRoot.lastIndexOf("/")) || "/";
  const repo = mainRoot.slice(mainRoot.lastIndexOf("/") + 1);
  return `${parent}/${repo}.worktrees/${branch.replace(/\//g, "-")}`;
}

// Count porcelain v1 lines: { changed, untracked }.
export function dirtyCount(porcelain) {
  let changed = 0, untracked = 0;
  for (const l of porcelain.split("\n")) {
    if (!l) continue;
    if (l.startsWith("??")) untracked++;
    else changed++;
  }
  return { changed, untracked };
}

export function matches(w, q) {
  if (!q) return true;
  const hay = `${w.branch ?? ""} ${w.path}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((p) => hay.includes(p));
}

// Single-quote for display/copy of a shell command.
export function shq(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

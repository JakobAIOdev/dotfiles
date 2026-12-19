# Jakob's Herdr setup

Owner preferences: talk German, write code/docs/UI labels in English. Calm, dense,
minimal design; keyboard-first; local-first; never auto-approve, auto-push or delete.
Details: `docs/customization/vision.md` (load only when needed).

## What is customized
- Layout `jakob` (clone of `main`, title "Jakob", theme `carbon`). Switch back: ⌃⇧L.
- Themes `themes/{carbon,glacier,monochrome,space-graphite,porsche,alpine,champagne,vintrack,claude,midnight,oled}.json`,
  generated from `docs/customization/themes.py` — edit the script, regenerate, don't hand-drift.
- Mod `mods/jakob-bar` (30 px status bar): cwd + git (porcelain v2), CI and compose chips; middle:
  focused agent context + usage limits (agent triage chips removed 2026-12-19 at Jakob's request —
  sidebar shows agents); + Claude / + Codex, clock; dock badge, window title, ⌘⇧A still work.
- `keys.json` global additions: ⌘⇧A `jakob-bar.attention`, ⌘⇧C `jakob-bar.claude`,
  ⌘⇧X `jakob-bar.codex`, ⌘⇧G `jakob-bar.lazygit`, ⌘⇧Z `jakob-bar.zen`, ⌘⌥D `jakob-bar.density`.
- Claude session map: hook `~/.claude/hooks/jakob-session-map.py` → `~/.local/state/jakob-herdr/sessions/<pid>.json`; `mods/jakob-bar/sessions.js` reads transcripts for context %. PostToolUse edits → `~/.local/state/jakob-herdr/edits/<session>.jsonl`; `conflicts.js` flags uncommitted files edited by ≥2 sessions. Silent Claude `statusLine` `~/.claude/hooks/jakob-context-capture.py` → `~/.local/state/jakob-herdr/context/<pid>.json` (Claude Code's own `context_window`; effective window = known size matching `used_percentage`, e.g. 400k for Opus 5.5) — prints nothing. `github.js`: PR/CI chip via `gh` (90 s cache), ⌘⇧I `jakob-bar.ci` opens failing check/PR. `mods/jakob-worktree` (palette "New Agent in Worktree", ⌘⌥W): branch → `<repo>.worktrees/<branch>` + Claude; never removes. `handoff.js`: ⌘⌥⇧H sends (via `hc send --if idle`) a prompt asking the focused Claude to write `~/.local/state/jakob-herdr/handoff/<stamp>-<session>.md`; toast when written; ⌘⌥⇧N opens a new Claude tab with that note as first task. "handoff" button beside ctx chip at ≥60% when idle.
- Overlays: `mods/jakob-actions` (⌘⇧R project actions), `mods/jakob-ports` (⌘⌥P listening ports), `mods/jakob-agents` (⌘⌥A dashboard), `mods/jakob-docker` (⌘⌥C containers), `mods/jakob-launcher` (⌘⌥O project profiles from `~/.config/jakob-herdr/projects.json`; confirm-marked tabs need a 2nd Enter). `mods/jakob-send` (⌘⇧E: last command + output of the focused shell, redacted preview, send to a Claude in the same repo via `hc send --if idle` or a new Claude tab), `mods/jakob-today` (⌘⌥T: attention, commits since yesterday across repos, PRs, broken services, usage limits; 5 min cache), `mods/jakob-leader` (⌘K which-key menu, letters from `mods/jakob-leader/leader.json`, `?` = all bindings). Overlays guard Enter/letters for 700 ms after open; destructive keys in overlays are ⌘⌫ (ports terminate, docker stop), never ⌘K. `jakob-agents/sessions.js` and `codex.js` duplicate the jakob-bar files (jakob-bar also has `services.js`: compose health chip + crash/recovery toasts) — change both. Codex: `codex.js` maps a Codex terminal to `~/.codex/sessions/**/rollout-*.jsonl` by process cwd + start time (no hook; Codex would require trusting new hooks) and reads the last `token_count` (context vs `model_context_window`, same baseline math as Codex; `rate_limits` 5h/weekly). Limits chip shows the focused agent's provider (Claude limits come from the silent statusLine).
- Layout options `density` (compact/comfortable/minimal) and `zen`; saved in settings.json `layouts.jakob`.

## Rules for agents working here
- No fork; extend via layouts/themes/mods/hooks (see `docs/customization/overview.md`).
- Never edit shipped mods/layouts, `AGENTS.md`, `*.d.ts`, `frame/`; clone instead.
- New mods: write `mod.json` (with `"place": "none"` for overlays) BEFORE `main.js` — a mod folder without mod.json gets docked into the active layout. `herdr-app check mods/<name>` must pass; verify with `herdr-app shot`.
- Git/env colors come from ANSI slots (ansi2 added, ansi3 modified, ansi1 deleted, ansi4 untracked).
- Roadmap and next steps: `docs/customization/roadmap.md`.

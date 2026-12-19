# Herdr customization: architecture & extension strategy

Status: 2026-12-19 · herdr-app 0.1.21 · herdr-core (hc) 0.1.23 · macOS (Apple Silicon)

## A. What Herdr actually is (verified, not assumed)

The vision document assumed a Rust TUI repository with a ratatui-style render loop,
`cargo test`, and 80x24 terminal sizes. That is **not** the product in use here:

| Product | What it is | Used here? |
|---|---|---|
| **Herdr app** (`herdr-app`, `~/Applications/Herdr.app`) | Native GPU desktop app (GPUI, Rust). Spaces → tabs → panes, agent tracking, mods. | **Yes, daily driver** |
| **herdr-core** (`hc`) | Headless server that owns every terminal/agent; survives app restarts; remote machines over SSH. | Yes (implicitly) |
| **Herdr TUI** (`herdr`, `~/.config/herdr/config.toml`) | Terminal multiplexer UI on the same core. | No (config only has `onboarding = false`) |

All three are Apache-2.0 at `github.com/herdrdev/{herdr-app,herdr-core,herdr}`. No clone exists locally.

### How the app is extended (the real extension points)

Everything the app shows is driven by files in `~/.config/herdr-app/`, hot-reloaded:

| Layer | File(s) | Power |
|---|---|---|
| Layout | `layouts/<name>.json` | Whole window tree: rows/columns/stacks/blocks, floating blocks, pane frames, veil, corners, theme, fonts, **options** (Settings > Look switches/choices that patch nodes) |
| Theme | `themes/<name>.json` | Terminal palette (bg/fg/selection/cursor/16 ANSI) + 23 semantic panel colors via `colors` |
| Keys | `keys.json` | Any key → app command, `send:`, or `<mod>.<command>`; sections `global`, `terminal`, `layout:<n>`, `mod:<n>` |
| Settings | `settings.json` | Zoom, fonts, sounds, contrast, worktree dir, layout option values |
| Programs | `programs.json` | Names/icons/tiles for processes and agent launchers |
| **Mods** | `mods/<name>/main.js` | JavaScript (gpui-kit) views rendered natively. API in `herdr.d.ts`: live `spaces()/agents()/panes()/terminals()/focused()`, `run(cmd)`, `exec()` (local or remote machine), `fetch`, `readTextFile/writeTextFile`, `watchFolder`, overlays/dialogs/windows, `notify`, `setBadge`, `setWindowTitle`, `shared` state, `localStorage`, palette entries, link handlers |
| Agent hooks | `~/.claude/hooks/herdr-agent-state.sh` (Herdr-managed) | Reports Claude Code state + `session_id` + `transcript_path` to the app socket. Custom hooks go *beside* it. |

Rendering: mods describe an element tree; Rust draws it. Re-render on live-data change
or `cx.notify()`. Native animations (`.loop`, `.frames`, `.spin`) run without JS.
Constraints: no HTML/DOM, no `setTimeout` (use `cx.timer`), no streaming `exec`
(request/response, 8 MiB cap, ≤10 min), mods cannot change how a terminal draws text,
cannot read terminal-internal shell state (exit codes, command durations).

### Technical limitations that shape the plan

1. **No streaming subprocess API.** Live log tails must run in a real terminal pane
   (`docker compose logs -f`, `lnav`) or be polled (`--since`). A mod-based log viewer is
   the wrong tool; a terminal-based one in a pane is the right one.
2. **Terminal content is opaque to styling.** Presentation-mode redaction cannot mask
   secrets *inside* panes; only mod-drawn UI can hide data.
3. **Agent session identity is not exposed to mods.** The Claude hook sends `session_id`/
   `transcript_path` to the app, but `agents()` does not return them. Workaround: a tiny
   companion hook writes `{pane, terminal, session_id, transcript_path}` to
   `~/.config/herdr-app/data/claude-sessions.json`; mods read transcripts for tokens,
   model and context usage. Attribution is then exact, not guessed from cwd.
4. **Shipped mods/layouts are read-only and replaced on update.** Customizing them means
   `mod.clone` / `layout.clone` and owning the copy forever (no upstream fixes). Prefer
   adding own mods next to shipped ones over cloning big ones like `sheet-side`.
5. **Static palette entries.** `mod.json` `palette` entries are static. Dynamic actions
   (package.json scripts, compose services) need an own palette overlay mod.

### Extension strategy (decision)

**No fork. No core modification.** Everything in the vision that is worth building fits
into layouts + themes + mods + hooks + existing CLIs. Reasons:

- Herdr ships weekly (0.1.x); a fork of a fast-moving GPUI app is a permanent rebase tax.
- The app was explicitly designed for this ("nothing in the default interface is special").
- Mods hot-reload in <1 s: the feedback loop beats `cargo build` of a GPUI app by orders of magnitude.
- If a real core gap appears (e.g. exposing `agent_session_id` to mods, streaming exec),
  the right move is a small upstream PR/issue, not a fork.

Order of preference per feature: existing config → theme → existing shipped mod →
own small mod → external CLI in a pane (lazygit, lnav, pgcli, xh) → upstream request.

## File map (own work)

| Path | Purpose |
|---|---|
| `layouts/jakob.json` | Personal layout (clone of `main`), theme `carbon`, status bar block |
| `themes/{carbon,glacier,monochrome,space-graphite,porsche,alpine,champagne,vintrack,claude,midnight,oled}.json` | Theme collection |
| `mods/jakob-bar/` | Status bar: cwd, git, agent triage, quick launch, clock, dock badge, window title |
| `keys.json` (global section, 4 added keys) | ⌘⇧A ⌘⇧C ⌘⇧X ⌘⇧G |
| `AGENTS.local.md`, `CLAUDE.md` | Agent context (auto-loaded, short) |
| `docs/customization/*.md` | This documentation |

See also: [gap-analysis](gap-analysis.md) · [recommendations](recommendations.md) ·
[design](design.md) · [roadmap](roadmap.md) · [vision](vision.md)

# F. Implementation plan

All work lives in `~/.config/herdr-app` (no fork). Every mod: `herdr-app check mods/<name>`
must pass, then verified in the running app with `herdr-app shot`. Polling only while
`window()?.visible`; expensive calls only while an overlay is open.

Testing strategy (replaces cargo checks from the original brief, which don't apply):
- `herdr-app check` per mod (load + initial render), `herdr-app status` errors empty,
  no `*.error` files after config edits.
- Pure logic (parsers: git porcelain, lsof, docker json, transcript usage, benchmark
  output) lives in `lib/*.js` modules with fixture-based tests runnable via `node --test`
  (no gpui imports in those modules).
- Visual check at window widths 900 / 1280 / 1512 / 2560 via screenshots.

## Phase 1 — Design system *(in progress)*

| Step | Files | Status | Acceptance |
|---|---|---|---|
| Carbon + 10 themes | `themes/*.json`, `docs/customization/themes.py` | **done** | Load without errors; contrast table in design.md |
| Personal layout | `layouts/jakob.json` | **done** | Clone of main, theme carbon, bar block |
| Status bar v1 | `mods/jakob-bar` | **done** | cwd, git, triage, launch, clock, badge, title |
| Density option | `layouts/jakob.json` `options.density` (replaces `pane_gaps`) | **done** | 3 modes switch live (Settings > Look, ⌘⌥D, palette) |
| Zen option | same | **done** | Hides sidebar, panel, margin; bar shrinks to triage; ⌘⇧Z |
| Bar v2: priority hiding by width, slim mode | `mods/jakob-bar` | **done** | Clock → Codex → cwd → Claude → extras → git counts drop as width shrinks |
| Verify zen with macOS traffic lights (screenshots exclude them) | — | open | Tabs don't sit under the window buttons |

## Phase 2 — Everyday productivity

**Done (2026-12-19):**
- `mods/jakob-actions` (⌘⇧R, palette "Project Actions"): discovers package.json/composer/Makefile/justfile/Taskfile/go/cargo/compose/git actions for the focused repo (root + subfolders + apps/*, packages/*); vintrack: 72 actions in ~20 ms, cached 30 s. Enter = new tab (shell stays open), ⌥Enter = split right. Destructive commands (down -v, prune, rm, db push, --accept-data-loss, migrate reset) need a second Enter. Recent actions per project first. Pure logic in `discover.js`.
- `mods/jakob-ports` (⌘⌥P, palette "Show Listening Ports"): lsof/ss listeners with process, PID, cwd → project, docker container mapping, jump to owning pane, copy URL/port, terminate = SIGTERM after inline confirmation (refuses PID<500, root, Docker backend, herdr). Pure logic in `parse.js`.
- Unverified by hand: keyboard paths inside both overlays (typing, ⌥Enter, double-Enter, ⌘L/⌘E/⌘J/⌘K in ports). Known gaps: compose `-f` variants (docker-compose.dev*.yml) not discovered; Linux `ss` path only tested on samples.

- `mods/jakob-agents` (⌘⌥A, "Agent Dashboard"): all agents with status, duration, model, context ≈%, files edited, last activity; sort (urgency/context/project/duration), group by project, filter, focus/pin/peek/copy session id. `sessions.js` is a copy of jakob-bar's (cross-mod imports are refused by Herdr) — keep both in sync.
- `mods/jakob-docker` (⌘⌥C, "Docker Containers"): containers grouped by compose project (current repo first), status+health, ports, uptime, CPU/RAM (stats only while open), logs/shell as new tabs, open port, copy id, start; restart/stop/compose up behind inline confirmation; no rm/down/prune, no env/inspect.
- All overlays ignore Enter for 700 ms after opening (an Enter typed into a terminal must not run an action — happened once during testing: a stray `docker logs -f` tab).

- Context accuracy fix: Claude Code computes % against an effective window (400k for Opus 5.5 although `context_window_size` reports 1M). A silent statusLine records Claude Code's `context_window`; `effectiveWindow()` picks the known size that reproduces `used_percentage`. Inference (200k/1M, marked ≈) only as fallback.
- GitHub chip in jakob-bar (`github.js`): PR number/draft/merged + checks (passed/failed/running) or latest workflow run for branches without PR; toast when CI goes pending → passed/failed; ⌘⇧I opens failing check or PR. Uses the user's `gh` auth; local repos only.
- `mods/jakob-worktree` (⌘⌥W): create `<repo>.worktrees/<branch>` from the focused worktree's HEAD and start Claude (⌥↵ Codex, ⌘↵ shell) or open an existing worktree; dirty/clean/stale state; only copies `git worktree remove`/`prune` commands, never removes.

- `mods/jakob-launcher` (⌘⌥O, "Open Project"): profiles in `~/.config/jakob-herdr/projects.json` (schema in README there), seeded for Vintrack, Ticket Watch, Portfolio, Advent of Code; unprofiled repos in ~/GitRepos, ~/Coding. Open = new space + tabs, or switch to the existing space and offer only missing tabs. `confirm` tabs (make dev, servers) need a second Enter; ⌥↵ skips them.

- Handoff (jakob-bar `handoff.js`, ⌘⌥⇧H / ⌘⌥⇧N): user-triggered note outside the repo + fresh session seeded with it. Unverified live (would spend a turn of a real session).

- Codex context + limits, Claude limits: bar shows `ctx` for focused Codex agents and a limits chip (`5h 25% wk 13%`, tooltip with reset times) for the focused agent's provider; dashboard shows Codex context. Limits are account-wide and as reported by each tool. Live Codex mapping unverified (no Codex terminal was running).

- Vintrack `/metrics` + metrics panel: **dropped (2026-12-19, user: not needed)**. Proposal existed only in worktree `vintrack.worktrees/feat-local-metrics` (uncommitted).

Remaining:

| Step | Depends on | Risk | Size |
|---|---|---|---|
| `jakob-palette` overlay: static app commands + discovered project actions (package.json, composer, Makefile, justfile, compose services, go) | — | Discovery cost in big repos → only read manifests, cache per folder mtime | M |
| Project profiles `data/projects.json` (central, not in repos) + trust hashes for in-repo `.herdr-project.json` | palette | Untrusted command execution → explicit approve dialog | M |
| Launcher: open profile → space + tabs + services (`hc run --label herdr.service=<name>`), skip if a service label is already live | profiles | Duplicate processes → label check | M |
| Port manager overlay (`lsof`/`ss`) | — | Kill = confirm dialog, SIGTERM first | S |
| ⌘K leader + which-key — **done** (`mods/jakob-leader`, config `leader.json`; ports/docker destructive keys moved ⌘K → ⌘⌫) | palette | Key conflicts → scan `keys()` | S |

## Phase 3 — Services

**Done (2026-12-19):** jakob-bar `services.js`: `docker ps -a` every 10 s while visible; chip for the focused repo's compose project (`4/4` up, `N down` red, starting yellow; tooltip per service; click → jakob-docker). Toast when a compose container goes down (non-clean exit; 0/130/143/255 count as stopped), unhealthy or restarting, 5 min cooldown per container, plus "recovered" for alerted ones. Read-only. Not seen live: an actual crash toast.

Docker overlay (compose project of current space), service health chips in bar,
crash/recovered notifications with cooldown, logs open as `lnav`/`docker compose logs -f`
pane (install `lnav` via Brewfile in dotfiles).

## Phase 4 — Claude Code workflow (highest personal value)

**Done (2026-12-19):** hook `~/.claude/hooks/jakob-session-map.py` (SessionStart + UserPromptSubmit,
registered in `~/.claude/settings.json` beside Herdr's hook) writes
`~/.local/state/jakob-herdr/sessions/<claude_pid>.json`. `mods/jakob-bar/sessions.js` maps
agent terminal → `hc get` foreground pid → record → transcript tail (256 KB) → last
assistant `usage`. Bar shows focused agent's context (measured tokens, ≈% with inferred
window: 200k, or 1M once a session is observed above 200k), a "N ctx ≥80%" chip for other
sessions, and one toast per session at 80 % and 90 % (click jumps to the agent).
Sessions started before the hook register on their next prompt. Polls every 8 s while
visible; only `working` agents are re-read unless their status changes.

**Done (2026-12-19), conflict detection:** the same hook handles PostToolUse
(Edit|Write|MultiEdit|NotebookEdit) and appends `{ts, session, pid, tool, file, cwd}` (paths
only) to `~/.local/state/jakob-herdr/edits/<session>.jsonl` (bounded to 256 KB).
`mods/jakob-bar/conflicts.js` (every 15 s while visible) finds files edited by ≥2 live mapped
sessions within 2 h that are still uncommitted (`git status --porcelain -- <files>`), shows
"N overlaps" (tooltip: file → agents + times, click → last editor) and toasts once per
file+session set. Fixed: unmapped agents are now retried until their hook record appears.

Original plan:

1. **Companion hook** `~/.claude/hooks/jakob-session-map.sh` (SessionStart/Stop/PostToolUse):
   writes `{pane, terminal, session_id, transcript_path, cwd, branch}` and compact events
   (tool name, file path, exit status; **no prompts, no output**) to `~/.config/herdr-app/data/`.
   Registered in `~/.claude/settings.json` next to Herdr's hook (never edit Herdr's script).
2. Transcript reader (`lib/transcript.js`): tail last ~64 KB, take last `usage` →
   context % (model window from model id), tokens in/out/cache, model, last tool.
3. Bar + agent dashboard overlay; context thresholds 60/80/90 % with one toast each.
4. Conflict detector from events (same file, ≥2 sessions, same worktree, 30 min window).
5. "New Claude in worktree" palette action (shipped `worktree` mod with `{branch, argv}`).
6. Handoff: `/handoff` Claude skill in dotfiles + Herdr button that sends it and opens the result as a new tab's task.

Risk: transcript JSONL format is Claude Code-internal and can change → parser must fail
soft (show "—", never fake numbers).

## Phase 5 — Observability

Vintrack `/internal/metrics` JSON endpoint in the Go worker (separate PR in vintrack:
counters + HDR/approx percentiles, no auth on localhost only) → `jakob-metrics` panel with
ring buffers + sparklines; VPS card via `exec(on: machine)`; PROD indicator.

## Phase 6+ — Tools & automation

**Done (2026-12-19):** `mods/jakob-today` (⌘⌥T, leader `y`): morning overview (agents needing attention, own commits since yesterday 00:00 across ~/GitRepos, ~/Coding and profiles with unpushed/uncommitted summary, open + review-requested PRs incl. failing checks, broken compose services, Claude/Codex limits). Read-only, ~1 s cold.

**Done (2026-12-19):** `mods/jakob-send` (⌘⇧E, leader `e`): send-error-to-Claude with redaction (tokens, keys, JWT, Bearer, URL passwords, *SECRET/TOKEN/PASSWORD* values), range ⌘←/⌘→, target = new Claude tab (default) or idle Claude in the same repo. Not opened live yet.

Benchmark dashboard + experiment runner (thesis), GitHub widget, send-error-to-Claude,
notes, morning overview, journal. DB/HTTP/logs stay external CLIs launched from the palette.

## Open decisions for Jakob

- Version-control this setup: move `layouts/jakob.json`, `themes/`, `mods/jakob-*`,
  `keys.json`, `docs/` into the public `dotfiles` repo (symlinked)? Personal profile
  (`vision.md`) would then stay out or go into a private repo.
- Install `lnav`, `pgcli`, `benchstat` (Brewfile)?

# B. Feature gap analysis

Legend: **Impl** already implemented · **Config** available through configuration ·
**Shipped mod** existing Herdr mod · **New mod** requires own mod · **CLI** best solved by an
existing CLI in a pane · **Hook** needs a Claude Code hook · **Core** requires core change ·
**Partial** · **Limited** technically limited · **Not rec.** not recommended

## Themes & look (§7, §6)

| Feature | Status | Reasoning |
|---|---|---|
| Custom theme files, hot reload | Impl | `themes/*.json`, reloads live |
| Semantic colors | Config (Partial) | 23 panel tokens + 16 ANSI. Git/env tokens have no slot → mods map them onto ANSI (`ansi2` added, `ansi3` modified, `ansi1` deleted, `ansi4` untracked) |
| Theme picker + live preview | Impl | Settings > Look, `app.theme` |
| Theme inheritance | Not rec. | Files are 25 lines; a generator script is simpler than an inheritance resolver |
| Per-workspace accent | Impl (Partial) | Space marks/colors (`shared.json` `space.colors`). Whole-UI accent per space would need a layout-level `colors` switch per space → no API |
| Per-project theme override | Limited | Theme is per layout, not per space |
| Transparency / blur | Config | `terminal_opacity`, `window_blur` |
| Border styles, active pane indicator, inactive dimming | Config | Pane frame `border`/`focus`/`corners`/`veil` |
| Auto light/dark | Config | `"theme": {"light": …, "dark": …}` |
| Truecolor / 256-color fallback | N/A | GPU app renders truecolor; fallback is a TUI concern |
| Accessible contrast | Config | Themes validated (fg ≥ 13.8:1, muted ≥ 5.9:1); `minimum_contrast` setting exists |
| Status not only by color | New mod | jakob-bar uses text labels + dots; keep as rule |
| Don't recolor app output | Impl | Default `minimum_contrast: 1` |
| Fonts (Geist Mono, JetBrains Mono) | Config | Both ship with Herdr; `font`, `ui_font` |
| Density modes | Config | Layout `options` with `set` patches (gaps, padding, bar height, sidebar) |

## Interface (§8)

| Feature | Status | Reasoning |
|---|---|---|
| Sidebar groups by machine, agent list, branch, worktree nesting, ahead/behind | Shipped mod | `sheet-side` |
| Custom groups (Personal/University/Clients) , pinned/favorite spaces | New mod (Partial) | Needs a clone of `sheet-side` or an own sidebar. Recommend own lightweight `spaces` variant later; space order already drag-sortable |
| Pinned agents | Impl | `terminal.pin` |
| Adjustable width, icon rail, auto hide, keyboard toggle | Impl | sidebar `min/max`, rail <160px, ⌘B |
| Running-service / error / env badges in sidebar | New mod | Depends on service model (Phase 3) |
| Pane frames, rounded/thin/borderless, dimming | Config | Pane frame + layout options |
| Pane header with cwd, branch, agent status | Shipped mod | `sheet-pane` |
| Command duration / exit code in pane | Limited | Not exposed to mods. Starship prompt already shows both → **don't duplicate** |
| Smart pane titles | New mod | `panes()` + `programs.json` + `pane.rename`; must track auto-set names to never overwrite manual ones |
| Focus mode | Impl | `pane.zoom` (⌘⇧↩) |
| Zen mode | Config | Layout option hiding sidebar/tabs/bar |
| Presentation mode | Partial | Mods can hide machine/user names; terminal text cannot be redacted |
| Review mode | New mod/config | Preset: Changes panel (shipped) + Claude + lazygit |
| Debug / Monitoring modes | Config + New mod | Layout presets once service/metrics mods exist |
| Modular status bar | New mod (started) | `jakob-bar`; widgets + priority hiding next |

## Launcher, palette, services (§9–§13)

| Feature | Status | Reasoning |
|---|---|---|
| Command palette, fuzzy, recents | Impl | `app.palette` (⇧⌘P) with Recent group |
| Static custom palette entries | Config | `mod.json` `palette` |
| Dynamic project actions (npm/composer/make/just/compose/go) | New mod | Own palette overlay; discovery via `exec` reading manifests |
| Project detection | New mod | Cheap file probes in `space.folder` |
| Project profiles + one-action startup | New mod | `.herdr-project.json` per repo (or central `data/projects.json` for untrusted repos) → `space.new`/`tab.new`/`pane.split` with `argv` |
| Trust boundary for repo commands | New mod | Hash of project file stored in `data/trusted.json`; changed file → re-approve |
| Layout presets | Config + New mod | Layout JSONs for window chrome; per-tab pane arrangements via launcher recipes |
| Save current layout as preset | Partial | `layout.clone` for window; pane trees need launcher snapshot |
| Service monitor | New mod | Services = terminals the launcher started with labels (`hc run --label herdr.service=…`); state from `terminals()`; restart via `hc` |
| Port manager | New mod | `lsof -iTCP -sTCP:LISTEN -nP` (macOS+Linux), `ss -ltnp` fallback; map PID → cwd → space |
| Docker overlay | New mod (Partial) | `docker ps --format json` cheap; `docker stats --no-stream` costs ~1–2 s → only while overlay open. Logs/shell → open as pane (`docker compose logs -f`, `docker exec -it`) |
| Alerts (crash, port conflict, recovered) | New mod | `notify()` + dedupe/cooldown in mod |

## Claude Code (§14–§19)

| Feature | Status | Reasoning |
|---|---|---|
| Agent status working/blocked/done/idle, timers, toasts, sounds | Impl | Built in |
| Agent list, jump, pin, sub-agents, peek | Impl | `sheet-side`, `agent.focus`, `terminal.peek` |
| Model, tokens, cache tokens, context %, last tool | Hook + New mod | Companion hook (session ↔ pane map) + transcript JSONL tail parsing. Measured, not estimated |
| API-equivalent cost | New mod | Clearly labeled "API-equivalent estimate", never as spend |
| Context thresholds + warning | New mod | Same data; `notify()` once per threshold |
| Agent dashboard (sort/filter/group) | New mod | Overlay over `agents()` + session map |
| Activity timeline | Hook + New mod | PostToolUse/Stop hooks append compact events (no prompts) to `data/events.jsonl` |
| Repeated failure detection | Hook + New mod | Same command+exit code / same test failing N× from events |
| Agent role presets | Config + New mod | Better solved natively in Claude Code: `.claude/agents/*.md` subagents + launcher entries with `--append-system-prompt`/task. Herdr only launches |
| Conflict detection | Hook + New mod | PostToolUse Edit/Write file paths per session → overlap detection per worktree. Exact attribution, ambiguity flagged |
| Worktrees (create/open/remove, nested in sidebar, ahead/behind) | Shipped mod | `worktree` mod. Add: "launch Claude in new worktree" palette entry |
| Context handoff | Not rec. as Herdr feature | Belongs in Claude Code: a `/handoff` skill that writes `HANDOFF.md`; Herdr adds one button that sends it to a new tab (`tab.new {argv, task}`) |
| AI task queue | New mod (later) | Feasible (`tab.new` with `task`, `hc wait`), but high complexity and overlaps Claude's own subagents/background tasks. Defer |

## Logs, infra, data (§20–§25)

| Feature | Status | Reasoning |
|---|---|---|
| Smart log viewer | CLI | `lnav` (JSON logs, levels, filters, SQL over logs) in a pane beats any mod without streaming exec |
| Send error to Claude | New mod | Selection → `terminal.copy` → preview overlay → `hc send <agent>`; secret masking regexes |
| VPS remote terminals | Impl | Herdr machines (`hc machine`), remote spaces |
| VPS dashboard (CPU/RAM/disk/containers/TLS) | New mod | `exec(..., {on: machine})` every 30–60 s while visible; TLS via `openssl s_client` or `fetch` |
| PROD indication | New mod/config | Machine-based red border via layout option + bar badge |
| Custom project metrics | New mod | `fetch` JSON/Prometheus text; ring buffers; sparklines. **Vintrack needs a `/metrics` endpoint first** (none exists) |
| DB explorer | CLI | `pgcli`/`psql`, `redis-cli`, or `lazysql` in a pane via launcher. A mod DB client is a large, risky reimplementation |
| Git status widget | New mod (done) | jakob-bar |
| GitHub (PRs, CI, reviews) | New mod | `gh pr status --json`, `gh run list --json`, cached 60 s+ |
| Benchmark dashboard | New mod | `go test -bench -count=10 -benchmem` → parse → `data/bench/*.json`; `benchstat` for significance. Strong thesis value |

## Utilities & QoL (§26–§31)

| Feature | Status | Reasoning |
|---|---|---|
| JSON/encoding/time/JWT/UUID utilities | New mod (Partial) | Small overlay is feasible; but Raycast already covers most → build only JWT + timestamp + JSON format |
| HTTP playground | CLI / Not rec. | `xh`/`hurl`/`posting` in a pane; a mod REST client duplicates mature tools |
| Notes/scratchpad | New mod | Markdown editor (`EditorState`) on `data/notes/<project>.md` |
| TODO detection | New mod | `rg -n "TODO|FIXME|HACK|BUG"` respects .gitignore |
| Notifications (blocked/done, sound, toast, badge) | Impl + New mod | Built in; extend with own event sources + macOS banners via `osascript` toast mod |
| Quiet hours / DND / focus-aware | New mod | Custom `toast` mod (`"toast": "jakob-toast"` on layout) |
| Clipboard history | Not rec. | No clipboard API; Raycast clipboard history exists |
| File finder / recent files | Shipped mod + Not rec. | Files panel exists; Raycast/VS Code cover the rest |
| Command history, copy last output | Limited | Shell-level (atuin) is the right layer |
| Morning overview / end-of-day summary | New mod | Overlay; git log, gh, docker, events.jsonl |
| Ship checklist / recipes | New mod | Recipes = launcher actions with sequential `exec` + progress |
| Workspace snapshots | Partial | Core already persists layout; snapshot adds service/agent references |
| Searchable key reference | Impl | `app.help` (⌘/) |
| Keybinding conflict detection | New mod | `keys()` scan, cheap |

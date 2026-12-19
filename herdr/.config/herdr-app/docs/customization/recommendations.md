# C. Top 15 features (ranked) · D. 20 additional ideas

Scoring 1–5 (5 = best: most useful / least complex / least perf impact / least maintenance / most frequent).

## C. Top 15

| # | Feature | Useful | Simple | Perf | Maint. | Freq. | Why first |
|---|---|---|---|---|---|---|---|
| 1 | **Claude session intelligence** (hook + context %/tokens/model per agent in bar + sidebar tooltip) | 5 | 3 | 5 | 4 | 5 | You run 4–6 Claude sessions on vintrack at once; context exhaustion is the #1 silent failure |
| 2 | **Project launcher + profiles** (one key opens Vintrack: Claude BE/FE, worker, next, compose) | 5 | 3 | 5 | 4 | 5 | Removes the daily 5-minute setup and duplicate processes |
| 3 | **Dynamic command palette** (package.json/Makefile/compose/go actions per space) | 5 | 3 | 5 | 4 | 5 | Central entry point; everything else plugs into it |
| 4 | **Port manager overlay** | 4 | 4 | 5 | 5 | 4 | `:3000 already in use` happens constantly with Next + compose |
| 5 | **Docker compose overlay** (status/health/restart/logs-as-pane) | 5 | 3 | 4 | 4 | 4 | Vintrack is compose-first |
| 6 | **Status bar v2** (widgets, priority hiding, density) | 4 | 4 | 5 | 5 | 5 | Already started; cheap to perfect |
| 7 | **Agent conflict detection** (same file edited by 2 sessions in one worktree) | 5 | 3 | 5 | 4 | 3 | Four sessions in `~/GitRepos/vintrack` right now share one working tree |
| 8 | **Worktree-per-agent launch** (palette: "New Claude in worktree <branch>") | 5 | 4 | 5 | 5 | 3 | Fixes #7 at the root; shipped worktree mod does the heavy lifting |
| 9 | **Vintrack metrics panel** (needs `/metrics` JSON endpoint in worker) | 5 | 3 | 4 | 4 | 4 | Real-time health of your main project without opening the dashboard |
| 10 | **Benchmark dashboard (Go + benchstat)** | 4 | 3 | 5 | 4 | 2 | Thesis-grade, reproducible measurements |
| 11 | **GitHub widget** (current branch PR + CI status) | 4 | 4 | 4 | 4 | 4 | You ship via PRs/releases (v2.10.x) |
| 12 | **Send error to Claude** (selection → preview → masked → agent) | 4 | 4 | 5 | 5 | 3 | Shortest loop from failing log to fix |
| 13 | **VPS card** (Netcup: load, RAM, disk, containers, TLS days) | 4 | 4 | 4 | 4 | 3 | Herdr machines already connect; just visualize |
| 14 | **Zen / Review / Debug layout presets** | 3 | 5 | 5 | 5 | 3 | Pure config |
| 15 | **Morning overview** | 3 | 4 | 5 | 4 | 5 (1×/day) | Re-entry after a day off: uncommitted work, PRs, idle agents |

Deliberately **not** in the top 15: DB explorer, HTTP playground, log viewer as mod,
clipboard history, task queue (use pgcli/xh/lnav/Raycast/Claude subagents instead).

## D. 20 additional ideas

| # | Name | What | Why for you | Example | Complexity | Approach | Perf | Prio |
|---|---|---|---|---|---|---|---|---|
| 1 | **Agent stall detector** | Flag `working` agents with no transcript growth for N min | Long Go builds vs. hung tool calls look identical in the UI | Bar chip turns amber "stalled 6m" | S | Transcript mtime in session map | negligible | High |
| 2 | **Permission inbox** | One overlay listing all `blocked` agents with the pending tool/command | Approve-hopping across 5 tabs is the main context switch | ⌘⇧A opens list, Enter jumps | S | `agents()` + last transcript line | negligible | High |
| 3 | **Session cost ledger per branch** | Tokens (API-equiv.) aggregated per git branch/PR | Know what a feature "cost" in AI time; thesis data | PR #419: 1.2M tokens | M | Session map + branch at session start | low | Med |
| 4 | **Compose-aware port map** | Expected ports from compose/`.env` vs. actually listening | Catch "Postgres from another project still bound to 5432" | Red row: 5432 owned by `client-x_db` | S | Parse compose + lsof | low | High |
| 5 | **Go race/test watcher** | Background `go test ./... -race -count=1` on save in a hidden terminal; chip shows ✓/✗ | Concurrent worker code; races appear late | Bar: `race ✗ 2` → click opens output | M | `watchFolder` + `hc run` | medium while on | Med |
| 6 | **pprof quick-capture** | Palette: capture 30 s CPU/heap profile from running worker, open `go tool pprof -http` | Performance work without remembering flags | "Profile worker CPU" | S | Launcher recipe | none idle | Med |
| 7 | **Request replay from logs** | Pick an HTTP log line → generate `xh` command in a pane | Reproduce Vinted API edge cases fast | Select 429 line → replay | M | Selection + parser | none | Low |
| 8 | **Redis dedup inspector** | Count/TTL histogram of dedup keys via SCAN sample | Your dedup layer is core to Vintrack correctness | "Dedup keys: 48k, median TTL 23h" | S | `redis-cli --scan` sampled | low | Med |
| 9 | **Migration guard** | Warn when Prisma/Doctrine migrations differ between branch and running DB | Avoid `db push --accept-data-loss` accidents | Bar: "2 pending migrations" | M | `prisma migrate status` on demand | low | Med |
| 10 | **Env diff** | Compare `.env.example` vs `.env` keys (names only, never values) | Missing vars break Docker boots silently | "Missing: TELEGRAM_TOKEN" | S | Key-name diff | none | Med |
| 11 | **Experiment runner (thesis)** | Named experiment = command + params + repetitions → CSV with git SHA, machine info | Reproducible bachelor-thesis measurements | `exp run dedup-redis-vs-bloom -n 20` | M | Recipe + data dir | during runs only | High (thesis) |
| 12 | **Client project switcher** | Per-client card: repo, VPS, domain, TLS days, last deploy | Agency work without losing track | ⌘K "client: bakery" | M | Project profiles + VPS card | low | Low (now) |
| 13 | **Handoff button** | Sends `/handoff` to agent, then opens new tab with the file as task | Context limit becomes a 2-click event | At 85 % → toast → Handoff | S | `hc send` + `tab.new {task}` | none | High |
| 14 | **Agent naming from task** | Auto-name tabs from first prompt (`Relist module`) | Sidebar already shows Claude's titles; make it consistent for Codex | — | S | `tab.rename` once | none | Low |
| 15 | **Daily dev journal** | End-of-day Markdown: commits, PRs, sessions, time per space (measured vs inferred marked) | University docs, work reports | `journal/2026-12-19.md` | M | events.jsonl + git log | none | Med |
| 16 | **Focus timer bound to a space** | 50-min focus block; mutes done-toasts from other spaces | Fewer interruptions in 8 h sessions | ⌘⇧F starts block | S | Custom toast mod filter | none | Med |
| 17 | **Dependency freshness chip** | `go list -m -u`, `pnpm outdated` weekly, cached | Security + maintenance hygiene | "3 outdated" | S | Daily cached exec | none | Low |
| 18 | **Remote compose control** | Same Docker overlay against the VPS machine | Prod incidents without SSH gymnastics | Restart `vintrack_vinted` on Netcup (confirm, PROD badge) | M | `exec(on: machine)` | low | Med |
| 19 | **Claude CLAUDE.md lint** | Warn when a repo's CLAUDE.md is >N lines or references missing files | Keeps auto-loaded context lean (you care, cert-level) | Bar hint in space | S | File check | none | Low |
| 20 | **Keyboard leader mode** | ⌘K then single letters (p=ports, d=docker, g=git, m=metrics) with a which-key popup | Many overlays without burning ⌘⇧ combos | ⌘K d | S | Overlay mod with key map | none | High |

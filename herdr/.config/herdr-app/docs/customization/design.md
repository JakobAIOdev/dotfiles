# E. Design direction

**Principle:** calm neutral surfaces, one restrained accent, information density through
typography and alignment instead of boxes. Color encodes state; every state also has a
text label or shape. Nothing animates except things that are actually working.

## Theme architecture

Herdr theme = `themes/<name>.json`:

```
background / foreground / selection / cursor   terminal surface
ansi[16]                                       program colors (also reused by mods for git/env)
colors{}                                       panel tokens (overrides derived values)
```

Mapping from the vision's semantic tokens to Herdr tokens:

| Vision token | Herdr token | Carbon |
|---|---|---|
| background | `background`, `canvas` | `#0B0B0D` |
| background_secondary | `chrome` (sidebar, tab bar, status bar) | `#101012` |
| surface / surface_elevated | `surface` / `popover`, `raised` | `#18181B` / `#1C1C1F` |
| surface_hover / surface_selected | `hover` / `selected` | `#222225` / `#27272A` |
| border / border_active | `border` / `input` | `#27272A` / `#52525B` |
| border_focused / accent | `accent` | `#A78BFA` |
| text / secondary / muted | `foreground` / `muted` / `dim` | `#FAFAFA` / `#A1A1AA` / `#71717A` |
| agent_working/blocked/completed/idle | `working` / `blocked` / `done` / `idle` | violet / amber / green / zinc |
| success / warning / error / info | `ansi2` / `ansi3` / `ansi1` / `ansi4` | `#4ADE80` `#FBBF24` `#F87171` `#60A5FA` |
| git_added/modified/deleted/untracked | `ansi2` / `ansi3` / `ansi1` / `ansi4` | same |
| environment local/staging/prod | `ansi2` / `ansi3` / `ansi1` | same |

Deviation from spec (deliberate): terminal `foreground` is `#E4E4E7`, not `#FAFAFA`.
Pure near-white on near-black over 8 h causes halation; panel `foreground` stays `#FAFAFA`
for the few places that need emphasis. Bright-black (`ansi8`, comments / zsh
autosuggestions) is raised to ≥3.3:1 in every theme.

Theme generator: `themes` were produced from one Python dict
(`docs/customization/themes.py`), so the set stays consistent and editable in one place.

### The collection

| Theme | Character | Surfaces | Accent | Notes |
|---|---|---|---|---|
| **carbon** | Daily driver | neutral zinc black | `#A78BFA` | Violet only on focus, working, branch |
| glacier | Alpine dusk | blue-gray | `#7DD3FC` | Cool ANSI, softened reds |
| monochrome | Ultra minimal | pure gray | `#FAFAFA` | States keep desaturated hue + labels |
| space-graphite | Apple Space Black | lifted gray (`#161618`) | `#94A3B8` | Name avoids clash with Herdr preset `graphite` |
| porsche | Automotive | black, warm-neutral grays | `#FF3B30` | Red reserved for *blocked*; working is white |
| alpine | Forest | green-black | `#86EFAC` | Done uses teal to stay distinct from accent |
| champagne | Luxury | warm black | `#D6B77A` | Earthy ANSI |
| vintrack | Brand | petrol | `#2DD4BF` | For Vintrack spaces / demos |
| claude | Anthropic-warm | charcoal | `#D97757` | Matches Claude Code's own palette |
| midnight | Night | navy-black | `#818CF8` | |
| oled | Pure black | `#000` + hairlines | `#FFFFFF` | Structure only through borders |

Contrast (WCAG): terminal fg/bg 13.8–15.9:1, muted/chrome 5.9–7.8:1, dim/chrome 3.3–4.3:1.

## Layout & components

**Window:** sidebar (268 px, chrome) · work column: tab bar 46 px · panes · status bar 30 px.
8 px sheet margins (from `main`). Rounded pane corners only when gaps > 0.

**Sidebar:** keep shipped `sheet-side` (spaces with color dots + branch, agents grouped
Working/Idle with timers). Later: own `spaces` header groups (Personal / University /
Clients / Infra) once launcher profiles carry a `group`.

**Panes:** 1 px `border`, focus = 1 px `accent`. Inactive veil 0.25 in *Comfortable*,
0 in *Compact*. Header (shipped `sheet-pane`): program icon · title · cwd · branch.

**Status bar (`jakob-bar`):**
```
[folder ~/GitRepos/vintrack] [⑂ feat/relist-module ●2 ✎10 ?12 ↑1]   ● 1 waiting 4m  ● 2 done  ● 3 running longest 12m   + Claude  + Codex │ 20:15
 left: context                                                          center: triage (clickable)                         right: actions · time
```
Priority hiding (planned, narrow → wide): clock → Codex → done count → cwd text → git counts.

**Agent status design:** dot + count + word. Working pulses (native `.loop`, 1.4 s);
blocked pulses (needs you); done static; idle never shown in bar. Wait time shows
for the oldest blocked agent.

**Command palette / overlays:** 560 px wide, `popover` surface, 1 px `border`,
radius 10, rows 30 px, shortcut hints right-aligned in `dim`, group labels in
`muted` 11 px (no uppercase tracking). Destructive rows: `ansi1` text + confirm.

**Responsive:** under 1100 px window width the sidebar folds to the rail (⌘B);
the bar drops low-priority widgets.

**Keyboard:** everything reachable via palette (⇧⌘P); direct keys only for
the most frequent actions (⌘⇧A attention, ⌘⇧C/⌘⇧X new agent, ⌘⇧G lazygit).
Planned: a ⌘K leader with which-key popup for overlays (ports, docker, metrics…),
so no more ⌘⇧ combos are consumed.

## Density modes

Implemented as layout option `density` (+ switch `zen`). Toggle via Settings > Look,
⌘⌥D (cycle), ⌘⇧Z (zen) or the palette ("Density: …", "Toggle Zen Mode"). Keys write
`settings.json` → `layouts.jakob.*` because no app command sets layout options.

| Mode | Pane gaps | Terminal padding | Bar | Veil | Other |
|---|---|---|---|---|---|
| Compact (default) | 1 | 6/12 | 26 px | 0.1 | |
| Comfortable | 8 + rounded corners | 8/18 | 30 px | 0.25 | |
| Minimal | 1, focus line neutral | 4/10 | 24 px, slim | 0 | right margin hidden |
| Zen (switch) | — | — | 24 px, slim | — | sidebar, side panel, right margin hidden |

The bar is never hidden: it carries the zen toggle and agent triage (blocked agents must stay visible).

# Herdr

Personal setup for the [Herdr](https://github.com/herdrdev/herdr-app) desktop app. Nothing is
forked: everything lives in Herdr's config folder as a layout, themes, keys and mods.

## Packages

| Package | Links into | Contents |
|---|---|---|
| `herdr` | `~/.config/herdr-app/` | layout `jakob`, 11 themes, `keys.json`, `jakob-*` mods, docs |
| `herdr` | `~/.config/jakob-herdr/` | project-profile schema and an example |
| `claude-hooks` | `~/.claude/hooks/` | session map and silent status line used by the mods |

Not tracked on purpose: Herdr's `settings.json`, `shared.json`, `AGENTS.md`, `*.d.ts`, shipped
mods and layouts (Herdr rewrites them), and the personal project profiles
(`~/.config/jakob-herdr/projects.json`).

## After `./install.sh`

1. Copy `~/.config/jakob-herdr/projects.example.json` to `projects.json` and edit it.
2. Register the hooks in `~/.claude/settings.json` (merge, don't replace):

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "python3 -I \"$HOME/.claude/hooks/jakob-session-map.py\"", "timeout": 5 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "python3 -I \"$HOME/.claude/hooks/jakob-session-map.py\"", "timeout": 5 }] }],
    "PostToolUse": [{ "matcher": "Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "command": "python3 -I \"$HOME/.claude/hooks/jakob-session-map.py\"", "timeout": 5 }] }]
  },
  "statusLine": { "type": "command", "command": "python3 -I \"$HOME/.claude/hooks/jakob-context-capture.py\"" }
}
```

3. In Herdr, switch to the `Jakob` layout.

The hooks store only process ids, session ids, transcript paths and edited file paths under
`~/.local/state/jakob-herdr/`, never prompts or output.

## Keys

| Key | Action |
|---|---|
| ⌘K | Leader menu (single letters, `?` lists every binding) |
| ⌘⌥T | Today overview |
| ⌘⌥O | Open project profile |
| ⌘⌥W | New agent in a git worktree |
| ⌘⇧R | Project actions |
| ⌘⇧E | Send terminal output to Claude |
| ⌘⌥A | Agent dashboard |
| ⌘⌥C / ⌘⌥P | Docker containers / listening ports |
| ⌘⇧I | Open CI / pull request |
| ⌘⇧A | Jump to the waiting agent |
| ⌘⇧C / ⌘⇧X | New Claude / Codex tab |
| ⌘⇧G | lazygit beside the pane |
| ⌘⇧Z / ⌘⌥D | Zen mode / cycle density |
| ⌘⌥⇧H / ⌘⌥⇧N | Handoff note / continue in a fresh session |

## Caveat

Herdr may rewrite `layouts/jakob.json` itself (for example when a new mod folder appears
without a `mod.json`). If it replaces the file instead of writing through the symlink, the
link turns into a plain file: `dotfiles doctor` or `ls -l` shows it, then copy the file back
into the repo and run `./install.sh` again.

More detail: `herdr/.config/herdr-app/docs/customization/`.

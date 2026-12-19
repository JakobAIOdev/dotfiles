# Project Launcher profiles

`projects.json` is read by the Herdr mod `~/.config/herdr-app/mods/jakob-launcher`
(command palette: "Open Project"). It is your own config, so its commands are trusted;
the launcher never reads commands from inside a repository.

```json
{ "projects": [ {
  "name": "Vintrack",                 // required, unique; also the Herdr space name
  "folder": "~/GitRepos/vintrack",    // required; ~ expands
  "group": "Products",                // optional heading in the launcher (default "Projects")
  "accent": "#2DD4BF",                // optional dot color
  "tabs": [                           // optional; none = one plain shell
    { "name": "Claude", "argv": ["claude"], "agent": true },
    { "name": "Dev logs", "command": "make dev-logs" },
    { "name": "Backend", "argv": ["claude"], "folder": "apps/vinted-service" },
    { "name": "Start dev stack", "command": "make dev", "confirm": true },
    { "name": "Shell" }
  ] } ] }
```

Tab fields:

- `name` (required, unique in the project): the Herdr tab name. Also how the launcher
  tells which tabs an open space already has.
- `argv`: a program and its arguments. `command`: a shell string, run as
  `["sh", "-c", command]`. Use one or neither (neither = a plain shell). The terminal's
  interactive shell stays open after the program ends.
- `folder`: relative to the project folder (or absolute / `~`). Default: the project folder.
- `agent`: informational; marks agent tabs in the launcher.
- `confirm`: the launcher asks before running it (second Enter). Use it for anything with
  side effects (starting containers, servers, migrations). Alt+Enter opens without them.

Opening a project: if a Herdr space already holds the folder, the launcher switches to it
and offers to add only the tabs that are missing (by name). Otherwise it creates a space
named after the project with the first tab, then adds the others in the background.
Errors in this file show at the top of the launcher; valid projects stay usable.

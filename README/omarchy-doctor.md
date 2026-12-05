## Omarchy doctor

`haoshoku --omarchy-doctor` checks a live Omarchy 4.6 host against the repo and
sorts what it finds into four classes. It is strictly read-only: it starts no
run log, asks nothing, and Haoshoku creates or changes no file.

```bash
haoshoku --omarchy-doctor
```

The flag takes no value or extra arguments; `--omarchy-doctor=1` or an unknown
option is rejected before anything runs. Bun itself caches transpiled source
under `$XDG_CACHE_HOME/bun` (or `~/.cache/bun`). For a run that writes no file
at all, including Bun's cache, disable it:

```bash
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun haoshoku.js --omarchy-doctor
```

It exits `1` only when something is **broken**. Every other result, including
a host without Omarchy, exits `0`.

| Class | Meaning | Examples |
| --- | --- | --- |
| `broken` | Something Haoshoku manages does not work | Omarchy below 4.6, a failing `omarchy version`, a missing required binary, a missing or commented-out overlay require in `hyprland.lua`, a deployed `bindings.lua`/`workspaces.lua` that differs from the repo or calls `nautilus`, a bar widget whose plugin is not installed, a `hyprmoncfg-monitors.lua` that `hyprland.lua` still loads turning off monitor settings while `hyprmoncfgd` is not running, `hyprctl configerrors` output, an `iconSet` missing from `omarchy icons list`, a malformed `shell.json` |
| `schema-drift` | A pre-4.6 leftover | `bar.transparent`, the tray's `embeddedWidgets`, a swap-registry stock literal Omarchy no longer ships, retired files (`voa_desk.lua`, `workspace_targets.lua`, `primary_app.lua`, `workspace-monitors`, the retired `haoshoku-*` scripts), an unloaded leftover `hyprmoncfg-monitors.lua`, a retired `require("hypr.haoshoku.voa_desk")` |
| `personal` | Your own choice; Haoshoku leaves it alone | Extra bar widgets, a different widget order or section, a missing declared widget, a different `clock.format`, `background` or `iconSet`, undeclared widget keys such as `cities`, extra or retired plugins, any other local `require("hypr.haoshoku.<module>")` |
| `unverified` | The doctor could not check it | No Hyprland session, a stale `HYPRLAND_INSTANCE_SIGNATURE`, an unreachable user D-Bus, or an empty, malformed or failing `omarchy plugin list --json` (common right after login or over SSH) |

Personal settings are reported by key name only; their values never appear.
Lua files are read the way Lua reads them: comments are ignored, and a
`require` counts whether it uses double quotes, single quotes or long brackets,
with or without parentheses. Comment-only and blank-line edits to a deployed
overlay are not drift.
Whitespace-only `hyprctl configerrors` output counts as clean. When the plugin
list cannot be trusted, the doctor reports it as `unverified`, skips every
check that depends on it, and still reports what it can read from disk.

### Roles

On engineering workers (`iobox`, `iosatellite`) it checks only the Omarchy
version, the icon-set capability and the appearance icon set. Desktop checks
(overlays, requires, legacy files, the swap registry, the bar, plugins,
hyprmoncfg and `hyprctl configerrors`) are skipped, even when the worker has a
Hyprland session.

### What it runs

Only these commands, each with `OMARCHY_PATH=/usr/share/omarchy`:

- `omarchy version`
- `omarchy icons list` and `omarchy icons current`
- `omarchy plugin list --json`
- `systemctl --user is-active hyprmoncfgd.service`, only when `hyprland.lua`
  loads a `hyprmoncfg-monitors.lua` that turns off Omarchy monitor settings
- `hyprctl configerrors`, only on desktops and only when
  `HYPRLAND_INSTANCE_SIGNATURE` is set

Fix `broken` findings with the matching command (`--workspaces`,
`--omarchy-plugins`, `--omarchy-bar`, `--omarchy-appearance`) or, for
hyprmoncfg, the [native-monitor runbook](omarchy-workspaces.md#retire-hyprmoncfg-for-omarchy-46-native-monitors).

# configs/scripts/

Executable user scripts deployed to `~/.local/bin/` by `installUserScripts()`
during the CachyOS setup flow. The destination precedes `/usr/bin/` in PATH on
systemd-user-session setups, so any file here whose basename matches a system
binary acts as a PATH-shadow wrapper for that binary.

## Files

| File | What | When to read |
| ---- | ---- | ------------ |
| `haoshoku-browser` | Hands a lone Notion page link to `notion-desktop` as `notion://` when that app is installed; once handed over, the same page or task ID within 5 seconds goes to the browser, which stops loops. Opens every other link in Ardia, falling back to Brave Origin on Flux when `ardia` is missing from PATH. Under Hyprland on desktops (`workspaces.lua` present) a browser on screen on another monitor stays there; otherwise it moves the most recent browser window into `special:browser-flux` and reveals that overlay on the focused monitor, unless it already shows on another. It then focuses the window. Workers without `workspaces.lua` only focus the window. | Changing browser dispatch, signature recovery or window focus |
| `haoshoku-chromium-flux` | Runs Brave Origin `--app=` web apps on Flux and preserves the profile through Omarchy launch parsing. | Changing the Flux profile, wrapper name, or paired desktop entry |
| `haoshoku-chromium-profiles` | Validates saved registries and exposes only Flux with a fixed class/default, retaining its valid monitor. Other entries remain on disk but cannot launch. | Changing registry validation, defaults, or profile lookup |
| `haoshoku-claude-local` | Resumes the `claudeSessionName` from `~/.haoshoku.json` (validated) or falls back to a fresh `claude`; its Haki Ghostty/tmux caller was retired in OM-4. | Changing the Haki Claude launch or session-name validation |
| `haoshoku-default-browser` | Login-time repair that re-points `xdg-settings` and the http/https/html MIME handlers at `haoshoku-browser.desktop`. | Changing default-browser ownership or the repaired MIME set |
| `haoshoku-gaming-workspace` | Toggles the middle monitor's gaming slot 4, resolved from native Omarchy monitor state with the same geometric sort as `workspaces.lua` once the live binds show the 4.6 overlay (before that, the legacy role map's slot 2), moves a stranded Omakade in, and wraps Steam launches to place process-tree windows there, lifting the kernel split-lock penalty for the launch's lifetime. | Changing gaming workspace focus, process matching, placement, or launch wrapping |
| `haoshoku-zed-glass` | Post-processes Omazed's generated Zed theme with dotted `background.appearance`, alpha-adjusted surfaces, and neutral borders. | Changing Zed transparency, Omazed hooks, or protected theme surfaces |
| `mic-toggle` | Toggles the default microphone through `wpctl` or `pactl` and reports the resulting state. | Changing microphone controls or notifications |
| `omarchy-agent-usage-update` | Exposes Omarchy's packaged agent-usage collector at the user-owned path required by Agent Usage Plus. | Changing the managed agent-usage plugin or collector compatibility |

## Conventions

- Each file is `chmod 755` after deploy.
- Files starting with `.` are skipped (so e.g. a `.gitkeep` won't get installed).
- A script that shadows a system binary should always `exec` (or fall through to)
  the absolute system path so users who explicitly invoke `/usr/bin/X` get the
  unmodified original.
- Retired streaming launchers (`primevideo-*`, `zee5-hd`, `crunchyroll-hd`,
  and the old `jiohotstar-hd` Caelestia-toggle launcher) are intentionally
  removed and cleaned from `~/.local/bin/` by `installUserScripts()`. Do not
  re-add those scripts without also reintroducing the matching Caelestia
  toggles, desktop entries, and tests. The `Super+J` JioHotstar workspace that
  replaced it was retired too (OM-4).
- Retired AI web-app launcher `ai-webapps-toggle` is intentionally removed and
  cleaned from `~/.local/bin/`.
- Retired standalone workspace-7 helpers are cleaned from `~/.local/bin/`.
- OM-4 retired `haoshoku-special-workspace`, `haoshoku-workspace-target` and
  `haoshoku-primary-app`; `workspaces.lua` now owns placement and overlays in
  pure Lua. They are deliberately NOT in `RETIRED_LOCAL_BIN_ENTRIES`: only
  `haoshoku --workspaces` removes deployed copies, after backing them up, once
  no caller remains and a running Hyprland reloads cleanly.
- Under Hyprland, the router focuses the most recent window of the chosen
  browser. A browser on screen on another monitor stays there; a hidden one is
  revealed in `special:browser-flux` on the focused monitor, unless that
  overlay already shows on another monitor. A window under another overlay
  counts as hidden. It uses
  the overlay only when `${XDG_CONFIG_HOME:-$HOME/.config}/hypr/haoshoku/workspaces.lua`
  exists. Workers (iobox, iosatellite) have no `Super+B` bind, so there it
  only focuses the window. Clients need a non-empty string `.address`. The
  registry retains `.monitor` for compatibility. `Super+B` gathers only
  `ardia`. Little Ardia (`ardia-little`) stays independent.
- The runtime fixes Flux `.class` to `chromium-flux`, even if the saved registry
  contains a custom class. Every command that can start the Flux profile's
  Brave Origin singleton owner must pass `--class=chromium-flux`; otherwise the
  owner stamps the default class onto later plain windows and the fallback
  router misses them.
  `tests/flux_integration.test.js` derives the literal Flux-profile launch
  sites from source and enforces this invariant. From this directory, inspect
  the sites with:

  ```bash
  grep -RIn --exclude='CLAUDE.md' -- 'brave-haoshoku/flux' .
  ```

- Profile window-class decision: retain `chromium-flux`
  unchanged even though the browser is now Brave Origin. These are opaque
  Wayland class strings, not brand labels. Brave Origin launched with
  `--class=chromium-flux` stamps that exact string
  as its window class, identically to how Chromium did. Keeping the existing
  literal class strings avoids a registry migration that could trigger a
  duplicate-class validation hazard. Future maintainers must not “correct”
  this apparent naming mismatch: the existing strings are intentional.
  `FALLBACK_PROFILES` in `configs/scripts/haoshoku-chromium-profiles` covers
  the no-registry case. `DEFAULT_CHROMIUM_PROFILES` in
  `src/helpers/configure_chromium_profiles.js` seeds the registry on first
  run. Existing valid custom registries remain on disk; runtime queries expose
  only Flux, fixing its id, class and default while retaining a valid Flux monitor.
  Missing or invalid Flux definitions fall back to the shipped entry. Secondary
  IDs are rejected, including entries in a valid custom registry.

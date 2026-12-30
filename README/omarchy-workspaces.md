## Omarchy workspace policy

Omarchy 4.6 owns workspace IDs, switching and its stock workspace widget.
Haoshoku adds one thing to the number keys: 1 to 7 also open or bring the app of
that workspace. Every monitor has its own workspaces 1–10: a monitor in native
block B owns IDs `B * 10 + slot`. Omarchy also owns display geometry natively
through its monitor settings UI and `omarchy-hyprland-monitor-*`. Haoshoku
never edits `monitors.lua`, a leftover `hyprmoncfg-monitors.lua`, or Omarchy's
packaged Lua/QML. Retire any live hyprmoncfg install first with the
[runbook below](#retire-hyprmoncfg-for-omarchy-46-native-monitors).

`haoshoku --workspaces` deploys one `workspaces.lua` to every desktop. It needs
Omarchy 4.6+ with the Files commands. No host or device type picks a variant,
and no connector name is hardcoded. Connected non-mirror monitors are sorted
left to right by `x`, with the name breaking ties. Each app slot resolves
through `o.workspaces.workspace_id(monitor, slot)`.

| Monitors | Leftmost | Middle | Rightmost |
| --- | --- | --- | --- |
| 3 or more | 1 Notion, 2 Ghostty | 1 T3 Code, 2 Gaming, 3 Zed | 1 Vesktop, 2 Teams |
| 2 | 1 T3 Code, 2 Gaming, 3 Zed, 4 Ghostty | — | 1 Vesktop, 2 Teams, 3 Notion |
| 1 | — | 1 T3 Code, 2 Gaming, 3 Zed, 4 Ghostty, 5 Vesktop, 6 Teams, 7 Notion | — |

With four or more monitors, the middle role goes to monitor `ceil(n / 2)`.

- **Matching:** window classes must match exactly, so the `-` in Brave app
  classes is never read as a Lua pattern. Ghostty means only the dedicated
  `com.haoshoku.ws7` instance, which starts at login. Ordinary
  `com.mitchellh.ghostty` terminals stay where they open.
- **Moves:** a placed window moves silently when it maps, without taking focus.
  With native workspaces disabled, or no monitor, windows are left alone.
- **Always on the bar:** 5 workspaces on the leftmost monitor, 7 on the middle
  and 5 on the rightmost. Two monitors keep 7 and 5; a single one keeps 7.
  Higher slots, up to 10, open when used and go away once empty.
- **Rules:** those slots get persistent rules pinned to their monitor. A monitor
  on its side (odd `transform`: 1, 3, 5 or 7) gets the `haoshoku-portrait-rows`
  layout on slots 1–10 through one rule for its range on that monitor
  (`r[first-last] m[monitor]`). Its empty slots are not made persistent.
- **Rebuilds:** rules are rebuilt on reload, monitor added and layout changed.
  Hyprland merges rules that share a selector into one rule, so the numeric
  app-slot rules may also carry a saved workspace mode or a user rule. Those
  are never disabled: a slot that loses its app is released with
  `persistent = false`. Range selectors merge too, so the portrait rules use
  the composed `r[…] m[…]` selector rather than a bare range a user might
  also write. Only those are disabled with `:set_enabled(false)`, which clears
  portrait rows when a monitor turns back or goes away.
- **Unplug:** on `monitor.removed`, the rebuild waits on a one-shot timer, as
  Omarchy's own monitor-workspaces module does, so Hyprland's teardown never
  sees workspace changes.

### Keys

| Keys | Action |
| --- | --- |
| `Super+1` to `Super+7` | Switch to that workspace of the focused monitor, then open or bring its app |
| `Super+O` | 1Password overlay (pop-out moves to `Super+Ctrl+Shift+O`) |
| `Super+M` | Music overlay: Spotify |
| `Super+G` | Communication overlay: Signal and WhatsApp (grouping moves to `Super+Ctrl+Shift+G`) |
| `Super+S` | Steam overlay (scratchpad moves to `Super+Ctrl+Shift+S`) |
| `Super+Alt+S` / `Super+Shift+S` | Show the stash / stash the focused window |
| `Super+T` | Bring T3 Code to the middle monitor, or open it there |
| `Super+Alt+T` | Bring T3 Code to slot 3 of the leftmost monitor, or open it there |
| `Super+Shift+G` | Gaming slot toggle |
| `Super+Ctrl+F1/F2/F3` | Focus the leftmost, middle or rightmost monitor |
| `Super+L` | Stock layout cycle, except on portrait workspaces |

Number key behavior:

- The app is the one in the table above for the focused monitor. A slot without
  an app, `Super+8` to `Super+0`, and every other way to change workspace only
  switch.
- A closed app opens, even beside other windows. An app open only on other
  workspaces or in an overlay moves over with all its windows, and one gets
  focus. An app already there gets focus, and its other windows stay put.
- While a game is on the gaming workspace, its number only switches.
- A second press within ten seconds of a launch, or of login for the apps that
  start then, does not start another copy. A config reload clears that memory.
- On a portrait monitor without an app in slot 3, `Super+3` brings an open T3
  Code over, as any switch to that slot does. It does not launch it.
- With one or two monitors, `Super+T` and `Super+Alt+T` both use T3 Code's own
  slot 1.
- The keybindings menu runs the same action as the key.

Overlay behavior:

- A press while the overlay shows on the focused monitor hides it. It moves
  and launches nothing.
- Otherwise the overlay's apps already open elsewhere move in silently, and
  missing apps launch into it. Then it shows.
- Moving the pointer to another monitor leaves the overlay open, even over a
  fullscreen game. Resizing windows by dragging their borders is off while an
  overlay shows.
- A second press within ten seconds of a launch does not start another copy.
- Window rules still route the same apps there when they open from Walker or
  a link.
- The GTK portal (`xdg-desktop-portal-gtk`) and the Files chooser
  (`folio-chooser`) float, pin and center, so a file dialog opened from an
  overlay is not hidden behind it.

Retired shortcuts and workspaces:

- Overlays and launchers: assistants (`Super+I`), Twitch (`Super+Shift+T`),
  YouTube (`Super+Y`), JioHotstar (`Super+J`), Crunchyroll (`Super+R`),
  Re:ANIME (`Super+F`), Netflix (`Super+N`), X (`Super+Shift+X`), and Brave
  Origin (`Super+B`).
- Haki/agents, the `Super+F1`–`F10` favorites, the primary-app login launch,
  io's 6–0 number unbinds, and `voa-desk`.
- `Super+I`, `Super+F`, `Super+J`, `Super+Shift+X` and `Super+V` are stock Omarchy again.
  `Super+V` is Universal Paste.

### Gaming slot

Gaming is slot 2 of the middle monitor. `haoshoku-gaming-workspace` resolves it
from `${XDG_STATE_HOME:-~/.local/state}/omarchy/monitors/workspaces` and
`hyprctl monitors -j`. It sorts and picks monitors exactly as `workspaces.lua`
does, and refuses rather than guess when the monitor has no unique block.

- `toggle` launches Omakade only when going into the slot and Omakade is not
  open. An Omakade open on another workspace is moved
  in instead. Going out returns to the previous workspace and launches nothing.
- Steam games keep `haoshoku-gaming-workspace place -- %command%` as their
  launch option.
- The script picks the monitor this way only when the running compositor's binds
  (`hyprctl binds -j`) include the 4.6 overlay's `Toggle gaming slot 2`
  description. Until then, with a pre-4.6 overlay still live or a reload
  deferred, it takes the monitor for slot 2 from the old role map
  (`~/.config/haoshoku/workspace-monitors`) exactly as the old overlay does.
  Omakade and wrapped games then move together. Parsing the staged
  file, for example with `Hyprland --verify-config`, changes nothing.
- `--gaming-omakade-autostart` writes `o.launch_on_start("omakade")`. It
  replaces the old slot-2 login line.

### Retiring the pre-4.6 files

Deploy writes `bindings.lua`, `workspaces.lua` and `haoshoku-gaming-workspace`.
It no longer writes these pre-4.6 files:

- `workspace_targets.lua`, `primary_app.lua` and `voa_desk.lua` under
  `~/.config/hypr/haoshoku/`
- `~/.config/haoshoku/workspace-monitors`
- `haoshoku-special-workspace`, `haoshoku-workspace-target` and
  `haoshoku-primary-app` in `~/.local/bin`

Deploy removes those files only when all of the following hold:

1. **No caller is left.** The deployed `haoshoku-browser` and
   `haoshoku-gaming-workspace` do not mention a retired script. No
   `~/.local/share/applications/*.desktop` `Exec=` line runs one. No Lua under
   `~/.config/hypr` requires a retired module, in any quoted or long-bracket
   form, including through symlinked files and directories. An entry that
   cannot be read there also keeps every file.
2. **Hyprland is not running**, or `hyprctl reload` succeeded **and**
   `hyprctl configerrors` exited 0 with empty output.

   An SSH shell without `HYPRLAND_INSTANCE_SIGNATURE` cannot reload the
   desktop. If Hyprland's runtime directory exists there, removal waits.

Before removing a file, deploy copies it to
`~/.config/haoshoku/backups/<name>.<timestamp>`, adding `.1`, `.2` … on a name
clash. That keeps local edits, such as io's unmerged `voa-desk` verb. When any
condition fails, deploy keeps every file and reports why. Run it again after
the cause is fixed: for example `--scripts` (new `haoshoku-browser`) and
`--mimeapps` (removes `twitch.desktop`). The user-script installer never
deletes these helpers.

### Post-deploy check on io

Run these from the io desktop session, not over SSH, after the PR merges:

1. Finish the [hyprmoncfg retirement](#retire-hyprmoncfg-for-omarchy-46-native-monitors)
   first if `hyprmoncfgd.service` is still active. Record `hyprctl monitors -j`,
   `hyprctl workspaces -j` and `hyprctl clients -j`.
2. Run `haoshoku --scripts`, then `haoshoku --mimeapps`, then
   `haoshoku --workspaces`.
3. Confirm `hyprctl configerrors` prints nothing.
4. Confirm the deploy pruned the retired files. Check that
   `~/.config/haoshoku/backups/` holds `haoshoku-special-workspace.*` and
   `voa_desk.lua.*`, and that the backup contains the `voa-desk` verb.
5. Open Notion, the `com.haoshoku.ws7` Ghostty, T3 Code, Zed, Vesktop, Teams
   and Telegram. Each lands on its slot from the table, by physical position,
   and focus never jumps.
6. `Super+Return` opens a terminal on the focused monitor.
7. Press `Super+O`, `M`, `G` and `S` twice each. The first press gathers and
   shows the overlay, the second hides it, and no app opens twice. A file
   upload dialog from WhatsApp stays visible over the overlay.
8. `Super+Shift+G` goes to middle slot 2. Steam games started with
   `place -- %command%` land there as well.
9. Rotate the left monitor in Omarchy's monitor settings: its slots get
   portrait rows. Rotate it back: they go away. `Super+L` is a no-op only on
   portrait workspaces.
10. Unplug and replug a monitor. Hyprland must not crash, and apps return to
    their slots after the replug.
11. `Super+V` pastes, `Super+F` is full screen, `Super+J` toggles split, and
    `Super+Ctrl+F1/F2/F3` focus left, middle and right.

Live UI, hotplug and portrait rotation are not covered by the automated tests.
Run this checklist to verify them on io.

## Retire hyprmoncfg for Omarchy 4.6 native monitors

Haoshoku no longer installs, enables or imports hyprmoncfg; `--monitors` and
`--hyprmoncfg-backup` exit 2. Omarchy 4.6 owns monitor mode, position, scale,
rotation, hotplug and `GDK_SCALE`. Retiring a live install is a separately
authorized host change. Run it as the desktop user inside the Hyprland session,
or with that session's `HYPRLAND_INSTANCE_SIGNATURE` exported. Use `bash` (start
it first if your login shell is fish) and keep a recovery terminal open. Any
failed check below means: stop and run the rollback.

```bash
export STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/monitors"
export HYPR="$HOME/.config/hypr"
export BACKUP="$HOME/.config/haoshoku/backups/hyprmoncfg-retire-$(date +%Y%m%d-%H%M%S)"
```

1. **Back up, failing closed.** The block runs in a strict child shell, so a
   failed capture stops it without closing your terminal. Change nothing unless
   it prints `BACKUP OK`. Note the late `dofile` loader block hyprmoncfg
   appended to `hyprland.lua`; it loads `hyprmoncfg-monitors.lua` after
   Omarchy's own monitor config.

   ```bash
   bash <<'SH' && echo "BACKUP OK: $BACKUP"
   set -euo pipefail
   [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]
   mkdir -p "$BACKUP"
   for f in "$HYPR/monitors.lua" "$HYPR/hyprmoncfg-monitors.lua" \
            "$HYPR/hyprland.lua" "$STATE_DIR/settings"; do
     name="$(basename "$f")"
     if [ -e "$f" ]; then
       cp -a -- "$f" "$BACKUP/$name"
       cmp -s -- "$f" "$BACKUP/$name"
     else
       : > "$BACKUP/$name.absent"
     fi
   done
   hyprctl monitors -j > "$BACKUP/hyprctl-monitors.json"
   jq -e 'type == "array" and length > 0' "$BACKUP/hyprctl-monitors.json" > /dev/null
   omarchy plugin list --json > "$BACKUP/plugins.json"
   jq -e 'length > 0' "$BACKUP/plugins.json" > /dev/null
   cp -a -- "$HOME/.config/omarchy/shell.json" "$BACKUP/shell.json"
   jq -e '.bar.layout | type == "object"' "$BACKUP/shell.json" > /dev/null
   # Section, index, neighbour and inline settings of every hyprmoncfg entry.
   jq -c '[.bar.layout | to_entries[] | .key as $section | .value as $items
     | range(0; $items | length) as $i
     | select(($items[$i] | if type == "object" then .id else . end) == "crmne.hyprmoncfg")
     | {section: $section, index: $i, entry: $items[$i]}]' \
     "$BACKUP/shell.json" > "$BACKUP/hyprmoncfg-bar.json"
   if systemctl --user cat hyprmoncfgd.service > /dev/null 2>&1; then
     enabled="$(systemctl --user is-enabled hyprmoncfgd.service)" || [ -n "$enabled" ]
     active="$(systemctl --user is-active hyprmoncfgd.service)" || [ -n "$active" ]
   else
     enabled=not-found active=not-found
   fi
   printf '%s\n' "$enabled" > "$BACKUP/hyprmoncfgd.enabled"
   printf '%s\n' "$active" > "$BACKUP/hyprmoncfgd.active"
   systemctl --user show-environment > "$BACKUP/activation-env"
   cd "$BACKUP"
   sha256sum -- * > SHA256SUMS
   sha256sum -c SHA256SUMS > /dev/null
   SH
   ```

   `plugins.json` records whether `crmne.hyprmoncfg` was enabled;
   `hyprmoncfg-bar.json` records where its bar widget sat and its inline
   settings. Never write `shell.json` directly.
2. **Stop hyprmoncfg.** Run `systemctl --user disable --now hyprmoncfgd.service`,
   then verify `is-active` prints `inactive` and `is-enabled` prints `disabled`.
   Run `omarchy plugin disable crmne.hyprmoncfg`, which also drops its bar
   widget. Delete `$HYPR/hyprmoncfg-monitors.lua` and remove its loader block
   from `$HYPR/hyprland.lua`, clearing the `omarchy_monitor_panel_settings = false`
   it set, so Omarchy's monitor panel settings apply again.
3. **Set native monitors.** In user-owned `$HYPR/monitors.lua`, set an explicit
   `GDK_SCALE` (`1` on io; Omarchy's default is `2`) and any needed `vrr` rule.
   Once a scale is saved through the monitor panel, Omarchy derives `GDK_SCALE`
   from the lowest saved monitor scale in `$STATE_DIR/settings` and overrides
   `monitors.lua`, so check that file too. Then apply each monitor's
   resolution, rotation (`rotate 90` on the portrait screen), scale and layout
   with the Omarchy monitor UI or `omarchy hyprland monitor`:
   `omarchy-hyprland-monitor-resolution --monitor NAME WIDTHxHEIGHT@RATE`,
   `omarchy-hyprland-monitor-rotate --monitor NAME 90`,
   `omarchy-hyprland-monitor-scaling --monitor NAME SCALE` and
   `omarchy-hyprland-monitor-layout NAME=XxY ...`.
4. **Validate.** Require `hyprctl reload` to succeed and
   `[ -z "$(hyprctl configerrors | tr -d '[:space:]')" ]` to pass. Re-read
   `hyprctl monitors -j` and compare every monitor with the plan: physical
   identity (make, model, serial), mode and refresh, position, transform, and
   scale. Then launch a new app from the Omarchy launcher (so Hyprland spawns
   it after the reload) and read the scale it actually received:

   ```bash
   GDK_SCALE_VERIFIED="$(tr '\0' '\n' < "/proc/$(pgrep -n -x APP)/environ" | sed -n 's/^GDK_SCALE=//p')"
   [ "$GDK_SCALE_VERIFIED" = 1 ]   # the intended value; 1 on io
   ```

   Only if apps started through systemd or D-Bus activation need the new
   value, propagate the verified value explicitly and check it:
   `dbus-update-activation-environment --systemd GDK_SCALE="$GDK_SCALE_VERIFIED"`,
   then `systemctl --user show-environment | grep '^GDK_SCALE='`.

**Rollback** on any failure or mismatch, in `bash` with the same exports:

1. `cd "$BACKUP" && sha256sum -c SHA256SUMS`. Stop if it fails.
2. Restore files and absences:

   ```bash
   for f in "$HYPR/monitors.lua" "$HYPR/hyprmoncfg-monitors.lua" \
            "$HYPR/hyprland.lua" "$STATE_DIR/settings"; do
     name="$(basename "$f")"
     if [ -e "$BACKUP/$name.absent" ]; then rm -f -- "$f"; else cp -a -- "$BACKUP/$name" "$f"; fi
   done
   ```

3. Restore the plugin and its bar entry with Omarchy's commands, never by
   copying `shell.json`. If `plugins.json` shows `crmne.hyprmoncfg` enabled,
   take `SECTION` and `INDEX` from the first entry in `hyprmoncfg-bar.json` and
   run `omarchy plugin enable crmne.hyprmoncfg --section SECTION --index INDEX`.
   For each other recorded entry, and whenever readback shows a different spot,
   run `omarchy bar move crmne.hyprmoncfg --section SECTION --index INDEX`.
   Restore each recorded inline setting with
   `omarchy bar set crmne.hyprmoncfg KEY VALUE` (add `--json` for non-string
   values). Re-read `~/.config/omarchy/shell.json` and require each recorded
   section, index and entry to match `hyprmoncfg-bar.json`.
4. Restore the service state field by field. If `hyprmoncfgd.enabled` says
   `enabled`, run `systemctl --user enable hyprmoncfgd.service`; if
   `hyprmoncfgd.active` says `active`, run
   `systemctl --user start hyprmoncfgd.service`. Leave the other state as
   recorded, then confirm `is-enabled` and `is-active` print the recorded values.
5. Restore the activation environment from `activation-env`. If it had a
   `GDK_SCALE=` line, set that value as `GDK_SCALE_PRIOR` and run
   `dbus-update-activation-environment --systemd GDK_SCALE="$GDK_SCALE_PRIOR"`.
   If it had none, run `systemctl --user unset-environment GDK_SCALE`; the D-Bus
   activation environment cannot unset a variable, so D-Bus-activated apps may
   keep the new value until the next login.
6. Run `hyprctl reload`, require empty `hyprctl configerrors`, and compare
   `hyprctl monitors -j` with `hyprctl-monitors.json` for the original
   geometry.

## Omarchy workspace policy

Omarchy owns workspace IDs, focused-monitor number navigation, and its stock
workspace widget. Since 4.6 it also owns display geometry natively through its
monitor settings UI and `omarchy-hyprland-monitor-*`. Haoshoku never edits
`monitors.lua`, a leftover `hyprmoncfg-monitors.lua`, or Omarchy's packaged
Lua/QML. Retire any live hyprmoncfg install first with the
[runbook below](#retire-hyprmoncfg-for-omarchy-46-native-monitors).

Only hostname **io** with device type **pc** selects `workspaces-io.lua` and
`workspace-monitors-io`. It uses five local slots per screen. Omarchy's internal
stride remains **ten**: a monitor in native block B owns IDs `B * 10 + slot`.
No block numbers are baked into Haoshoku. The TSV maps logical app favorites to
connectors and local slots; the Lua adapter uses `o.workspaces.workspace_id`,
and the shell adapter reads Omarchy's current state and checks live monitors.

| io monitor | Local slots | Preferred app action |
| --- | --- | --- |
| DP-1, center | 1 primary, 2 games/Omakade, 3 retained, 4 former global 8 | Meta+F1 primary; Meta+F2 Omakade |
| DP-2, left | 1 primary destination, 2 Ghostty, 3 Notion | Meta+F6 primary; Meta+F7 Ghostty; Meta+F10 Notion |
| HDMI-A-1, right | 3 former global 9, 4 Vesktop, 5 Teams/Telegram | Meta+F4 Vesktop; Meta+F5 Teams/Telegram |

Meta+Ctrl+F1/F2/F3 focus left/center/right on io. Meta+1–5 and their Shift and
Shift+Alt variants keep the stock focused-monitor actions. Only io unbinds the
corresponding 6–0 actions. Stock Tab and wheel navigation stay unchanged;
existing extra workspaces remain visible until they are migrated. This
is a five-slot usage policy, not a compositor capacity limit. Bare F9 dictation
is unchanged. No app actions are assigned to Meta+F3/F8/F9.

Other PC and laptop routes retain ten single-monitor slots, including favorites
6, 7, and 10. Their preferred shortcuts also use Meta+Fn. They select the internal panel when it is present, otherwise the
sole connected display. Multiple external displays without an internal panel
are ambiguous: helpers defer instead of guessing. No io count cap, portrait
layout, or three-monitor pinning is applied to an unknown host's PC fallback.

Persistent workspace rules include the resolved monitor so empty workspaces do
not depend on the focused screen at creation. Rules refresh when the native
block or resolved connector changes; a missing target emits no new rule.
Window-open routing resolves the current target, so disconnected screens do not
leave stale numeric placement rules. Missing roles, state, or monitor identity
cause shell app actions to fail without dispatching or launching. Login helpers
can be replayed after Omarchy initializes state. A game still launches when its
placement watcher has no safe target; placement resumes only for a validated
mapping. Toggling out of the gaming workspace returns to the previous
workspace. Special workspaces remain unchanged.

## Safe io deployment and session migration

Run these steps in the existing io session as its desktop user, after recording
a backup and client inventory. Do not run them on other hosts or from a root
home. Keep clients running throughout.

1. Record `hyprctl monitors -j`, `hyprctl workspaces -j`, `hyprctl clients -j`,
   `hyprctl binds -j`, and both native `monitor-workspaces*` state files. Back up
   and checksum every destination below, including absent-file markers. Pause
   other display writers. If `hyprmoncfgd.service` is still active, stop here and
   complete the hyprmoncfg retirement runbook below first.
2. Record `hyprctl getoption misc:disable_autoreload -j`, then set
   `hyprctl eval 'hl.config({ misc = { disable_autoreload = true } })'` and
   verify `hyprctl getoption misc:disable_autoreload -j` reports `true` before
   staging files. This prevents the file watcher from loading a partially staged
   combination. Keep a recovery terminal available. Verify hostname is `io`
   and the saved device type is `pc`; never fake hostname on another device.
3. Before installing anything, verify the checksummed backup includes
   `monitors.lua`. From the repository root, stage the complete overlay, role
   map, and all four helpers without asking the CLI to reload:

   ```bash
   env -u HYPRLAND_INSTANCE_SIGNATURE bun haoshoku.js --workspaces
   ```

   The affected destinations are `~/.config/hypr/hyprland.lua` (require wiring),
   `~/.config/hypr/haoshoku/{bindings,workspaces,
   primary_app,workspace_targets}.lua`, `~/.config/haoshoku/{workspace-monitors,
   primary-app,gaming.json}`, and `~/.local/bin/haoshoku-{special-workspace,
   primary-app,gaming-workspace,workspace-target}`. Existing custom primary-app
   and gaming settings are preserved. Inspect the root config’s `dofile`
   wiring: no hyprmoncfg loader block or `hyprmoncfg-monitors.lua` may remain.
4. **Before any reload, temporarily remove only the exact
   `require("hypr.haoshoku.workspaces")` line from `~/.config/hypr/hyprland.lua`.**
   Save and checksum the staged root config first; verify exactly one matching
   require was removed and no other file loads that workspace overlay. Keep
   autoreload disabled. This defers new persistent rules and window-open routing
   until the old session has migrated. In io's current native mapping, right slot
   3 is ID 3, which is still occupied on the center screen; loading the new rule
   first could pull that workspace onto the right screen. Check every desired
   persistent ID against the captured inventory for similar collisions.
   During this temporary state, custom Fn and special-workspace shortcuts and
   window rules are unavailable; Super+T also does nothing. Avoid launching apps
   or using custom shortcuts until step 7. Include any new client addresses in
   the migration plan before restoring the overlay.

   Inspect `monitors.lua` and confirm `hyprmoncfg-monitors.lua` is absent: no
   `o.workspaces.enabled = false`, no replacements of native workspace
   functions, and no global numbered monitor rules may remain. If they remain,
   stop here and restore from the backup. Haoshoku's runtime replay guard checks
   both filenames and defers while either contains those overrides. A reload
   resets runtime options: set `disable_autoreload` to `true` again with the Lua
   command and verify it before further file edits.
5. Re-read all monitors, workspaces, clients and native mappings immediately.
   Verify every captured client address is still on its original physical
   monitor before proceeding. A monitor re-add during a monitor change can
   move foreign-block workspaces to another screen; if any client moved, stop
   and reconcile its original screen from the inventory before step 6.
   **Native reconciliation can renumber occupied workspaces**, preserving their
   physical monitor and old local slot when free, or using a free slot on a
   collision. Thus old left 6/7/10 may temporarily become local 6/7/10; do not
   assume the original IDs survived or reuse a stale source ID.
6. For each captured workspace, resolve the destination with
   `haoshoku-workspace-target FAVORITE`: center old 1/2/3/8 use favorites
   1/2/3/8; left old 6/7/10 use 6/7/10; right old 4/5/9 use 4/5/9. Match sources
   by retained client addresses and physical monitor. Inspect destination
   occupancy and physical monitor first. Build the complete address-to-destination
   plan before moving anything, including unnamed clients. Never renumber
   `special:*`. Re-read live state before each operation because reconciliation
   or newly opened windows may have changed it.

   Skip identical IDs. Only when the target ID does not exist, and every client
   on the source belongs at that destination, rename the whole workspace in place
   with validated numeric `source_ws` and `target_ws`:

   ```bash
   target_ws="$(haoshoku-workspace-target "$favorite")"
   hyprctl dispatch "hl.dsp.workspace.change_id({ workspace = \"${source_ws}\", id = ${target_ws} })"
   ```

   `change_id` cannot target any existing workspace, even an empty one. When a
   target already exists on the correct physical monitor, inspect all occupants
   and move only the captured source clients by address into it:

   ```bash
   hyprctl dispatch "hl.dsp.window.move({ workspace = \"${target_ws}\", window = \"address:${client_address}\", follow = false })"
   ```

   Verify each address is still the captured client before moving it and confirm
   its resulting workspace and monitor afterward. If a target is on the wrong
   screen, contains clients assigned elsewhere, or the plan has a cycle, stop and
   resolve the plan from fresh inventory before proceeding. Never force-delete
   occupied slots 6–10 or close windows to make the bar look right.
7. Before restoring the overlay, verify every retained client is on its intended
   physical monitor and target slot, and every new persistent ID is absent or
   already on its intended monitor. In particular, old center ID 3 must be
   evacuated before enabling right slot 3. Restore the saved root require (after
   checking for intervening edits), then run `bun haoshoku.js --workspaces`;
   successful reload replays the primary app and owned Ghostty helpers. Confirm
   all client addresses are retained on their physical screens, io has only
   intended occupied local slots 1–5, the three bars have no foreign/duplicate
   labels, Fn actions target the table above, number/move/silent-move actions
   1–5 stay local, and 6–0 actions are absent. Check bare F9 and special toggles.
   Recheck `hyprctl configerrors` and native block state.
8. Restore autoreload to its recorded previous value with
   `hyprctl eval 'hl.config({ misc = { disable_autoreload = PREVIOUS_VALUE } })'`
   using the recorded Lua boolean, and verify it with `getoption`. Repeat the
   state/bind/client checks after the final reload and after a later monitor
   hotplug.

The original stock tray, world clock, Advanced Audio Control, stock Agents and
Pullbar-removal changes are preserved. Live UI, hardware hotplug, and native
reconciliation need verification on io.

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

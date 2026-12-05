## Omarchy bar

Requires Omarchy 4.6 or newer. Use `haoshoku --omarchy-bar` to apply
`configs/omarchy/bar.json`, and `haoshoku --omarchy-bar-backup` to capture the
live bar back into the repo.

The shipped bar sits at the top with a `glassy` background, the clock format
`ddd d MMM HH:mm`, and the native `omarchy.tray` whose drawer holds Galaxy
Buds, Display and No Sleep. Stock workspaces, media and Feishin stay on the
left; the Elsewhen world clock follows the main clock; stock Agents and
Advanced Audio Control stay on the right. `hyprmoncfg` is no longer on the bar.

Deploy never writes `~/.config/omarchy/shell.json`. It runs only Omarchy's own
commands, and only for what differs:

- `omarchy bar position` and `omarchy bar background`
- `omarchy bar put <id> --section <section> [--after <id>]` for missing
  widgets; it never runs `move`, so your own ordering and extra widgets stay
- `omarchy bar set <id> <key> <value>` for managed settings only
- `omarchy plugin disable xzat.tray` when that retired clone is active, which
  brings back the native tray

A widget counts as present when it, or an enabled clone of it, is on the bar.
After the commands, Haoshoku re-reads `shell.json` for a few seconds. If the
bar did not change (for example, no running `omarchy-shell` in a headless
session), the run reports a partial result instead of success, and full Arch
setup repeats it in its final summary. A declared widget whose plugin is not
installed is never put on the bar; the run reports it as partial and names the
plugin, so run `haoshoku --omarchy-plugins` first; a stale entry for that
plugin does not count as installed. Layout entries may be plain ids or objects;
both count as placed. Omarchy 4.6 can only set options on object entries, so a
managed setting on a plain-id entry (for example `"omarchy.clock"`) is reported
as partial until that entry is `{ "id": "omarchy.clock" }`. A second run with
nothing to change runs no bar commands.

Backup writes the schema-v2 file: position, background, the declared widgets in
their live order, and values for the declared settings keys. Personal clones
map back to their source (`xzat.agents` becomes `omarchy.agents`); clones that
are themselves in `common/omarchy-plugins.json`, such as `ssupt.audio-control`,
stay as they are. Live-only widgets such as `omarchy.mv7plus` are listed in a
warning, not added. Haoshoku no longer ships the `xzat.tray` plugin; an
existing copy in `~/.config/omarchy/plugins/` is left alone.

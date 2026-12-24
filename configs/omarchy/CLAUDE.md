# configs/omarchy/

Haoshoku owns the behavior overlays in `haoshoku/*.lua`. Omarchy 4 loads these
modules through explicit `require()` calls after its defaults; do not reintroduce
Omarchy 3 `source =` lines in `hyprland.conf`. The require wiring is maintained by
the Omarchy workspace configurator, not by the overlay modules themselves.
Push-to-talk dictation uses Omarchy's stock Right Alt (`Alt_R`) hold. Haoshoku
ships no dictation overlay: on io/iobook the dictation helper retires any deployed
`haoshoku/dictation.lua`, its require, and Omarchy's legacy F9 hold line from
personal `bindings.lua`. Superwhisper native hold stays `none`.

Omarchy remains the owner of applying appearance and core defaults.
`appearance.json` may select a public theme revision, a background within that
theme, a font, and exact legacy revisions eligible for recoverable replacement;
the appearance helper must hand those values to Omarchy's own commands rather
than copying generated current-theme state. Outside the
[narrow appearance carve-outs](#narrow-appearance-carve-outs), do not add theme,
wallpaper, Waybar, Walker, terminal, lock-screen, animation, decoration, or other
visual settings to the Haoshoku Lua overlays. Defaults MAY be displaced when a
two-key toggle needs the slot, but every distinct `hl.unbind()` literal must have
exactly one corresponding `keybinding-swaps.json` entry whose `hl_unbind` value is
the exact call emitted by the Lua (an `o.rebind` counts as its unbind).

## Omarchy 4.6 binding rules

Workspace deploy and `--3-4-migrate` refuse before any write unless Omarchy is
4.6+ and the Files capability (`omarchy-launch-files`,
`omarchy-launch-files-cwd`, `folio`) is complete.

- **`o.rebind` for same-key overrides.** When a Haoshoku binding replaces a
  stock chord on the same key, use `o.rebind(chord, description, action)`; it
  unbinds the stock binding first. Its registry entry still records
  `hl_unbind` as `hl.unbind("<chord>")` with reason `reclaimed_by_overlay`.
  Never leave an `o.bind` on a stock chord without a preceding unbind:
  Hyprland fires both bindings.
- **Declarative actions.** Prefer Omarchy's action tables over shell strings:
  `{ omarchy = "files" }`, `{ tui = "lazydocker" }`,
  `{ launch = "zeditor --new" }`.
- **Do not restate stock.** Delete any override identical to Omarchy stock; it
  then inherits stock gates such as `o.preinstalled_bindings_enabled()`.
  `SUPER + ALT + SHIFT + F` stays stock `{ omarchy = "files-cwd" }`.
- **Stock chord matching.** `src/common/omarchy_binds.js` reads stock binds,
  including `o.rebind`, `o.bind_toggle`, `keyboard.key("SLASH")`, locals such as
  `local slash`, and numeric loops. Use it, not ad-hoc regexes.

Documented exceptions to `o.rebind` and declarative actions:

- Cross-key relocations keep `hl.unbind` plus `o.bind` on the new chord: only
  `T` (T3 Code). `F` and `J` use `o.rebind` plus `o.bind` in `workspaces.lua`;
  `Shift+X` stays unbound in `bindings.lua`.
- Unbind-only blocks stay `hl.unbind`: they guard overlay hazards.
- `haoshoku-chromium-flux` web apps keep their shell commands, because
  `{ webapp = ... }` would break the Brave profile and window-class contract.
- X Post keeps launch-only `omarchy-launch-webapp`: it opens a one-shot composer.

`keybinding-swaps.json` remains schema version 2. Preserve this reason taxonomy:

- `displaced_by_workspace_toggle`: a workspace toggle takes the stock key and the
  stock dispatcher is moved to the documented modifier chord.
- `displaced_by_app_launcher`: an application launcher takes the stock key and the
  stock dispatcher is moved to the documented modifier chord.
- `relocated_to_different_key`: the owner deliberately moves a dispatcher to a
  different key while leaving the displaced slot vacant.
- `superseded_by_workspace_toggle`: a workspace toggle wholly replaces the stock
  action rather than relocating it.
- `reclaimed_by_overlay`: the overlay unbinds and then intentionally recreates the
  same user-facing binding.
- `deleted_by_user`: the stock binding is intentionally suppressed without a live
  replacement.

For `relocated_to_different_key`, always record the complete `moved_to`,
`moved_to_dispatcher`, and `moved_to_arg` fields. The registry must let a reader
trace the vacated stock key directly to the live destination. This exception
applies only to a deliberate cross-key relocation; it is not the service-scrub
form below.

When the user asks for a service to be scrubbed from the repository, its swap
keeps the stock dispatcher but records `<removed>` for `previous_binding`'s
argument and `moved_from_arg`, with `previous_binding_redacted: true`. Recover
current Omarchy stock bindings with `omarchy menu keybindings --print`, which
prints tab-separated bindings; only the service argument is redacted, never the
dispatcher. A relocation in `bindings.lua` claimed by both workspace variants,
such as `SUPER + F`, uses `displaced_by_workspace_toggle` instead.

## Monitor ownership boundary

Haoshoku NEVER writes `monitors.lua` or a leftover `hyprmoncfg-monitors.lua`.
Since Omarchy 4.6, monitor discovery, layout and `GDK_SCALE` belong to
Omarchy's native monitor settings; Haoshoku no longer installs or feeds
hyprmoncfg. Omarchy owns workspace numbering and switching. `workspaces.lua`
reclaims only `SUPER + code:10` to `code:16` (1 to 7): each runs Omarchy's own
`o.workspaces.focus` first, then opens or brings that slot's app through
`M.go_to`. Keep the literal `o.rebind` lines, one registry entry each, and never
launch from a workspace change, because scrolling and Tab must only switch. The
overlays never set `GDK_SCALE`; display scaling belongs to Omarchy's native
monitor settings. The overlays must not set scaling environment
variables: a global `GDK_SCALE` forces every GTK and XWayland client to one fixed
factor regardless of per-monitor scale.

`workspaces.lua` is the only workspace policy, shared by every desktop. It
reads monitor geometry and transforms but never sets them: Omarchy's native
monitor settings retain sole ownership of monitor discovery, geometry,
transforms, and scaling. It only chooses which app slot belongs to which
monitor (leftmost, middle, rightmost by `x`) and lays out portrait rows on
monitors at an odd transform. Omarchy owns dynamic ten-ID block allocation
through `o.workspaces.workspace_id`. Never reintroduce per-host variants,
connector tables or bash resolvers.

## Shell ownership boundary

Unlike generated monitor Lua, which has an exclusive external owner and Haoshoku never
writes, `shell.json` has NO exclusive owner: Omarchy's shell co-writes it. On
Omarchy 4.6+, Haoshoku never writes `shell.json` at all. `--omarchy-bar` reads
it, then converges the schema-v2 `bar.json` here through Omarchy's own CLIs:
`omarchy bar position|background|put|set` and `omarchy plugin disable`. It never
runs `omarchy bar move`, so personal ordering, upstream widgets such as
`omarchy.mv7plus`, and undeclared widget keys such as `omarchy.elsewhen.cities`
survive. A declared widget is satisfied by its id or by an enabled clone of it
(`xzat.agents` for `omarchy.agents`); managed settings are set on that effective
id. The retired `xzat.tray` clone is the exception: it is disabled so the native
`omarchy.tray` returns. Success needs a bounded read-only readback; otherwise
the result is `refused` with `partial: true`.

`bar.json` keeps portable source ids: `schemaVersion: 2`, `position`,
`background`, `widgets` by section (`left`, `centerBegin`, `center`,
`centerEnd`, `right`, `tray`), and `settings` by widget id. Every
non-`omarchy.*` widget must be in `common/omarchy-plugins.json`.
`--omarchy-bar-backup` maps undeclared clones back to their source, keeps
declared clones such as `ssupt.audio-control`, and only warns about live-only
widgets. Haoshoku no longer bundles `xzat.tray`; an existing copy under
`~/.config/omarchy/plugins/` is left on disk.

## Window-class and workspace contracts

Placement and overlay membership compare window classes with exact string
equality, never Lua patterns: Brave app classes contain `-`. Placed roles are
Notion `notion`, Ghostty `com.haoshoku.ws7` (never the
generic `com.mitchellh.ghostty`), T3 Code `com.t3tools.T3Code`, Zed
`dev.zed.Zed`, Omakade `io.github.tsouth89.Omakade`, `vesktop`,
`teams-for-linux` and Telegram `TelegramDesktop` / `org.telegram.desktop`.
Overlay members are 1Password `com.onepassword.OnePassword` / `1Password` /
`1password`, Spotify, Signal, WhatsApp `brave-web.whatsapp.com__-Default`,
the four Brave streaming apps (`brave-www.jiohotstar.com__-Default`,
`brave-reanime.to__home-Default`, `brave-www.fancode.com__-Default`,
`brave-www.twitch.tv__-Default`) and Steam `steam` / `Steam`. Read windows with
`hl.get_windows()`; `hl.get_clients` is not an Omarchy 4.6 API.

The `browser-flux` overlay has one member, Ardia (`ardia`). Little Ardia
(`ardia-little`) stays independent even when it shares Ardia's process.
The Brave Origin fallback retains `--class=chromium-flux`. Keep that exact
Wayland class to avoid a registry migration and duplicate-class conflicts.

WhatsApp and the four Brave Origin streaming overlays (`JioHotstar`,
`Re:ANIME`, `FanCode`, `Twitch`) are the only managed web apps. WhatsApp opens
through `haoshoku-chromium-flux` in the communication overlay or from
`SUPER + SHIFT + ALT + G`. The four streaming overlays are bound on
`SUPER+J` (JioHotstar), `SUPER+R` (Re:ANIME), `SUPER+F` (FanCode), and
`SUPER+SHIFT+T` (Twitch), with their opaque `1.0` override rule applied last
after Brave glass and fullscreen/split relocated to
`SUPER + CTRL + SHIFT + F/J`, because Ardia on Linux still has Widevine DRM
issues. `YouTube`, `Netflix`, `Crunchyroll`, `X`, and all other non-streaming
PWAs are retired; use Ardia tabs or Top Apps for those sites.

Steam stays in `special:steam`. Only the main window (`title = "^Steam$"`)
tiles, overriding Omarchy’s stock floating rule; secondary Steam windows float
without centering, so menus and hover tooltips stay at the pointer. Game windows use the process-tree watcher in
`haoshoku-gaming-workspace place`, not class rules. Gaming is middle slot 2;
the script keeps the legacy role map's monitor until the live compositor's binds
show the `Toggle gaming slot 2` description (`CUTOVER_BIND_DESCRIPTION` in the
script). Keep both strings identical. `workspaces.lua` writes no files while
parsed. Numeric workspace rules may be shared with stock or user rules: never
disable them, only merge `persistent = false`. Login policy lives in
`~/.config/haoshoku/gaming.json`; the `-- Steam lives in special:steam` comment
is the anchor `--gaming-*` reconciliation patches after. App routing resolves
at window-open time, including after hotplug; `monitor.removed` work is always
deferred by a timer. `SUPER+Return` keeps `xdg-terminal-exec`.

Retired with OM-4, and not to be restored: `haoshoku-special-workspace`,
`haoshoku-workspace-target`, `haoshoku-primary-app`, `workspace_targets.lua`,
`primary_app.lua`, `workspace-monitors-*`, `voa_desk.lua`, the Haki and agents
workspaces, and the `SUPER+F1..F10` favorites. Deploy backs
those files up to `~/.config/haoshoku/backups/` before pruning them, and only
once no caller remains and a running Hyprland reloads cleanly.

## Narrow appearance carve-outs

One appearance carve-out is **`hooks/theme-set.d/`**: its post-processing hooks
run AFTER Omarchy sets a theme. They do not author Omarchy appearance; they adjust
downstream artifacts that Omarchy generates.

`workspaces.lua` permits two kinds of browser appearance rules:

- Profile-identifying `border_color` rules must match an exact Haoshoku-owned
  profile class (currently only `chromium-flux`).
- Aurora glass sets opacity to `0.88` when active and `0.84` when inactive
  for Brave web apps matching `^brave-.*__-Default$`. Apply the override for
  the four Brave streaming apps last so video stays fully opaque (`1.0` in
  both states).
- `ardia` and `ardia-little` stay fully opaque (`1.0` in both states).
  Ardia's Wayland subsurface sets an opaque region that leaves a translucent
  strip when the sidebar collapses under any opacity below `1.0`.

All other opacity, blur, decoration and theme settings stay with Omarchy.

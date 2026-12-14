## Omarchy plugins

On Arch-family desktops, Haoshoku installs the plugins listed in
[`common/omarchy-plugins.json`](../common/omarchy-plugins.json). Except for
Meeting Recorder, setup runs `omarchy plugin add <url> --enable --yes` at
the repository's current default branch HEAD.
An entry may declare `disableOnInstall` to switch off a stock
widget it replaces. That list is applied only when Haoshoku first creates the
plugin and is never re-applied, so a user can re-enable a displaced widget
without a later Haoshoku run overriding the choice. Every run otherwise
reconciles manifest plugins back to installed and enabled. If
`omarchy plugin list --json` cannot provide a trustworthy snapshot, the helper
performs no plugin work and returns `snapshotUnavailable: true`; the
side-effect-free manual-auth checklist is still printed.

Vitals (`io.github.woogy7.vitals`) occupies the system-monitor slot in the
center of the bar, replacing BattleStation (`io.github.vk2r.battle-station`),
which itself replaced `dizziee.system-stats`. The bar shows a chip icon;
clicking it opens a tabbed btop-style panel covering CPU (per-core usage and
temperature, frequency, fans, package power), memory, disks (including NVMe
temperatures), network, GPU (busy %, clocks, temperature, power, VRAM),
every machine sensor, and a sortable process list with terminate/kill
actions. Its Python collector is standard-library only and runs only while
the panel is open, so a closed panel costs nothing. Haoshoku never
uninstalls plugins, so existing machines keep the old BattleStation files
until they are removed manually with
`omarchy plugin remove io.github.vk2r.battle-station`.

Advanced Audio Control (`ssupt.audio-control`) adds per-app audio routing, so
Spotify can play through a USB speaker while other apps use headphones. It
replaces the stock audio widget in the same bar slot; stock `omarchy.audio` is
disabled on first install. To remove it, run
`omarchy plugin remove ssupt.audio-control`, then
`omarchy plugin enable omarchy.audio`. Haoshoku reruns restore the default
plugin and bar layout; for a lasting change, also remove its manifest entry and
restore `omarchy.audio` in `configs/omarchy/bar.json`.

Meeting Recorder (`Meta+Alt+R`) transcribes locally. Setup verifies the
[pinned commit](../src/helpers/install_meeting_recorder.js) of
[the fork](https://github.com/axatbhardwaj/omarchy-meeting-recorder) before
running `cargo build --release --locked`. It links the cached build into
`~/.local/bin`, registers the desktop and MIME files, and replaces the old
`/usr/share` widget link even when enabled. Keep `~/.local/bin` ahead of
`/usr/bin` if the old package is still installed. After resolving a build
or file conflict, rerun `haoshoku --omarchy-plugins`.

The fork uses Superwhisper's installed Cohere Transcribe model for meetings
and imports. It runs the local recognition worker directly, independently of
dictation, and never falls back to Cloud. Setup requests the 1.56 GB model
if missing. Check `superwhisper models show` for `cohere-transcription`
before your first meeting. Setup preserves explicit local model choices and
backs up the recorder config before removing the old Haoshoku action.
Automatic chapters still send transcript text to the configured agent.

Superwhisper is the desktop dictation backend on io (`pc`) and iobook
(`laptop`). Setup uses `omarchy-install-dictation-superwhisper --background`
only when Superwhisper is absent. Each desktop dictation run enables
`superwhisper.service`, selects Cloud with `superwhisper models select cloud`
and selects the backend with `omarchy-dictation-use superwhisper`. Its native
hold shortcut is set to `none` to avoid a duplicate push-to-talk action.

Push-to-talk is Omarchy's stock Right Alt (`Alt_R`) hold; `Alt + Space`
toggles. Haoshoku no longer binds F9. On io and iobook setup retires the old
F9 hold: it removes `require("hypr.haoshoku.dictation")` from
`~/.config/hypr/hyprland.lua`, moves `~/.config/hypr/haoshoku/dictation.lua`
to a `.bak.<time>` copy, and drops only Omarchy's exact legacy F9
`o.bind_hold(...)` line from personal `~/.config/hypr/bindings.lua`. Changed
files receive backups; other personal bindings stay intact. An active Hyprland
session reloads only when something changed.

Speech Orb is retired from the manifest and managed bar. The dictation helper
also disables an installed, enabled orb through
`omarchy plugin disable io.github.nodrej.speech-orb`, and disables/stops a loaded
`voxtype.service` without removing its package, configs or downloaded models.
This retirement runs on engineering workers too, but iobox, iosatellite,
unknown hosts and Debian/VPS never receive the desktop backend.
T3 voice settings and models remain independent and unchanged.

For a focused migration, call `configureOmarchyDictation()` from
`src/helpers/configure_omarchy_dictation.js` in the target user's Omarchy session;
check its `ok` result. It needs the user's graphical-session environment for
native plugin IPC and Superwhisper. Do not rerun an entire profile just for
speech migration. Validate microphone recording, transcription and paste in a
real app separately; automated fixtures do not establish end-to-end audio.

These plugins run as arbitrary, unsandboxed code inside the long-lived
omarchy-shell process — the same risk Omarchy's own CLI warns about when
adding plugins manually. The `--yes` flag is passed deliberately so setup
stays unattended and non-interactive; this also suppresses Omarchy's
per-plugin confirmation/warning prompt, so only add this manifest to
machines where you trust and have reviewed those repositories. Plugins
that need manual setup afterwards (API tokens, OAuth, device pairing) are
printed as a manual-auth checklist after installation.
The Galaxy Buds plugin is installed from `aislandener/galaxy-buds-control` and
reports Bluetooth pairing in that checklist; it requires no credentials.

The saved bar uses stock `omarchy.workspaces` and `omarchy.agents`. Decent
Workspaces and Pullbar's pull request counter are absent from both the layout
and install manifest, so reruns do not reinstall or re-enable them. Existing
plugin files are retained.

The full Arch setup still deploys the `~/.local/bin/omarchy-agent-usage-update`
wrapper. It scopes the Omarchy 4.0.0 Codex collector's retired `-a untrusted`
compatibility translation to usage refreshes; ordinary Codex commands still
execute the user's normal binary unchanged.

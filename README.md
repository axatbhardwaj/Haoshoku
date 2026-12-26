<p align="center">
  <img src="icons/haoshoku-readme.gif" alt="Haoshoku" width="100%">
</p>

# Haoshoku: Color of the Supreme King

Haoshoku is a personal, modular setup toolkit for Arch-family desktops and
Debian servers. Its desktop path is designed around Omarchy: Haoshoku installs
applications and portable developer configuration while Omarchy remains the
owner of the desktop experience. The desktop path requires Omarchy 4
(Quattro) or newer; Omarchy 3 is no longer supported.

## Install

On Linux x64 or arm64, install the compiled CLI and its runtime assets:

```bash
curl -fsSL https://axatbhardwaj.xyz/haoshoku | bash
haoshoku --os arch
```

Bun is not required to install or run this CLI. The installer needs Bash,
curl, tar, and standard Linux coreutils. It stores each version beside
`~/.local/share/haoshoku`, swaps that symlink atomically on updates, and links
`~/.local/bin/haoshoku`. Add `~/.local/bin` to PATH if the installer warns.
Run the same one-liner again to update. Individual setup commands may install
tools that have their own runtime requirements, including Bun for Axstack.

Set `HAOSHOKU_HOME` to override the install location. For offline installation,
use `HAOSHOKU_TARBALL=file:///absolute/path/haoshoku-linux-x64.tar.gz bash install.sh`.
`HAOSHOKU_BASE_URL` overrides the release download directory.

For development, clone the repository and use Bun:

```bash
git clone https://github.com/axatbhardwaj/haoshoku.git
cd haoshoku
bun install
bun link
haoshoku --os arch
```

`bun haoshoku.js --os arch` works without creating a global link. The legacy
`--os cachyos` spelling is accepted with a deprecation warning.

### Restore Vicinae on an Omarchy desktop

Install [stock Vicinae](https://docs.vicinae.com) at `~/.local/bin/vicinae`.
An executable symlink to an extracted AppImage works too. With `omarchy` on
PATH, run `haoshoku --vicinae` as your desktop user. This opt-in command skips
existing files and refuses symlinked destinations, engineering workers and
the fleet server. It never runs Vicinae or OpenCode, downloads software
or starts services.

The restore fills missing settings, the Omarchy theme template, the systemd
user unit and the application launcher. All four launcher actions use the
current home directory. For compatibility with Bun and desktop launchers,
the command refuses home paths containing control characters, backslashes,
`%` or `=` before writing any files. Spaces, quotes, dollar signs and
backticks are supported. To replace a customized file, back it up and
move it aside before rerunning.

- [Portable settings](configs/vicinae/iobook.json) configure no AI provider.
- Only a host named `io` with `opencode` already on PATH selects
  [Quick AI](configs/vicinae/io.json). No credentials, conversations,
  extensions or databases are included.

Finish the setup manually using the default Omarchy paths.

1. Reapply your theme from the Omarchy menu to render
   `~/.config/omarchy/themed/vicinae.toml.tpl`. Link the generated file so
   future palette changes follow Omarchy. If a link or file already exists,
   inspect it before changing it.

   ```bash
   theme="$HOME/.local/state/omarchy/current/theme/vicinae.toml"
   mkdir -p "$HOME/.local/share/vicinae/themes"
   test -f "$theme" && ln -sT "$theme" "$HOME/.local/share/vicinae/themes/omarchy.toml"
   ```

2. Merge the [two shortcut lines](configs/vicinae/vicinae-shortcuts.lua)
   into your existing Hyprland Lua bindings where Omarchy's `o` is in scope.
   **Super + Space** toggles Vicinae and **Super + Alt + Space** opens the
   Omarchy menu. Haoshoku leaves your bindings untouched.

3. After reviewing `~/.config/systemd/user/vicinae.service`, enable it in
   your graphical session.

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now vicinae.service
   ```

### Axstack package

Run `haoshoku --axstack` with Bun >= 1.3.14 on PATH to install or update
only the Axstack npm package. Haoshoku verifies the registry SHA-512 before
extracting a download, then checks the package name, bin entry and exact
version before switching `~/.local/bin/axstack` atomically. Releases live in
`~/.local/share/axstack/releases/<version>`. A failed upgrade leaves the
previous shim in place. Newer releases and same-version custom builds stay
in place and must pass verification.

Both Axstack flags require real directories at `~/.local` and `~/.local/bin`
when those paths exist. If either is a symlink or file, both commands exit 1
and report the shim as `unknown`. Haoshoku stops at that path without
following the link, running the shim or contacting the registry. Use real
directories and retry, or keep the layout and manage Axstack separately.

For a Bun global installation, Haoshoku recognizes the absolute link from
`~/.local/bin/axstack` to `~/.bun/bin/axstack` and Bun’s relative link to
`../install/global/node_modules/axstack/bin/axstack.js`. It checks the package
and runs the shim with `--version` without replacing either link. If the
global version is older, `--axstack` stops. Upgrade with
`bun add -g axstack@latest`, then run `haoshoku --axstack-check`.
Haoshoku leaves unrecognized links untouched.

Run `haoshoku --axstack-check` for a read-only check of the shim, its
package binding and `axstack --version`. It never fetches a release or
creates or prunes run logs. Neither flag installs skills, configures
harnesses or providers, edits instructions, prepares T3, manages Axstack Now,
deploys fleet routing, builds tools or starts workflows.

### T3 prerequisites

On Arch/Omarchy, desktop and engineering-worker setup explicitly selects
`aur/t3code-bin`, so an older Omarchy repository package cannot win the lookup.
An already installed desktop below 0.1.0, prerelease or unknown version is held;
Haoshoku prints `yay -S aur/t3code-bin` (or the selected helper) for a backed-up,
operator-controlled replacement. Unrelated packages continue.

The stable desktop package can ship only `t3code`; setup does not assume it also
provides `/usr/bin/t3`. When T3 service setup needs CLI preparation,
Haoshoku installs supported `t3@latest` under `~/.local`
or reuses a genuinely available stable package-owned CLI. Standalone
`--tailscale-t3` retains its strict origin/version/runtime guards. Arch lists
include `nodejs` and `npm`; the selected Node runtime must meet ^22.16, ^23.11 or
>=24.10 on the service PATH, including mise shims. Arch never runs the Debian
Node bootstrap. A missing or incompatible prerequisite reports incomplete setup.

Only the exact old managed `/usr/bin/t3-nightly` alias or a verified local npm
install can migrate after origin/version checks. npm replacement is staged and
verified before switching the alias; a failed installation preserves it.
Unmanaged executables, custom links and fleet archive aliases remain unchanged;
CLI preparation and service migration hold them until explicitly selected by
the operator. Unknown/newer CLI
versions and unsupported runtimes hold migration, and installing stable over an existing nightly
package or unmanaged desktop remains a bounded T3 package hold. The
[single-server preflight](README/debian-server.md#t3-single-backend-preflight)
holds service setup if a detected desktop lacks preferences. Haoshoku leaves
desktop and provider settings unchanged.

Arch and Debian setup still install the Claude and Codex CLIs and report
installation failures. Axstack manages harness settings. Haoshoku leaves
existing status lines and Claude gitignore files in place. The retired
`--claude`, `--claude-update`, `--claude-backup`, `--codex` and
`--codex-backup` options exit 2 before setup or logging.

## Arch and Omarchy behavior

[Read this section](README/arch-and-omarchy-behavior.md#arch-and-omarchy-behavior).

## Omarchy appearance

[Read this section](README/omarchy-appearance.md#omarchy-appearance).

## Omarchy plugins

[Read this section](README/omarchy-plugins.md#omarchy-plugins).

## Omarchy bar

[Read this section](README/omarchy-bar.md#omarchy-bar).

## Omarchy doctor

[Read this section](README/omarchy-doctor.md#omarchy-doctor).

## Agent and orchestration policy

Axstack owns shared instructions. Haoshoku rejects `--agents`,
`--agents-backup` and the former rule patch script (plan, deploy and rollback)
with exit code 2 before setup. Existing instruction files stay in place.

Verify all five Axstack installations before deploying this change. Context
migration is a separate operation. Haoshoku does not start it.

T3 native main UI thread balancing stays enabled. The explicit worker
`environmentId` determines execution separately. iobook remains an access point
for workload placement. See [iobook T3 access](README/iobox-profile-and-fleet.md#iobook-t3-access)
for the service setup. Haoshoku retains host identity, SSH and T3 pairing
through `configs/fleet.json`. Axstack reads worker routing from
`~/.config/axstack/fleet-routing.json` with a read-only fallback to
`~/.config/haoshoku/fleet-routing.json` during migration. Haoshoku leaves
custom routing and backups untouched.

T3 Code owns agent orchestration. Claude/Codex runtime state and
`settings.json` remain machine-local.

### Collector schedule selection

Use Axstack quota selection to choose a model, then configure the collector
and its recurrence in T3 Code’s native scheduler. Haoshoku no longer ships
or installs the selector. Rerunning `--scripts` preserves existing copies
and schedule opt-ins. No timer is added.

### Current reconciliation and authority

The approved [setup reconciliation r2 and Claude/Codex addendum](docs/specs/2026-10-07-setup-reconciliation-r2.md)
remain the implementation baseline for [#63](https://github.com/axatbhardwaj/Haoshoku/issues/63)
and [#65](https://github.com/axatbhardwaj/Haoshoku/issues/65)/[#66](https://github.com/axatbhardwaj/Haoshoku/issues/66).
The subsequent instruction to complete the work and release authorizes the T3
driver to complete reviewed merges and the GitHub, npm and Linux binary release
after T1–T7. It supersedes the historical human-only merge and no-release gates
in dated specs and plans. Their original bodies and approvals remain historical.
Release authorization does not authorize installation, migration or configuration
on live hosts. See the [runbook's current gate](docs/runbooks/axstack-migration.md#release-and-execution-gate).

T1–T7 are merged for 12.3.0. Repository tests and package checks establish source behavior.
They do not prove publication, live Debian compatibility, desktop pairing,
Executor authentication or future T3 session inheritance. The 12.3.0 changelog
records merged changes; the driver verifies tag, npm and Linux binary publication
separately. Live installation and migration remain deferred.

### Existing-host migration

Haoshoku no longer installs, configures, or launches Paseo. Existing hosts keep
these artifacts until you remove them manually:

- `paseo-daemon.service` and `~/.paseo`;
- the `@getpaseo/cli` install and the `paseo-bin` desktop package;
- upstream Paseo skills;
- `~/.hermes/plugins/paseo-review-relay` and its data at
  `~/.hermes/plugin-data/paseo-review-relay`;
- `~/.local/bin/hermes-relay`;
- `~/.config/haoshoku/{hermes-relay,paseo-tasks,paseo-schedules}.json`.

Retiring these host artifacts needs a separate manual migration after checking
active consumers and preserving private recovery data. Normal and repeated
setup leaves existing skill directories, managed links, and theme preferences
untouched. Any existing-host skill migration is manual and separately scoped.

### Retired skill commands

Haoshoku no longer installs Matt Pocock skills or visual-explainer, and no
longer provides skill inventory, agent-skill sync, or theme configuration.
`--skills`, `--skills-update`, `--skills-list`, `--agent-skills`, and
`--explainer-theme <theme>` exit nonzero with guidance before setup runs.
The whole legacy `--agent-skills` route is retired, including archive/unlink
and sync behavior. Boolean, value-bearing `--flag=value`, malformed and combined
retired forms are refused before logging or setup; they cannot fall through to
full OS setup. Manage independent skills separately; use `haoshoku --axstack`
for the Axstack package only. Existing user-owned skills and configuration remain in place.

### Retired service and watcher commands

Claude Remote Control, Claude stay-awake, and PR watch are retired from future
Arch and Debian setup. `--claude-remote-control`,
`--claude-remote-control-backup`, `--claude-stay-awake`,
`--claude-stay-awake-backup`, `--pr-watch`, and `--pr-watch-backup` exit nonzero
with guidance before logging or setup runs. Manage existing services and
watchers separately; normal and repeated setup leaves their scripts, units,
enablement links, state, and Claude acceptance settings untouched.

### Retired monitor commands

Omarchy 4.6 manages monitor mode, position, scale, rotation, hotplug and
`GDK_SCALE` natively, so Haoshoku no longer installs, enables or imports
hyprmoncfg. `--monitors` and `--hyprmoncfg-backup` exit 2 with guidance before
logging or setup runs; use the Omarchy monitor settings UI or
`omarchy-hyprland-monitor-*` instead. Setup leaves existing hyprmoncfg installs
untouched; retire them on a live host with the
[rollback-safe runbook](README/omarchy-workspaces.md#retire-hyprmoncfg-for-omarchy-46-native-monitors).

## Gaming

Accepting the gaming prompt installs a portable Arch gaming base:

- Steam
- GameMode and its 32-bit library
- Gamescope
- MangoHud and its 32-bit library
- ProtonUp-RS

On Omarchy, Haoshoku also invokes Omarchy's GPU-aware helper for the correct
32-bit Vulkan/NVIDIA libraries. Other Arch distributions are not given guessed
GPU packages.

## Bash additions

The managed fragment exposes both package-installed Bun and a user installation
under `~/.bun/bin`, and provides guarded initialization for Starship, direnv,
zoxide, thefuck, pyenv, and Conda, plus the aliases formerly kept in the Fish
configuration. Machine-local secrets can be stored in
`~/.config/haoshoku/secrets.bash`; that file is never copied into this repo.

## One-shot configuration

```bash
haoshoku --server-t3-code
haoshoku --server-executor https://axat-vps.tail140c22.ts.net
haoshoku --device-type laptop
haoshoku --device-type iobox
haoshoku --device-type iosatellite
haoshoku --fleet-ssh
haoshoku --kde-connect-commands
haoshoku --audio
haoshoku --audio-backup
haoshoku --mimeapps
haoshoku --mimeapps-backup
haoshoku --ardia
haoshoku --ardia --allow-db-refresh
haoshoku --darkline
haoshoku --gh-stack
haoshoku --worktree-cleanup
haoshoku --workspaces
haoshoku --gaming
haoshoku --gaming-split-lock
haoshoku --gaming-steam-autostart disabled
haoshoku --gaming-omakade-autostart enabled
haoshoku --omarchy-plugins
haoshoku --omarchy-bar
haoshoku --omarchy-bar-backup
haoshoku --omarchy-doctor
haoshoku --omarchy-appearance
haoshoku --discord-theme
haoshoku --3-4-migrate
```

On Omarchy 4.6, `haoshoku --workspaces` deploys one `workspaces.lua` for every
desktop. It places apps by where each monitor physically sits: leftmost Notion
and the dedicated Ghostty, middle T3 Code, Zed and gaming slot 4, rightmost
Vesktop, Teams and Telegram. `Super+O`, `M`, `G` and `S` open the 1Password,
music, communication and Steam overlays. Meta+numbers keep stock
focused-monitor navigation. See
[workspace policy and migration](README/omarchy-workspaces.md) for the 1- and
2-monitor layouts, overlays, legacy-file retirement and the io check.

**Darkline** is the default PDF viewer on the four Arch axnet hosts: io,
iobook, iobox and iosatellite. Setup installs Darkline and its CLI on those
hosts and the static CLI on axat-vps (Debian). It verifies Anomaly's Ed25519
signature and the selected download's SHA-256 before installing.

Use `haoshoku --darkline` to install or repair Darkline on its own. Run
`haoshoku --mimeapps` to apply the PDF default and fix launchers that quote
a safe executable path after a Darkline update.

**Ardia** opens default browser links through `haoshoku-browser.desktop` on
all four Arch hosts: io, iobook, iobox and iosatellite. axat-vps (Debian) gets
no browser. On Omarchy desktops, `Super+B` opens Ardia in
`special:browser-flux`. A link opens as a tab in the most recent Ardia window.
If that window is on screen on another monitor it stays there; otherwise it
moves into the overlay, which shows on the focused monitor unless it is already
open on another one.
Workers have no `workspaces.lua` and no `Super+B`, so the router only focuses
the existing Ardia window. Setup, `haoshoku --mimeapps` and `haoshoku --ardia`
set Ardia's `openLinksInLittleArdia` to `false` in
`~/.config/ardia/config.json`, so links skip the Little Ardia popup. Little
Ardia stays separate. The signed `[ardia]` pacman repository supplies
`ardia-bin` on x64, and an Omarchy `pre-refresh-pacman.d` hook keeps the repo
across refreshes. A worker switches its default only when `ardia` or
`brave-origin` is runnable; otherwise setup warns and keeps the old default.
An existing `~/.config/hyprland-mimeapps.list` keeps `omarchy-browser.desktop`
but has any other browser default routed to `haoshoku-browser.desktop`.

When `notion-desktop` is installed, a Notion page link opened from another app
goes to the native Notion app instead of Ardia. That covers links under `/p/`,
which Notion copies today, and `notion.so/Title-ID`. Older
`notion.so/workspace/Title-ID` links stay in the browser, because Notion's chat
and agent links look the same. So do sign-in, public site and private-window
links, and links clicked inside Ardia.

Once a link has been handed to the app, opening the same page or task ID again
within 5 seconds uses the browser, which also stops a link that Notion sends
straight back from bouncing between the two. If Notion sends a task such as
`ENG-123` back under its page ID, it can open in the app once more. Two opens at
the same instant can both reach the app.

`haoshoku --ardia` runs only that install and then the link setting on an
Arch-family host; elsewhere it exits 2. It never syncs pacman's databases:
when `[ardia]` is missing or not synced yet it exits 1 untouched. Run full
setup, or upgrade the system first and pass `--ardia --allow-db-refresh`.
It also exits 1 if the install fails, finds an unmanaged `/usr/bin/ardia`
or cannot write a valid Ardia config, and writes no config without a real
install. Ardia keeps its default theme. Enable the Command Line
plugin, **Automation → Let programs control Ardia** and account sign-ins by
hand on each host; setup never grants them.

**WhatsApp** and the four **Brave Origin streaming overlays** (`JioHotstar`,
`Re:ANIME`, `FanCode`, `Twitch`) are the only managed web apps. WhatsApp opens
through Brave Origin in the communication overlay (`Super+G`), directly with
`Super+Shift+Alt+G`, or from the WhatsApp desktop launcher, and shares
`~/.config/brave-haoshoku/flux` with the Flux streaming overlays and legacy KDE
browser shortcuts. The four streaming overlays are bound on `Super+J`
(JioHotstar), `Super+R` (Re:ANIME), `Super+F` (FanCode), and `Super+Shift+T`
(Twitch) (relocating fullscreen and toggle split to `Super+Ctrl+Shift+F/J`)
because Ardia on Linux still has Widevine DRM issues. `YouTube`, `Netflix`,
`Crunchyroll`, `X`, and all other non-streaming PWAs are retired — use
**Ardia** tabs or Top Apps for those sites. `haoshoku --mimeapps` removes the
retired Omarchy launchers and the duplicate WhatsApp launcher while preserving
native launchers and WhatsApp's installed icon.

**Brave Origin** handles default links when `ardia` is missing from PATH.
A hidden `google-chrome.desktop` shadow keeps `omarchy-launch-webapp` on
Brave Origin even when Google Chrome is installed.
Haoshoku preserves custom registries in `~/.haoshoku.json` but only launches
the managed Flux entry with class `chromium-flux`. Use Brave Containers in
Flux for multiple accounts.

Hyprland applies glass at **0.88/0.84** opacity (active/inactive) to
Brave web apps such as WhatsApp. JioHotstar, Re:ANIME, FanCode, and Twitch
stay opaque at **1.0** via the final streaming override rule. Ardia and Little
Ardia also stay opaque at **1.0**, because lower opacity leaves a translucent
strip when the Ardia sidebar collapses.

On first Brave launch, choose **Proceed with Origin for free on Linux** if
prompted. Enable **Widevine** in `brave://settings/extensions` in the profile
used for DRM sites. Login and DRM setup are manual. Haoshoku does not copy
cookies or credentials, change browser acceleration preferences or verify
playback.

Use `haoshoku --device-type pc`, `laptop`, `iobox` or `iosatellite` to override automatic detection.
Explicit overrides and stored choices precede fleet hostname detection, which
precedes DMI/battery detection; hostname `iosatellite` selects the worker profile.
Later full Arch-family setups honor that stored explicit value.

`haoshoku --3-4-migrate` is a re-runnable, idempotent migration from an
Omarchy 3 layout to Omarchy 4: it strips dead `source =` lines, removes
orphaned overlay `.conf` files, repoints theme paths, leaves Omarchy's native
`monitors.lua` in place (restoring it only when an earlier hyprmoncfg handoff
left just the stock backup), deploys the Lua overlay, installs plugins, and
validates — and if Omarchy's legacy config
shim is still present it reports validation deferred and asks for a reboot
and re-run instead of claiming success.

Run `haoshoku --help` for the complete current list.

## iosatellite profile

[iosatellite bring-up and closed-lid AC verification](README/iosatellite-profile.md).
This planned Dell Inspiron 7570 worker reuses the iobox package set and exclusions;
no live provisioning, credential distribution, peer sync or ACL deployment is implied.

## iobox profile and fleet

[Read this section](README/iobox-profile-and-fleet.md#iobox-profile-and-fleet).

### Subscriptions via CLIProxyAPI hub

[Read this section](README/iobox-profile-and-fleet.md#subscriptions-via-cliproxyapi-hub).

### Bring-up checklist

[Read this section](README/iobox-profile-and-fleet.md#bring-up-checklist).

## Debian Server

The full Debian path includes the optional daily disk-cleanup job. Its tmpfiles
policy uses 3 days for `/tmp` and retains the distro default 30 days for `/var/tmp`.

[Read this section](README/debian-server.md#debian-server).

### T3 single-backend preflight

[Read this section](README/debian-server.md#t3-single-backend-preflight).

### Debian tailnet SSH firewall

[Read this section](README/debian-server.md#debian-tailnet-ssh-firewall).

### Debian T3 service setup

[Read this section](README/debian-server.md#debian-t3-service-setup).

### Aurora in T3 web and desktop

[Read this section](README/debian-server.md#aurora-in-t3-web-and-desktop).

### VPS Hermes Telegram transport

[Read this section](README/debian-server.md#vps-hermes-telegram-transport).

## Logs and troubleshooting

Setup and configuration runs save a private log under
`${XDG_STATE_HOME:-~/.local/state}/haoshoku/logs/` (directory 0700, files
0600). The last 20 logs are kept. Logs include device/version metadata,
`log.*` messages, command exits and durations, and bounded failure output.
Command output is forwarded live while stdin stays inherited for prompts.
Some programs omit colours or progress bars when their output is captured.
Known credential patterns and Tailscale login URLs are redacted before writing.
The final line shows the log path; failures also show their count and names.
If logging is unavailable, Haoshoku warns once and continues.
`--help`, `--version`, `--share-log` and standalone `--axstack` or
`--axstack-check` runs never create or prune logs.

Normal runs upload nothing. To share the latest completed run, or a specific log:

```bash
haoshoku --share-log
haoshoku --share-log /path/to/run.log
```

Haoshoku tries Taildrop to the online device `io` first. Override the receiver
with `HAOSHOKU_LOG_TARGET=other-device`. On **io**, collect the file with:

```bash
tailscale file get ~/Downloads
```

Tell your agent the filename shown by `--share-log`. If Taildrop is unavailable
and GitHub CLI is authenticated, Haoshoku creates a secret gist and prints its
URL. Otherwise it prints the local path for copying or attaching to your agent
conversation. A failed upload keeps the file and reports failure.

## Development

Run `bun test` from the repository root; the `bunfig.toml` preload that isolates HOME for tests only applies there.

```bash
bun install
bun test
bun run lint
```

## Opt-in Executor server

[Read this section](README/opt-in-executor-server.md#opt-in-executor-server).

## Opt-in Executor clients

[Read this section](README/opt-in-executor-clients.md#opt-in-executor-clients).

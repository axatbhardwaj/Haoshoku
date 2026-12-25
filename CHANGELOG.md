# Changelog

## Unreleased

- Give T3 Code one key per monitor: `SUPER+T` always brings it to the middle
  monitor and `SUPER+ALT+T` always brings it to the leftmost one, instead of
  toggling. A closed T3 Code opens on the monitor asked for.
- Open or bring a workspace's app with its number: `SUPER+1` to `SUPER+7` switch
  as before, then open the app assigned to that workspace on the focused
  monitor, or move it over if it is open elsewhere. A running game on the gaming
  workspace is left alone.
- Keep fewer workspaces on the bar: 5 on the left monitor, 7 on the middle one
  and 5 on the right. A single monitor, and the primary of two, also shows 7
  instead of 10. Slots above that still open on demand.
- Open Notion page links from other apps in the native Notion app when it is
  installed. Older `notion.so/workspace/Title-ID` links and links that are not
  pages stay in the browser. Once a link is handed to the app, opening the same
  page or task ID again within 5 seconds uses the browser.
- Keep overlays open when the pointer moves to another monitor while a
  fullscreen game sits underneath. Mouse border resizing is off while any
  special workspace is showing, because its hitbox reached past the monitor
  edge and focused the game.
- Keep the browser on its own monitor when a link is clicked on another one.
  A hidden browser still opens on the monitor where the link was clicked,
  unless its overlay is already open on another one.

## 13.5.0 - 2026-12-20

- Update Brave Origin streaming overlays to four active apps: add `FanCode` on
  `SUPER+F`, move `Re:ANIME` to `SUPER+R`, keep `JioHotstar` (`SUPER+J`) and
  `Twitch` (`SUPER+SHIFT+T`), narrow the opaque `1.0` video override rule to
  those four streaming overlays, and retire `YouTube` (`SUPER+Y`), `Netflix`
  (`SUPER+N`), and `Crunchyroll` overlays. `WhatsApp` stays active (`SUPER+G` /
  `SUPER+SHIFT+ALT+G`).

## 13.4.1 - 2026-12-20

- Restore the six Brave Origin streaming overlays (`YouTube`, `Netflix`,
  `JioHotstar`, `Crunchyroll`, `Re:ANIME`, `Twitch`), their opaque `1.0`
  opacity override rule, and their `SUPER+Y/N/J/R/F/SHIFT+T` chords (with
  fullscreen and toggle split relocated to `SUPER+CTRL+SHIFT+F/J`) because
  Ardia on Linux still has Widevine DRM issues. `X` and all other
  non-streaming PWAs except WhatsApp remain retired.

## 13.4.0 - 2026-12-19

- Retire non-WhatsApp PWAs, their overlays and keybindings, and their
  Omarchy web app launchers. Use Ardia tabs or Top Apps for those sites.
  WhatsApp remains the sole managed PWA and keeps one desktop launcher.
  Restore Omarchy's stock `SUPER+F` (fullscreen), `SUPER+J` (toggle split),
  and `SUPER+SHIFT+T` (Activity).

## 13.3.0 - 2026-12-18

- Install the Darkline desktop app and CLI on Arch axnet hosts and set
  `application/pdf=anomaly.darkline.desktop` as the PDF default. Install the
  static `musl` CLI on Debian (`axat-vps`). Verify the Ed25519 signature on the
  checksum list and the download's SHA-256 before installing. Use
  `haoshoku --darkline` to install or repair Darkline on its own. `--mimeapps`
  removes quotes from safe `Exec=` paths in `anomaly.darkline.desktop`.

## 13.2.1 - 2026-12-18

- Keep links and private windows working when `PATH` lacks `~/.local/bin`, as in portals, systemd units and non-login SSH. `haoshoku-browser` runs its sibling `haoshoku-chromium-flux` directly and turns Omarchy's `--inprivate`/`--temporary-profile` back into `--incognito`. `--mimeapps` writes Haoshoku `.desktop` entries with an absolute `~/.local/bin` `Exec=` when the path is safe unquoted and the installed script matches the repo or is not yet installed (warning to run `haoshoku --scripts` when missing); unsafe paths keep the bare command silently, and stale installed scripts keep the bare command while warning to run `haoshoku --scripts` then `haoshoku --mimeapps`. `claude-code-url-handler.desktop` no longer warns when `claude` is on `PATH`.

## 13.2.0 - 2026-12-18

- Make Ardia the default browser on iobox and iosatellite too. Workers install `ardia-bin` from the signed `[ardia]` repo with the Omarchy refresh hook, deploy `mimeapps.list` and turn off `openLinksInLittleArdia`. Brave Flux profiles stay desktop-only, and axat-vps stays browser-free.
- Keep worker links out of `special:browser-flux`. Without `workspaces.lua`, `haoshoku-browser` only focuses the existing Ardia window. It also ignores clients with an empty address.
- Add `haoshoku --ardia` to install `ardia-bin` and apply the link setting alone on Arch-family hosts; other hosts exit 2. It never syncs pacman's databases unless `--allow-db-refresh` is passed, and exits 1 without changes when a sync would be needed. It also exits 1 when the install fails, finds an unmanaged `/usr/bin/ardia` or cannot write Ardia's config, and writes that config only after a real install.
- Keep a worker's existing browser default when neither `ardia` nor `brave-origin` is runnable.
- Route stale browser defaults in an existing `~/.config/hyprland-mimeapps.list` to `haoshoku-browser.desktop`, keeping `omarchy-browser.desktop` and every other line.

## 13.1.0 - 2026-12-18

- Open default links and the Omarchy `Super+B` overlay in Ardia. Keep Brave Origin for `--app=` web apps and as the link fallback when Ardia is unavailable.
- Provide `ardia-bin` through Ardia's signed `[ardia]` repository and preserve it with an Omarchy `pre-refresh-pacman.d` hook.
- Open links as main Ardia tabs in `special:browser-flux` on the focused monitor. The router moves an Ardia window parked on a regular workspace into the overlay first. Setup and `--mimeapps` turn off Ardia's `openLinksInLittleArdia`, leaving its theme and other settings untouched.
- Keep Omarchy web apps on Brave Origin when Google Chrome is installed, through a hidden `google-chrome.desktop` shadow.
- Apply **0.88/0.84** active/inactive Hyprland glass to Brave web apps. Keep streaming web apps, Ardia and Little Ardia opaque at **1.0**; lower Ardia opacity leaves a translucent strip when its sidebar collapses.

## 13.0.0 - 2026-12-17

- **Breaking** — Remove these options from automation. They now exit with code 2, as do the plan, deploy and rollback modes of `scripts/agent-rule-patch.js`.
  - Replace `--agents` and `--agents-backup` with Axstack context for shared instructions.
  - Manage Claude and Codex settings in Axstack. Retired options include `--claude`, `--claude-update`, `--claude-backup`, `--codex` and `--codex-backup`.
  - Replace `--executor-clients` and `--executor-targets` with `t3_mcp_server_update` for T3 Code or native MCP registration for Claude Code, Codex and Hermes.
- `--axstack` now installs or updates only the Axstack package. Use `--axstack-check` for a read-only check of the shim, package binding and version. Manage skills and Axstack Now separately.
- Move worker routing to `~/.config/axstack/fleet-routing.json`. Axstack can still read the old Haoshoku file. Use Axstack quota selection for the collector model and T3 Code’s scheduler for recurrence.
- Manage existing desktop preferences in T3 Code. If a detected desktop lacks preferences, service setup pauses. At the default location, preview with `axstack desktop install` and add `--apply` to create them.
- Setup leaves existing instructions, settings, backups, registrations and schedule opt-ins in place. OS setup retains Claude and Codex CLIs, Git, gh, gh-stack, T3, Tailscale SSH and pairing, Debian Hermes and the opt-in Executor server.
- Fix Omarchy autostart and both T3 Code shortcuts by launching `t3code.desktop` even when `t3code` is missing from PATH.

## 12.13.0 - 2026-12-15

- Install and verify Axstack Now, the private T3 frontend, on supported io and iobook desktops through Axstack 2.3.0 or later. Reuse verified bindings without downloading or rewriting settings.
- Report frontend drift with `haoshoku --axstack-check`. Standalone checks leave run logs untouched.

## 12.12.0 - 2026-12-14

- Simplify the shared agent profile and update T3 routing (#273).
- Add optional 4K Aurora over Alpine Lake video wallpapers, including a silent loop with eased turns. Both stay out of the npm package (#274, #275).
- Select an existing collector schedule using the Axstack v2 sweeper quota pick (#276).
- Align merge consent and review recovery with Axstack Council (#277).
- Require approval for each message except factual GitHub review replies on your own PRs and factual Linear comments on your own tickets.
- At the review cap, allow arming a human-gated Merge Queue for your own authorized green tests/docs-only PRs below staging after fixing and verifying all Low-only findings.

## 12.11.1 - 2026-12-12

- Move titled child popups and dialogs that an app in a revealed special workspace (such as `special:browser-flux`) opens on the normal workspace underneath back onto that overlay, and focus them. When one process owns overlays revealed on several monitors, the popup joins the one on its own monitor and stays put when that is ambiguous. Games, other declared overlays, windows already on a special workspace, and untitled popups (XWayland or Wayland, such as Steam hover tooltips and menus) are left alone, so the cursor stays at the pointer. A hidden overlay never steals focus.
- Float Steam's secondary windows (dialogs, Properties, Friends List) in `special:steam` without centering them; only the main Steam window tiles.

## 12.11.0 - 2026-12-10

- Fix the Hyprland login default-browser repair: run `xdg-settings` without `BROWSER` and `XDG_CURRENT_DESKTOP` (like `omarchy-default-browser`) so Omarchy's `hyprland-mimeapps.list` no longer rolls back http and aborts the `xdg-mime` associations.
- Add `--executor-targets` to wire Executor into the T3 MCP gateway and Hermes.
- Add a Superwhisper transcription action to Meeting Recorder.
- Bind Meeting Recorder to `Meta+Alt+R`.
- Keep orchestrators on Gemini 4 Neon High and periodic sweeps on Gemini 4 Neon Medium.
- Manage Brave Origin flags from Omarchy's chrome defaults.
- Replace the Notion web app with Notion Desktop.
- Retire the duplicate `configs/claude/CLAUDE.md` and `configs/codex/AGENTS.md` in favor of `PROFILE.md`.

## 12.10.11 - 2026-12-07

- Make Omarchy's stock Right Alt (`Alt_R`) the only push-to-talk dictation key: drop the Haoshoku F9 hold overlay, and on io/iobook retire a deployed `haoshoku/dictation.lua`, its require and Omarchy's legacy F9 hold line in personal `bindings.lua` (with backups).

## 12.10.10 - 2026-12-01

- Show the Aurora lake behind T3 issue details and the standalone Issues, Pull Requests and Workflows pages, including the issue beside an open run.
- Apply the same background to Home, Welcome, linked threads and empty workspaces.
- Check the bundled Aurora theme and wallpaper against their pinned commit in CI.

## 12.10.9 - 2026-11-30

- Keep `~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, and `~/.codex/AGENTS.md` byte-for-byte in sync by removing the stale `GEMINI.append.md` override and adding `antigravity` to `haoshoku --axstack` and `--axstack-check`.

## 12.10.8 - 2026-11-25

- Blur the chat behind expanded Mermaid diagrams so underlying labels and arrows stay out of the reading area.

## 12.10.7 - 2026-11-25

- Apply Aurora series colors and clearer node outlines to T3 Mermaid diagrams and remove the navy fill from expanded diagram exports.

## 12.10.6 - 2026-11-25

- Show the Aurora lake behind the rendered T3 Markdown file viewer.

## 12.10.5 - 2026-11-24

- Show the Aurora lake behind T3 pull request details and fenced code blocks.

## 12.10.4 - 2026-11-23

- Use translucent backgrounds in the T3 Usage and Settings dialogs.

## 12.10.3 - 2026-11-23

- Show the Aurora lake behind the composer on the T3 new-thread page.

## 12.10.2 - 2026-11-22

- Reduce bright wallpaper bands behind tiled T3 conversations.

## 12.10.1 - 2026-11-22

- Use a dark green frame in Brave and Chromium and translucent black user messages in T3 Code.

## 12.10.0 - 2026-11-22

- Add `haoshoku --icon-theme <name>` to select an installed GTK icon theme.
  Full Omarchy appearance setup applies the manifest’s icon theme last.
- Update Omarchy’s Aurora Lake palette and glass surfaces, including the
  theme’s optional terminal and Files integration.
- Improve voice label and server-badge readability in Vesktop/Vencord.
- Ship the matching T3 Code palette and lake JPEG for server-hosted web
  sessions. Desktop JSON imports use the Aurora gradient.

## 12.9.3 - 2026-11-21

### Changed

- Refresh the importable T3 Aurora theme with the November 21 export from io
  and update the Debian desktop import guide to identify its source.

## 12.9.2 - 2026-11-17

### Changed

- Turn repeated agent corrections into executable checks in the shared,
  Claude and Codex profiles.
- Add explicit-home plan, deploy and rollback commands for the correction rule
  across Claude, Codex, Opencode and Gemini. Preserve unrelated profile bytes
  and installer-owned Axstack instructions; keep full profile sync separate.
- Guard scoped rule deployment with reviewed source and destination identities,
  atomic replacement, symlink refusal and evidence-directory locks. Rollback
  reverses only the deployed rule and preserves later unrelated edits.

### Removed

- Revert the unreleased Obsidian Glass custom theme before release. Normal
  Aurora appearance remains supported; manifests containing custom `style`
  settings are rejected. Installed unreleased variants must be disabled with
  the retained installation helper before upgrading; see
  [appearance recovery](README/omarchy-appearance.md).

## 12.9.1 - 2026-11-13

### Changed

- Prefer relevant Axstack skills in the shared agent profiles.
- Use the main thread as orchestrator and child threads as drivers for
  research, explainers and implementation; reuse related threads as consultants.
- Assign iosatellite the fleet testing role for Playwright and final feature
  and PR verification.

## 12.9.0 - 2026-11-11

### Changed

- Use Superwhisper for Omarchy desktop dictation on io/iobook, with one F9
  hold-to-record/release-to-paste binding through Omarchy’s generic backend.
  Preserve existing Superwhisper preferences, downloaded models and T3 voice.
- Disable Voxtype and Speech Orb without deleting their data; remove the orb
  from the managed plugin manifest and bar. Engineering workers and Debian/VPS
  receive no desktop speech installation.

## 12.8.2 - 2026-11-05

### Changed

- Restore Omarchy's stock workspace widget and tray, enable the Elsewhen world
  clock, and remove the Pullbar counter while preserving audio and Agents.
- On io, use five local workspaces per monitor with preferred app shortcuts on
  Meta+Fn and monitor selection on Meta+Ctrl+F1–F3. Other desktop and laptop
  profiles retain ten single-monitor slots.
- Resolve app destinations through Omarchy's current monitor mapping and keep
  hyprmoncfg responsible for display geometry. Preserve the gaming toggle's
  previous-workspace return and special workspaces.

### Migration

- Existing global-workspace setups need the backed-up migration in
  `README/omarchy-workspaces.md`; installing this release alone does not migrate
  an active desktop session.

## 12.8.1 - 2026-11-05

### Added

- Preserve the approved io glass appearance as a checksum-verified restore
  snapshot: Ghostty 70% background opacity, T3 92% window opacity, Aurora
  styling, wallpaper, and Omarchy glass toggles. This is a manual backup,
  not an automatic appearance deployment.

### Changed

- Use one Brave Origin browser (Flux) on `Super+B`; manage multiple accounts
  with Brave Containers inside it. Retire the DeFi profile, its workspace and
  `Super+D`, and migrate the old shipped Flux+DeFi registry. Existing DeFi
  profile data under `~/.config/brave-haoshoku/defi` is left untouched.

## 12.8.0 - 2026-11-02

### Changed

- Use Codex Terra for delegated browser, Android/iOS and interactive UI testing;
  preserve consent, budget, privacy and cleanup guards and current fleet roles.
- Deploy validated account-owned fleet routing policy with scoped rollback and
  five-host verification.
- Fix T3 npm setup and desktop preflight, and bind managed services to localhost.
- Add the isolated Netflix workspace toggle.

## 12.7.0 - 2026-10-28

### Added

- Add the persisted `iosatellite` profile for a planned Dell Inspiron 7570
  Omarchy worker. Reuse iobox engineering packages, exclusions, strict service
  failures, optional existing `op` wiring and five sleep-target masks.
- Install and verify iosatellite-only logind lid ignores without restarting
  logind; report reboot requirements and desktop lid inhibitors. Real closed-lid
  AC job, SSH and T3 checks remain required after local setup.
- Document planned fleet membership and local bring-up. No live deployment,
  credentials, timers, keys, peer sync or tailnet ACL changes are performed.

- Install Advanced Audio Control (`ssupt.audio-control`) by default for
  per-app audio routing, replacing the stock audio bar widget in its existing
  slot and disabling `omarchy.audio` on first install.

## 12.6.1 - 2026-10-27

### Changed

- Shared agent profile: replace the retired Telegram Notifications section
  with Merging and Holds. Agents merge their own PRs once CI is green and
  review findings are addressed, without waiting for approval; diffs touching
  migrations, auth, secrets, money paths or prod config stop at merge-ready.
- Index previously undocumented files in the repo `CLAUDE.md`/`AGENTS.md`
  tables.

### Fixed

- Tests isolate network sharing CLIs, Hermes Python discovery and the KDE
  write-permission precondition under root.

## 12.6.0 - 2026-10-26

### Removed

- Retire `--agent-accounts` and its iobox default run. Claude and Codex
  subscriptions are pooled by the CLIProxyAPI hub on axat-vps, so setup no
  longer creates `~/.claude-alt` or `~/.codex-alt`; existing directories are
  left untouched. The iobox docs and shared agent profile describe the hub
  logins and the single `claudeAgent`/`codex` T3 pool instances.

## 12.5.4 - 2026-10-22

### Changed

- Replace BattleStation (`io.github.vk2r.battle-station`) with Vitals
  (`io.github.woogy7.vitals`) in the same center bar slot. Vitals gives a
  tabbed btop-style panel with per-core CPU usage and temperatures, fans,
  GPU utilisation/clocks/temperature/power/VRAM, all machine sensors, disks
  and processes, instead of bar meters only. Haoshoku never uninstalls
  plugins, so existing machines keep the old plugin files until manually
  removed.

## 12.5.3 - 2026-10-22

### Changed

- Replace the `dizziee.system-stats` Omarchy bar widget with BattleStation
  (`io.github.vk2r.battle-station`) in the same center bar slot, adding GPU
  and local-LLM runtime monitoring. Haoshoku never uninstalls plugins, so
  existing machines keep the old plugin files until manually removed.
- System rules exclude `systemd-private-*` directories themselves; their inner
  `tmp` contents use their parent's threshold: 3 days under `/tmp`, 30 days under
  `/var/tmp`, as in the distro default.
- Tighten only `/tmp` to 3 days; retain the distro default 30-day `/var/tmp`
  age in the replacement tmpfiles policy for preserved temporary state.
- Keep branches after removing a worktree; the separate stale-branch pass uses
  compare-and-delete rather than immediate `git branch -d` after removal.
- Hosts with no discovered repositories now report that condition and succeed,
  so the daily disk-cleanup unit can still clean temporary files.

### Fixed

- Report worktrees with initialized submodules as REVIEW:
  initialized submodules; remove manually. Check both the worktree's admin
  `modules` path and populated index gitlinks, including before applying removal.
- Protect every prunable registration's HEAD and reflog history, including empty
  mount points; preserve operation state and reflog-only commits on ordinary
  worktree and branch deletion too. Skip unsupported ref storage.
- Keep worktrees and build caches during Git operations and pause repository
  branch cleanup, including stacked rebase update-refs and detached bisect.
- Make status checks independent of hiding config/index flags; protect symbolic
  refs and changed defaults, bypass local graph overrides, and keep caches when
  sibling symlink scans fail or reference an ancestor of the cache.
- Preserve primary-worktree build caches and caches referenced by symlinks in
  another worktree. Review ignored non-cache files before removing a checkout.
- Skip repository pruning when a missing registration holds commits unreachable
  from branches, tags or remotes; protect rebase/bisect branches and fresh
  reflog activity from stale-branch deletion. Warn when fetch fails.
- Preserve enabled legacy units during copy-only cleanup configuration sync
  and log a retirement hint.
- Always run the temp step even when repository cleanup fails; keep real errors
  failing the job while benign activity/content races and locked worktrees stay
  KEEP. Prune stale missing worktree registrations once per repository in apply
  mode, without changing registration metadata in dry-run.

### Added

- Generalize worktree cleanup into daily fleet disk hygiene: discover normal and
  T3 repositories, protect active checkouts, prune stale pushed branches, idle
  ignored builds and tagged Axstack caches, and clean temporary files through
  distro tmpfiles exclusions. Deploy home-relative disk-cleanup units and runtime
  files, retire the legacy timer, and wire Arch app setup alongside Debian.

## 12.5.2 - 2026-10-17

### Fixed

- Select `aur/t3code-bin` explicitly for fresh Arch desktop and iobox setup;
  hold incompatible installed desktops while continuing unrelated packages (#180).
- Share guarded stable npm T3 CLI preparation across Axstack, Tailscale and
  Debian service setup, with Node/npm prerequisites in Arch package lists (#180).
- Reuse runnable stable T3 CLIs for Axstack harness installation without
  requiring CLI ownership, a T3 registry lookup or Node/npm prerequisites (#180).

## 12.5.1 - 2026-10-16

### Fixed

- Default T3 desktop packages, managed launchers and CLI links, Debian installs
  and update channels to stable. Migrate proven managed nightly defaults and
  links, including dangling links, while preserving custom apps and unmanaged
  executables (#178).
- Hold unsafe T3 migrations for unmanaged nightly installs or newer runtimes;
  keep Arch package holds scoped to T3 so unrelated setup can continue (#178).

### Documentation

- Supply the current Omarchy Aurora palette and manual desktop import steps.
  Import, selection and visual verification remain pending; automatic palette
  synchronization is deferred (#178).

### CI

- Run the Bun suite for pull requests and stable-branch pushes in an isolated,
  nonroot container with command guards and no network access (#178).

## 12.5.0 - 2026-10-08

### Added

- Ship T3 provider settings guidance in the shared agent profile: run
  `t3-provider-fix` after changing T3 provider instances or account homes, and
  use absolute real binaries for `binaryPath` (#176).
- Name the fleet `axnet` and define control, access and worker roles in the fleet
  manifest and shared agent profile.
- Provision the T3 server without first opening the desktop app. When desktop
  settings are missing, create them with Local environment off while retaining
  checks for conflicting state. Print 15-minute `t3 pair --tailscale` links for
  other control and access hosts on the fleet tailnet (#160).

### Fixed

- Set and re-verify the Tailscale operator when its preference is absent or
  empty (#161).
- Skip JetBrains Mono Nerd Font installation when either the full or `-basic`
  package is already installed, preserving Omarchy's font (#162).
- Print final next steps with commands to rerun skipped gh-stack and Axstack
  setup; report GitHub CLI exit code 4 as not authenticated (#167).
- Remove the Axstack block from shipped agent profiles, preserve existing
  blocks during profile sync and strip them from backups (#163).
- Keep expected T3 and Tailscale status probes out of failed-step summaries;
  only probe packaged `/usr/bin/t3` when it exists. Real setup failures remain
  reported (#164).
- Require the fleet tailnet and a running Tailscale backend before fleet SSH
  actions (#165).
- Store the Executor Authorization header inline in private Claude and Codex
  config files with mode `0600`; finish `--executor-clients` with an authenticated
  MCP initialization check and report connection failure (#166).

## 12.4.0 - 2026-10-08

### Added

- Add the `iobox` agent-box profile, a validated fleet manifest and persisted
  hostname-based device detection that preserves existing profile choices.
- Route iobox setup through a dedicated developer and agent package list,
  skipping desktop integrations and gaming while retaining Omarchy appearance,
  agent setup and user scripts.
- Enable and verify user linger on Arch hosts; mask and verify sleep targets on
  iobox. Failed T3, Tailscale, linger or sleep-mask setup stops iobox provisioning.
- Add `--fleet-ssh` for Arch fleet hosts: enable and verify Tailscale SSH, manage
  peer aliases and refresh dedicated fleet host keys while preserving user SSH
  configuration. The Debian VPS keeps OpenSSH.
- Add `--agent-accounts` credential overlays, enabled by default on iobox, with
  private authentication state and shared agent resources. Existing conflicts
  are preserved and reported; logins and T3 account mapping remain manual.
- Integrate a validated 1Password service-account token file with a managed T3
  environment drop-in. Invalid files are rejected without logging token values.

### Documentation

- Document the iobox profile, fleet SSH, shared alt-account overlays and manual
  bring-up, including 1Password service-account setup. Executor defaults to a
  tailnet-only Serve origin, with temporary Funnel for server-side OAuth fetches;
  add CLI regression coverage for the fleet HTTPS origin.

## 12.3.1 - 2026-10-08

### Fixed

- Isolate Executor client test caches outside fixture HOME under Bun 1.4.2,
  preserving app-write checks. Runtime behavior is unchanged.
- Prepare recovery after v12.3.0's tag and GitHub release were created but
  release tests blocked npm and Linux binary publication. Publication of
  12.3.1 remains pending separate driver verification.

## 12.3.0 - 2026-10-08

This entry records merged T1–T7 source changes for 12.3.0. Tag, npm and Linux
binary publication require separate verification; live-host installation and
migration remain separately authorized.

### Added

- Opt-in Debian `--server-executor <https-origin>` preserving installer: pin the
  pulled upstream image digest, bind only `127.0.0.1:4788`, own only newly empty
  data, bound health/OAuth metadata checks, and verify matching managed reruns
  without updates. Existing/manual deployments and owner/auth/integration setup
  remain outside automatic adoption.
- Standalone `--executor-clients <https-endpoint>` registers both Claude and
  Codex with an `EXECUTOR_AUTHORIZATION` environment reference. Matching entries
  are no-ops; conflicts and unsupported layouts preserve both configurations.
  Native offline readback is proven for Claude 2.1.292 and Codex 0.160.1;
  authenticated tools and future T3 inheritance remain unverified.

### Fixed

- Both T3 setup entry points refuse ambiguous desktop Local environment state
  before service changes; runtime/CLI prerequisites may precede the guard.
  Desktop settings and pairing tokens are preserved.
- Debian UFW requires running tailnet networking and matching `tailscale0`
  addresses before changes. It adds interface-only OpenSSH rules, preserves
  existing public SSH rules for manual migration, and propagates skipped,
  declined or failed hardening as incomplete setup.
- Maintained docs reconcile current driver merge/release authority while
  preserving historical approvals. Migration verification selects npm latest
  once and checks the actual tarball against its selected SHA-512 integrity.

### Removed

- Future Arch and Debian setup no longer deploys Claude Remote Control,
  Claude stay-awake, or PR watch. Their deploy and backup flags fail before
  logging or setup; packaged helpers and payloads are removed. Existing host
  services, scripts, units, enablement links, watcher state, and Claude settings
  remain untouched.

- Future Arch and Debian setup no longer installs Matt Pocock skills or
  visual-explainer. Retired skill installation, inventory, agent-skill sync,
  and explainer-theme flags fail before setup; existing skills, links, and
  theme preferences remain untouched. Independent skills are managed separately.

## 12.2.2 - 2026-10-07

### Fixed

- Both T3 setup paths verify port 3773 listeners after HTTPS readiness and
  reject non-loopback binds; unavailable listener checks report uncertainty.
  Arch warns about shadowing T3 binaries and coinstalled stable/nightly packages.

- Arch T3 services prioritize real agent CLIs before mise shims; both setup
  paths write service drop-ins only when content changes. Debian root services
  disable the browser sandbox and remove that override for non-root users.

- T3 setup shares idempotent Tailscale operator configuration across Arch and
  non-root Debian, selects the invoking desktop user under sudo, and warns
  before replacing an operator or when permission setup fails. Non-root Debian
  still installs the local service after operator failure; readiness requires
  working HTTPS, and warnings give the manual repair command and retry flag.

## 12.2.1 - 2026-10-06

### Fixed

- Release tests derive the expected CLI version from `package.json`, so
  version bumps no longer break the binary and npm release workflows
  (v12.2.0 shipped no artifacts and is superseded by this release).

## 12.2.0 - 2026-10-06

### Added

- Private per-run logs with device metadata, credential redaction, bounded
  command failure diagnostics, 20-log retention, and a final failure summary.
- `--share-log [path]` shares a log explicitly through Taildrop to `io`
  (`HAOSHOKU_LOG_TARGET` overrides it), with secret-gist and manual fallbacks.

### Removed

- On Omarchy, Haoshoku no longer configures git because Omarchy sets your
  identity at install; existing `~/.gitconfig` and git profile files are left
  untouched. Other Arch hosts and Debian servers still get the git prompt.

## 12.1.0 - 2026-10-06

- Configure Arch/Omarchy Tailscale phone access after T3 installation: install
  Tailscale, enable its daemon, wait for browser login only when logged out,
  set the user operator, and enable T3's boot service with its HTTPS drop-in.
  Reuse Debian's CLI floor and HTTPS readiness helpers; print the tailnet URL
  and pairing hint. Add `--tailscale-t3` for idempotent standalone retries.
  Failures warn and allow the remaining setup to continue.

- Add a one-line Linux installer with compiled x64/arm64 binaries and runtime
  assets, so installing and running Haoshoku does not require Bun.
- Resolve packaged assets beside the executable and publish binary archives
  alongside npm on GitHub releases.

### Removed

- Arch/Omarchy setup no longer deploys Claude Remote Control, Claude
  stay-awake, or the automatic worktree cleanup timer. Shared helpers,
  templates, and one-shot commands remain available for Debian server setup.
  Existing installations are not uninstalled automatically. To stop their
  previously deployed units, run manually:

  ```bash
  systemctl --user disable --now claude-stay-awake.service
  ```

  If you enabled Remote Control:

  ```bash
  systemctl --user disable --now claude-remote-control@haki.service claude-remote-control@dev.service claude-remote-control@work.service
  ```

  If you enabled worktree cleanup:

  ```bash
  systemctl --user disable --now defi-worktree-cleanup.timer
  ```

  Disable any older enabled Remote Control instances as well. PR watch remains
  part of Arch/Omarchy setup.

## 12.0.0 - 2026-10-06

- Install the latest npm Axstack with SHA-512 integrity verification, report
  Claude/Codex role files, and link the packaged nightly T3 CLI on Arch when absent.

- Remove the retired server installer and desktop integration; `--server-paseo`
  is now rejected, and Omarchy's `Super+T` launches or focuses T3 Code Nightly.

- Require the nightly T3 Code server over Tailscale on Debian, disable existing
  T3 Connect exposure, and verify the service and tailnet HTTPS before success;
  accept the CLI's prefixed version output and keep Grok on the service PATH.

- Retire bundled routing skills with archival of live edits; remove agent-skill
  backup and install only Matt Pocock skills through the Skills CLI.

- Remove Paseo profile sync and backup commands and the profile-sync step from
  Arch and Debian setup.

- Remove Paseo task lifecycle and schedule configuration commands.

- Keep Debian Hermes Telegram transport independent of Paseo: verify readiness
  without deploying a relay plugin, restarting the gateway, or writing host markers.

## 11.15.0 - 2026-10-05

- Make T3 Code Nightly (`t3code-nightly`) the default Omarchy primary app in
  place of Orca: it starts on workspace 1 at login and `Super+1` / `Super+6`
  move and focus it. Line 2 of `~/.config/haoshoku/primary-app` now overrides
  the window class (Nightly needs `com.t3tools.T3Code`), and `--workspaces`
  migrates a stored `stably-orca` setting.
- Install `t3code-nightly-bin` instead of `stably-orca-bin` on Arch.
- Route agent orchestration in the shared Claude/Codex profile through T3 Code.

## 11.14.2 - 2026-09-26

- Let the primary-app Lua behavior tests skip on CI hosts without a Lua
  interpreter, matching the existing Omarchy overlay test convention.

## 11.14.1 - 2026-09-26

- Launch the configurable primary app on workspace 1 and make `Super+1` and
  `Super+6` move its existing window to the requested workspace and focus it.
  Change `~/.config/haoshoku/primary-app` to switch the executable later.

## 11.14.0 - 2026-09-25

- Lift the kernel split-lock penalty for the lifetime of games launched
  through `haoshoku-gaming-workspace place`, restoring it on exit. Install the
  narrow sudoers rule it needs with `haoshoku --gaming-split-lock`; the CachyOS
  gaming step installs it too.

## 11.13.9 - 2026-09-24

- Keep placing launched games on gaming workspace 2 when gamescope remaps its
  window between Ubisoft Connect, the anti-cheat splash, and the game, instead of
  stranding the game on the focused monitor.

## 11.13.8 - 2026-09-24

- Install the Speech Orb Omarchy plugin as the dictation HUD, place it in the
  center bar, and turn off voxtype's own OSD so only the orb shows.

## 11.13.7 - 2026-09-23

- Keep specs for repositories outside the `defi-com` GitHub organization on
  GitHub instead of Linear in the shared agent profile.

## 11.13.6 - 2026-09-23

- Add a configurable, backupable native Codex status line through `--codex`
  and `--codex-backup`, with private rollback on config errors.
- Keep OS setup running when Codex status line configuration fails.

## 11.13.5 - 2026-09-23

- Add `stably-orca-bin` to the Arch package list.

## 11.13.4 - 2026-09-22

- Use GTK-valid application IDs for owned Ghostty windows so workspace 7,
  Haki, and agents are recognized instead of falling back to Ghostty's default
  class and creating duplicates.

## Earlier releases

- [11.13.3 - 2026-09-22 through 11.6.1 - 2026-09-08](CHANGELOG/archive-01.md)
- [11.6.0 - 2026-09-08 through 9.1.0 - 2026-08-16](CHANGELOG/archive-02.md)
- [9.0.0 - 2026-08-16 through 7.7.0 - 2026-08-07](CHANGELOG/archive-03.md)
- [7.6.0 - 2026-08-07 through 6.0.1 - 2026-08-01](CHANGELOG/archive-04.md)
- [6.0.0 - 2026-08-01 through 5.15.0 - 2026-07-28](CHANGELOG/archive-05.md)
- [5.14.0 - 2026-07-26 through 5.12.0 - 2026-07-18](CHANGELOG/archive-06.md)
- [5.9.1 - 2026-06-17 through 5.2.7 - 2026-05-21](CHANGELOG/archive-07.md)
- [5.2.6 - 2026-05-21 through 5.0.1 - 2026-05-20](CHANGELOG/archive-08.md)
- [5.0.0 - 2026-05-20 through 3.0.1 - 2026-02-01](CHANGELOG/archive-09.md)
- [2.13.0 - 2026-01-30 through 2.2.0 - 2025-12-12](CHANGELOG/archive-10.md)

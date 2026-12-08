# src/helpers/

Standalone setup scripts for specific tools.

## Files

| File                  | What                                   | When to read                                  |
| --------------------- | -------------------------------------- | --------------------------------------------- |
| `configure_bash.js` | Portable Bash fragment deploy plus idempotent `.bashrc` source wiring | Adding or debugging Bash setup |
| `configure_brave_managed_policies.js` | Brave theme/default-browser managed policies plus policy-tree repair | Modifying browser policies, theme color sync, or policy ownership |
| `configure_brave_origin_flags.js` | `~/.config/brave-origin-flags.conf` from Omarchy stock `chrome-flags.conf` (system, then per-user, then built-in list) plus validated `braveOriginFlags` `extra`/`disable` overrides in `~/.haoshoku.json`; invalid, non-object or unreadable config (fail-closed: only a missing file means no overrides; snapshotted without throwing before device-type repair) or a symlinked destination leaves the file untouched | Changing Brave Origin launch flags or their per-host overrides |
| `configure_chromium_profiles.js` | Validated shared browser-profile registry seeding in `~/.haoshoku.json` | Modifying managed browser profiles or session-name validation |
| `configure_claude.js` | Claude config sync, backup, update     | Adding Claude config features, debugging sync |
| `configure_agents.js` | Deploys the shared `PROFILE.md` to Claude, Codex, Opencode and Antigravity | Changing global agent instruction deploy |
| `agent_instructions.js` | Preserves the Axstack-owned block when replacing the profile | Changing profile/Axstack block handling |
| `configure_axstack.js` | Latest npm Axstack release install with registry SHA-512 integrity verification under `~/.local/share/axstack/releases/<version>` with the `~/.local/bin/axstack` shim, no silent downgrade, then `axstack install --harness claude\|codex`; `checkAxstack` reports shim/version/harness state and both roles.json paths; Arch harnesses reuse an already runnable stable CLI >=0.1.0 on the caller PATH without ownership, Node/npm or T3 registry prerequisites; absent CLI and exact managed nightly links use shared supported npm CLI preparation, retaining origin/version checks and staged replacement that preserves the old alias on failure; unmanaged CLI mutation and service migration still hold | Changing registry resolution or install verification, or debugging `--axstack`/`--axstack-check` |
| `configure_codex.js` | Codex CLI plus personal config sync/backup | Adding Codex setup features or debugging config sync |
| `codex_status_line.js` | Codex status-line export and merge into live config | Changing Codex status-line sync |
| `configure_gh_stack.js` | Idempotent `github/gh-stack` extension install | Adding or debugging stacked-PR tooling setup |
| `configure_executor_clients.js` | Explicit Claude/Codex user-scope Executor registration, endpoint/auth validation and truthful config-only result | Changing `--executor-clients` |
| `executor_client_config.js` | Byte-preserving JSON insertion and TOML append with duplicate/unsupported/conflict refusals | Changing supported client config contracts |
| `executor_client_files.js` | Actual write-parent trust checks (distinct from default Claude legacy lookup), no-op detection, changed-input checks and in-memory recovery without backups | Changing client file preservation |
| `executor_client_connection.js` | Short authenticated Executor initialize check | Changing client connectivity checks |
| `configure_executor_server.js` | Opt-in Debian Executor prerequisites, image digest pinning and truthful provisioning result | Changing `--server-executor` or its injected process boundary |
| `executor_deployment.js` | Managed compose generation and read-only filesystem/container/port preservation checks | Changing Executor deployment identity or data ownership rules |
| `executor_readiness.js` | Local/public health and OAuth metadata probes: at most five attempts, four retries | Changing Executor application/origin verification |
| `configure_hermes_relay.js` | Pinned bootstrap when Hermes is absent plus plugin-free Telegram and running-gateway readiness probes | Adding or debugging Debian Hermes transport |
| `configure_tailnet_firewall.js` | Debian UFW tailnet prerequisites, interface OpenSSH rule, dual-stack verification and incomplete hardening result | Changing Debian firewall safety or command probes |
| `configure_t3_code_server.js` | Debian stable >=0.1.0 T3 service over Tailscale with `t3@latest` installation and version/origin holds; runtime/CLI prerequisites can precede desktop preflight; service changes require it; disables Connect and verifies HTTPS readiness | Changing CLI floor checks, service drop-ins, Tailscale mapping, or pairing guidance |
| `configure_tailscale_t3.js` | Arch Tailscale package, browser login, operator and T3 user-service reconciliation | Debugging `--tailscale-t3` or Arch phone access |
| `fleet_routing_policy.js` | Schema-1 policy shape and secret/runtime-field rejection before deployment | Changing the policy contract |
| `configure_fleet_routing.js` | Validated account-local policy copy, conflict pinning, backup and scoped receipt rollback; called by Axstack setup | Changing fleet policy deployment |
| `configure_fleet_ssh.js` | Fleet SSH host config from the fleet manifest | Changing fleet SSH setup |
| `configure_iosatellite_power.js` | Managed logind lid ignores, effective/runtime checks and safe reboot guidance | Changing iosatellite closed-lid policy |
| `configure_t3_op.js` | Engineering-worker T3 1Password service-account token wiring (status only, no token logging) | Changing `op` setup for T3 |
| `t3_cli.js` | Shared stable T3 CLI preparation with staged replacement | Changing T3 CLI install |
| `t3_desktop_preflight.js` | Read-only desktop Local environment and effective-directory guard shared by both T3 entrypoints | Changing safe service preflight or desktop evidence probes |
| `t3_tailscale.js` | Shared CLI floor, Tailscale drop-in, HTTPS mapping/readiness and pairing output | Changing common T3/Tailscale behavior across Arch and Debian |
| `configure_git.js`    | Git user and signing setup             | Modifying automated git configuration         |
| `configure_kde_activities.js` | KDE Activity provisioning plus Haoshoku KWin activity/output rules | Modifying activity creation, window routing, or KWin script deployment |
| `configure_kde_connect.js` | Adds the non-locking `Screens Off` remote command to every paired KDE Connect device via the QML writer | Changing the remote command or device-config parsing |
| `kde_connect_commands_writer.qml` | `qml`-run writer that appends one command to a device's KDE Connect `commands` byte-array | Changing how commands are persisted through the KDE Connect API |
| `configure_kde_plasma.js` | KDE Plasma launchers (prunes retired Brave Work/DeFi and Agents launchers), shortcut unbindings, and Activities opt-in | Modifying Plasma launchers or conflicting shortcuts |
| `configure_kde_theme.js` | KDE Ocean theme backup/sync/activate | Adding KDE theme features, debugging deploy |
| `configure_ghostty.js` | Ghostty config deploy plus XDG terminal preference | Modifying Ghostty setup or terminal default |
| `configure_zed.js`    | Zed config backup/sync (sanitized)     | Adding Zed config features, debugging sync    |
| `configure_audio.js` | PipeWire/WirePlumber config sync/backup (portable pipewire drop-ins + device-routed wireplumber variant) | Adding audio config features, debugging sync |
| `configure_mimeapps.js` | XDG mimeapps.list sync/backup — single portable file; `inode/directory` (folio) applies only on Omarchy; prunes retired desktop handlers such as `twitch.desktop` | Adding mimeapps config features, debugging sync |
| `configure_omarchy_bar.js` | Omarchy 4.6 bar deploy via `omarchy bar`/`plugin disable` CLIs (put-only, clone-aware, bounded read-only readback, never writes `shell.json`) plus schema-v2 clone-mapping backup | Modifying bar sync, clone handling, readback, or the `shell.json` ownership boundary |
| `omarchy_doctor.js` | Read-only, role-aware `--omarchy-doctor`: classifies drift as broken/schema-drift/personal/unverified using fs reads plus a fixed read-only command allowlist; personal values reported by key name only | Changing doctor checks, classes, the command allowlist or worker scope |
| `configure_omarchy_appearance.js` | Conflict-safe pinned Omarchy theme/background/font plus 4.6 native `omarchy icons` set reconciliation | Modifying the portable appearance manifest or its Omarchy command handoff |
| `configure_discord_theme.js` | Omarchy theme Vencord CSS deploy into Vesktop/Vencord from `configs/discord/theme.json`, preserving other settings keys | Modifying the Discord theme manifest or its per-client settings handling |
| `configure_omarchy_plugins.js` | Manifest-driven Omarchy plugin install/enable reconciliation plus one-shot `disableOnInstall`; per-plugin failures are non-fatal | Modifying the default plugin set, idempotency, stock-widget displacement, or manual-auth reporting |
| `configure_omarchy_workspaces.js` | Omarchy 4.6 single `workspaces.lua` + `bindings.lua` + gaming helper deploy; reload with empty `configerrors` check (deferred for leftover hyprmoncfg workspace overrides or unreachable sessions); backup-then-prune of pre-4.6 workspace files gated on a caller scan | Modifying workspace/binding overlays, require wiring, reload, or legacy retirement |
| `configure_gaming.js` | Steam (special:steam) / Omakade (placed on gaming slot 4 by `workspaces.lua`) login-autostart policy (`~/.config/haoshoku/gaming.json`) plus deployed-overlay reconciliation that replaces the legacy slot-2 line | Modifying gaming autostart defaults, flags, or the Lua patch boundary |
| `configure_split_lock_sudoers.js` | visudo-validated `/etc/sudoers.d/haoshoku-split-lock` granting only the two `kernel.split_lock_mitigate` sysctl calls the gaming wrapper makes | Changing the split-lock rule or `--gaming-split-lock` |
| `configure_omazed.js` | Omazed setup, Zed theme selection/hook deploy, and legacy theme retirement | Modifying Omarchy-managed Zed theming |
| `configure_omarchy_dictation.js` | Retires Voxtype/Speech Orb everywhere; configures Superwhisper and retires the F9 hold (module, require, legacy personal line) only on io/iobook; stock Right Alt is push-to-talk | Changing dictation migration, preservation or worker exclusions |
| `configure_warp.js` | Dormant Warp tab/theme deploy and idempotent settings activation | Reviewing or modifying the retained Warp setup |
| `configure_worktree_cleanup.js` | Worktree cleanup script/timer sync, backup, and user-timer enablement | Modifying cleanup deployment, backup, or scheduling |
| `install_user_scripts.js` | Copy `configs/scripts/*` → `~/.local/bin/` + chmod 755 | Adding user-level shell wrappers (PATH shadows, helper commands) |
| `migrate_omarchy_3_to_4.js` | Re-runnable `--3-4-migrate` flow; requires Omarchy >= 4.6 and defers while the Quattro live shim remains active; keeps native `monitors.lua`, restoring it only from a stock backup an earlier hyprmoncfg handoff left, and protects hyprmoncfg-owned legacy `monitors.conf` | Modifying legacy cleanup, Lua/plugin deployment, native monitor restore, or migration gates |
| `README.md`           | Architecture and design decisions      | Understanding symlink vs copy pattern         |
| `share_log.js` | Explicit log sharing through Taildrop, secret gist, or manual handoff | Changing `--share-log` or receiver selection |

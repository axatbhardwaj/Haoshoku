# src/common/

## Files

| File       | What                                      | When to read                              |
| ---------- | ----------------------------------------- | ----------------------------------------- |
| `utils.js` | Shell execution, command checking, logger, stored device-type reader | Running commands, checking deps, logging, reading deviceType  |
| `paths.js` | Project root resolution (`PROJECT_ROOT`) | Locating bundled files from source or binary |
| `fleet.js` | Fleet manifest loading, host lookup and fleet status | Reading `configs/fleet.json` |
| `device_type.js` | DMI/battery PC/laptop detection, fallback selection, and persistence | Detecting or writing deviceType in `~/.haoshoku.json` |
| `cli_utils.js` | `MODE_FLAGS` registry, `/etc/os-release` detection, and mutually-exclusive mode-flag validation | Adding a CLI mode flag or changing OS detection |
| `omarchy_version.js` | `omarchy version` `major.minor` parse, `checkOmarchyAtLeast` (e.g. the 4.6 gate), legacy `checkOmarchyV4`, and per-operation binary capability probe (`probeOmarchyCapabilities`) | Gating a helper on an Omarchy version or on the binaries an operation needs |
| `omarchy_command.js` | `OMARCHY_PATH`, `omarchyEnv` and argv-only (no shell) `runOmarchy` runner | Running any `omarchy` command against the system install |
| `node_24_runtime.js` | Shared NodeSource Node.js 24 installer with caller-owned compatibility policy | Preparing Node.js for Debian server helpers |
| `ui.js`    | Banner display, gradient text             | Modifying startup UI, colors              |
| `run_log.js` | Private run log lifecycle, redaction, retention, command diagnostics and summary | Changing run logging or share-log file selection |

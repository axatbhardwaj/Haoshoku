# configs/mimeapps/

XDG default-applications config (`mimeapps.list`). Fully portable — no device routing.

## Files

| File             | What                                                                                              | When to read                                             |
| ---------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `mimeapps.list`  | XDG default-application and URI scheme-handler associations (one file, same on every machine)    | Changing which app opens a MIME type or scheme handler  |
| `applications/*.desktop` | Managed desktop entries deployed to `~/.local/share/applications/` alongside `mimeapps.list` | Adding launcher entries for local scripts or URI handlers |

## Notes

- `mimeapps.list` lives at `~/.config/mimeapps.list` on the live system and is read by XDG-compliant desktops (KDE, GNOME, Hyprland + xdg-open, etc.) to resolve which application opens a given MIME type or URI scheme.
- The file is **fully portable**: it records application names (`.desktop` file IDs) rather than paths, so the same file is valid on any machine as long as the referenced applications are installed.
- There is no device routing — unlike audio or Caelestia configs there is no `pc`/`laptop` split. One file covers all machines.
- One Omarchy-scoped exception: `inode/directory=folio.desktop` deploys only on Omarchy. Other desktops keep their live folder handler on `--mimeapps`, and `--mimeapps-backup` from them keeps the repo line.
- Retired Claude/Codex desktop scheme handlers (`com.anthropic.Claude.desktop`, `chatgpt.desktop`) are stripped line-by-line from `[Default Applications]` and `[Added Associations]` on `--mimeapps`, `--mimeapps-backup`, and `hyprland-mimeapps.list` while `[Removed Associations]`, `x-scheme-handler/claude-cli`, custom `hyprland-mimeapps.list` overrides, and backed-up custom `mimeapps.list` entries stay intact. `--mimeapps` also prunes exact Haoshoku-generated `haoshoku-claude.desktop` launchers without touching custom files or traversing symlinked ancestors, and sync/backup replace symlinked list targets atomically (rejecting aliased live/repo paths on backup and matching live permissions via `mode & 0o666`).
- `application/pdf=anomaly.darkline.desktop` makes Darkline the PDF default. MIME sync removes quotes from the launcher's first `Exec=` path when it matches the safe allowlist, including after a Darkline self-update.
- `haoshoku-browser.desktop` is the web default. It has `Icon=ardia` and deliberately no `StartupWMClass`, which would let `omarchy-launch-browser` race the router's focused-monitor `special:browser-flux` reveal.
- `google-chrome.desktop` is a hidden (`NoDisplay=true`) shadow that runs `haoshoku-chromium-flux`. `omarchy-launch-webapp` tries `google-chrome.desktop` before `chromium.desktop` when the default is `haoshoku-browser.desktop`, so without it a system Chrome install would open web apps. Real Chrome stays reachable as `com.google.Chrome.desktop`.
- `whatsapp-web.desktop` is the only managed web app launcher. It uses the shared Flux profile and the installed `whatsapp` icon. MIME sync removes the duplicate Omarchy launcher and preserves its icons.
- MIME sync prunes a fixed list of retired Omarchy launchers whose regular `.desktop` files carry Omarchy's web app `Exec=` marker. It preserves native launchers and symlinks. Legacy icons under `applications/icons/` can be removed when the matching launcher is absent. Hicolor icons are removed only when their Omarchy launcher is removed in the same sync.
- Repo `.desktop` files keep bare `Exec=` commands so they stay portable. On deploy, a bare command becomes `Exec=<home>/.local/bin/<cmd>` when it is a Haoshoku script in `configs/scripts/` or an executable already in `~/.local/bin`, because `xdg-mime` and `omarchy-cmd-default-browser` drop entries whose command is not on a minimal `PATH` (`/usr/local/bin:/usr/bin:/bin` in portals, systemd units and non-login SSH).
- Only paths matching the conservative unquoted `Exec=` allowlist `^/[A-Za-z0-9._+@/-]+$` expand. Anything else (whitespace, quotes, `%`, `\`, `;`, `$`, `[`, `]`, `:`, `~`, `#`, `&`, `=`, control characters or non-ASCII) keeps the bare command, because `omarchy-cmd-default-browser`, `omarchy-launch-browser` and `xdg-mime` do not implement Desktop Entry quoting or escaping, and `omarchy-launch-browser` globs `[`/`]` unquoted and splits on `:`.
- A managed script in `~/.local/bin` whose bytes differ from `configs/scripts/` also keeps the bare command and warns to run `haoshoku --scripts` then `haoshoku --mimeapps`. An older `haoshoku-browser` launched by absolute path would get Omarchy's `--inprivate`/`--temporary-profile` for `edge`/`ladybird` home paths and lose its `PATH`-only Flux fallback.
- Non-managed bare commands such as `claude` warn only when missing from both `~/.local/bin` and `PATH`; directories and non-executable files do not count. Deployed entries are written atomically, replacing a symlinked destination instead of writing through it.
- Run `haoshoku --mimeapps` to deploy `configs/mimeapps/mimeapps.list` → `~/.config/mimeapps.list`. It also sets Ardia's `openLinksInLittleArdia` to `false` so links open in main Ardia.
- Run `haoshoku --mimeapps-backup` to snapshot `~/.config/mimeapps.list` back into the repo.

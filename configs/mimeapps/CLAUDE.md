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
- `haoshoku-browser.desktop` is the web default. It has `Icon=ardia` and deliberately no `StartupWMClass`, which would let `omarchy-launch-browser` race the router's focused-monitor `special:browser-flux` reveal.
- `google-chrome.desktop` is a hidden (`NoDisplay=true`) shadow that runs `haoshoku-chromium-flux`. `omarchy-launch-webapp` tries `google-chrome.desktop` before `chromium.desktop` when the default is `haoshoku-browser.desktop`, so without it a system Chrome install would open web apps. Real Chrome stays reachable as `com.google.Chrome.desktop`.
- Repo `.desktop` files keep bare `Exec=` commands so they stay portable. On deploy, a command that is a Haoshoku script in `configs/scripts/` or already in `~/.local/bin` becomes `Exec=<home>/.local/bin/<cmd>`, because `xdg-mime` and `omarchy-cmd-default-browser` drop entries whose command is not on a minimal `PATH` (`/usr/local/bin:/usr/bin:/bin` in portals, systemd units and non-login SSH). A home path outside the conservative unquoted `Exec=` allowlist (for example whitespace, quotes, `%`, or shell metacharacters) keeps the bare command, since Omarchy launchers and `xdg-mime` do not implement Desktop Entry quoting or escaping. Other bare commands, such as `claude`, warn only when missing from both `~/.local/bin` and `PATH`.
- Run `haoshoku --mimeapps` to deploy `configs/mimeapps/mimeapps.list` → `~/.config/mimeapps.list`. It also sets Ardia's `openLinksInLittleArdia` to `false` so links open in main Ardia.
- Run `haoshoku --mimeapps-backup` to snapshot `~/.config/mimeapps.list` back into the repo.

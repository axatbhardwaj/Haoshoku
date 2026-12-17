# Ardia as the default browser on every Arch host

Date: 2026-12-18. Base: `stable` at `v13.1.0` (`4cfda996`).

## Outcome

Ardia is the default browser on all four Arch/Omarchy hosts. The Debian VPS
stays browser-free. Workers get Ardia without the desktop overlay trap.

## Host matrix

```mermaid
---
config:
  layout: elk
---
flowchart LR
  subgraph desktops["Desktops: io, iobook (pc, laptop)"]
    D1["signed [ardia] repo + ardia-bin<br/>(refuses unmanaged /usr/bin/ardia)"]
    D2["Omarchy pre-refresh-pacman.d hook"]
    D3["haoshoku-browser<br/>special:browser-flux overlay<br/>(workspaces.lua present)"]
    D4["mimeapps.list +<br/>google-chrome.desktop shadow"]
    D5["openLinksInLittleArdia: false<br/>theme untouched"]
    D6["Brave Flux profiles"]
  end
  subgraph workers["Workers: iobox, iosatellite"]
    W1["signed [ardia] repo + ardia-bin"]
    W2["Omarchy pre-refresh-pacman.d hook"]
    W3["haoshoku-browser<br/>no overlay move or reveal<br/>(workspaces.lua absent)"]
    W4["mimeapps.list +<br/>haoshoku-browser.desktop<br/>(same handler set)"]
    W5["openLinksInLittleArdia: false<br/>theme untouched"]
    W6["Brave Flux profiles skipped"]
  end
  subgraph vps["axat-vps (Debian)"]
    V1["excluded: no browser install<br/>and no default-app changes"]
  end
  axat(["Axat, interactive"]) -.->|"Command Line plugin,<br/>Automation, sign-ins"| D5
  axat -.-> W5
```

| Step | io, iobook | iobox, iosatellite | axat-vps |
| --- | --- | --- | --- |
| `[ardia]` repo, `ardia-bin` | yes | yes (x64 only) | no |
| Omarchy refresh hook | when Omarchy | when Omarchy | no |
| `haoshoku-browser` overlay | `special:browser-flux` | focus only | no |
| `mimeapps.list` | yes | yes | no |
| `openLinksInLittleArdia: false` | yes | yes | no |
| Brave Flux profiles | yes | skipped | no |

## Design

1. `configureArdiaRepo` drops the engineering-worker skip. It keeps the
   `x64` gate (`unsupported-arch`), the key pin and local trust check, the
   `flock` setup and rollback, and the `unowned-binary` refusal. It still
   accepts `deviceType` so callers do not change.
2. `configureBrowserIntegration` runs user scripts, `mimeapps.list` and the
   non-fatal Ardia link setting on every Arch device type. `mimeapps.list`
   ships one handler set, so workers also get the `google-chrome.desktop`
   shadow. Brave Flux profiles stay desktop-only.
3. `haoshoku-browser` reads
   `${XDG_CONFIG_HOME:-$HOME/.config}/hypr/haoshoku/workspaces.lua`.
   - Present (desktops): unchanged. Park the window in
     `special:browser-flux`, reveal it, focus it, then exec the browser.
   - Absent (workers): no move and no `toggle_special`. Workers have no
     `Super+B` bind, so the overlay would trap Ardia out of reach. Focus the
     existing window, then exec the browser.
   - The jq filter accepts only a non-empty string `.address`.
4. `haoshoku --ardia` runs the repo step and the link setting alone. It
   exits 1 when the repo step fails, including `unowned-binary`. A
   non-x64 skip exits 0.

## Security boundary

- Haoshoku never writes Ardia's `"theme"`, never kills a browser process and
  never writes `PluginsV3/grants.json` or `cliControl`.
- Axat enables `Settings › Plugins › Command Line` and
  `Settings › Advanced › Automation → Let programs control Ardia` by hand,
  per host, and signs in to accounts by hand. Setup never approves these.
- The repo key stays pinned to `A7B4D2851BB44561DD10C03B484742F0A39B0332`.
  A worker trusts the same signer as a desktop, so the trust surface does not
  grow beyond one more pacman source per worker.

## Non-goals

- No change to `src/os_scripts/debian_server.js`.
- No live host rollout here. Rollout is a separate, authorized step.
- No migration of an existing unmanaged Ardia tarball or AppImage.

## Verification

- Unit tests: repo helper on workers, browser integration per device type,
  router with and without `workspaces.lua`, `--ardia` exit codes, help text
  and default-run reachability.
- `bash -n` and `shellcheck -S warning` on `haoshoku-browser`.
- `bun run lint` and `axstack pr facts --security`.

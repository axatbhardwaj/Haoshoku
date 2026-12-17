# Haoshoku: Color of the Supreme King

## Overview

`haoshoku` is a JavaScript-based command-line tool designed to dominate the setup of your development environment. It is built to run with the **Bun** runtime for speed and efficiency.

The tool bundles a collection of OS-specific scripts. It intelligently detects the host operating system (or asks the user) and then executes the appropriate script to configure the system. This approach provides a consistent, reliable, and automated way to provision a new machine.

---

## How It Works: A Step-by-Step Guide

The script follows a clear, linear sequence of operations:

### 1. **Initialization**
   - The entry point is `haoshoku.js`.
   - It uses `commander` to parse command-line arguments and define the CLI interface.

### 2. **OS Determination**
   - **Command-Line Argument (`--os`)**: The user can explicitly specify the target OS (e.g., `haoshoku --os cachyos`).
   - **Automatic Detection**: If no argument is provided, the script reads `/etc/os-release` to detect the distribution ID (e.g., `cachyos`, `debian`).
   - **Manual Selection**: If auto-detection fails, the script uses `prompts` to ask the user to select their OS.

### 3. **Script Execution**
   - Once the OS is determined, the corresponding setup function is imported dynamically from `src/os_scripts/`.
   - The setup logic is executed, handling package installation, configuration copying, and system tweaks.
   - Helper functions in `src/common/utils.js` handle command execution (`runCommand`), logging, and checks.

---

## Technical Details

The project is built using modern JavaScript (ES Modules) and runs on Bun.

### Key Libraries

- **`commander`**: Handles CLI argument parsing and help generation.
- **`prompts`**: Provides interactive user prompts (selection, confirmation).
- **`chalk`**: Used for colorful terminal output and logging.

### Architecture

- **`haoshoku.js`**: Main entry point. Handles OS detection and routing.
- **`src/os_scripts/`**: Contains the setup logic for each supported OS (e.g., `cachyos.js`, `debian_server.js`).
- **`src/common/utils.js`**: Shared utilities for running shell commands, logging, and checking for file/command existence.
- **`src/common/cli_utils.js`**: The `MODE_FLAGS` registry and OS detection; every one-shot flag is registered there and exactly one may run per invocation.
- **`src/helpers/`**: Standalone helper scripts (e.g., `configure_git.js`).

T3 Code owns agent orchestration. Debian server setup requires stable T3 Code
0.1.0 or newer over Tailscale and Hermes Telegram transport. Its
[tailnet SSH firewall](../README/debian-server.md#debian-tailnet-ssh-firewall) checks readiness
before UFW mutation and reports incomplete hardening through the overall setup
result, including existing public rules and inactive-UFW enable refusal. Omarchy binds `Super+T`
to launch or focus T3 Code stable (`t3code.desktop`). Both T3 setup helpers enforce the
[single-backend preflight](../README/debian-server.md#t3-single-backend-preflight), including reruns. See the [migration note](../README.md#existing-host-migration)
for existing host artifacts that require manual retirement.

### Axstack and shared instructions

`haoshoku --axstack` installs or updates the Axstack package only.
`haoshoku --axstack-check` verifies the local shim, package binding and
version. Neither command installs skills. See the [package guide](../README.md#axstack-package)
for Bun global installations and upgrades.

Axstack owns shared instructions and harness settings. Arch and Debian
setup install the Claude and Codex CLIs and preserve existing instructions,
status lines and Claude ignore rules. See the [orchestration policy](../README.md#agent-and-orchestration-policy),
[retired skill commands](../README.md#retired-skill-commands) and
[retired service and watcher commands](../README.md#retired-service-and-watcher-commands)
for migration guidance.

### Executor

`haoshoku --server-executor <https-origin>` provisions the optional Debian
server. It requires root, Docker Compose v2, `ss` and an operator-managed
HTTPS origin. The default route uses Tailscale Serve. Haoshoku preserves
unmanaged or conflicting deployments and checks matching managed deployments
without updating them. [Server readiness checks](../README/opt-in-executor-server.md#opt-in-executor-server)
make at most five attempts. Verify authentication and tool access separately.

[Client registration](../README/opt-in-executor-clients.md#opt-in-executor-clients)
is opt-in. Check existing registrations first. Use `t3_mcp_server_update`
for T3 Code and the client's native MCP registration for Claude Code, Codex
or Hermes. Clients use the endpoint ending in `/mcp`. The retired
`--executor-clients` and `--executor-targets` flags exit 2 before logging
or processing endpoints and credentials. Existing opt-ins stay unchanged.

### Migration and verification

The [current reconciliation notice](../README.md#current-reconciliation-and-authority)
records the later driver merge/release authorization without rewriting historical
specifications or plans. The [migration runbook](runbooks/axstack-migration.md)
covers release verification and separately authorized host work. It records
the selected npm package and checks the tarball against its SHA-512 digest.
Runtime and CLI installation may precede T3's service guard. Verify pairing
and Debian firewall behavior separately on the intended host.

#!/usr/bin/env bun

import { homedir } from "node:os";
import { Command } from "commander";
import preflightExecutorArgs from "./src/common/haoshoku/preflight.js";
import {
	configureExecutorClients,
} from "./src/helpers/configure_executor_clients.js";
import prompts from "prompts";
import { startRunLog } from "./src/common/run_log.js";
import { detectOS, findActiveModeFlags } from "./src/common/cli_utils.js";
import { isEngineeringWorker, promptDeviceType } from "./src/common/device_type.js";
import { getBanner, showBanner } from "./src/common/ui.js";
import {
	DEVICE_TYPES,
	log,
	promptUser,
	readConfiguredDeviceType,
	runCommand,
} from "./src/common/utils.js";
import {
	backupAgentsConfig,
	syncAgentsConfig,
} from "./src/helpers/configure_agents.js";
import {
	backupAudioConfig,
	syncAudioConfig,
} from "./src/helpers/configure_audio.js";
import {
	checkAxstack,
	configureAxstack,
} from "./src/helpers/configure_axstack.js";
import { configureBraveManagedPolicies } from "./src/helpers/configure_brave_managed_policies.js";
import { configureSplitLockSudoers } from "./src/helpers/configure_split_lock_sudoers.js";
import {
	backupClaudeConfig,
	syncClaudeConfig,
} from "./src/helpers/configure_claude.js";
import {
	backupCodexConfig,
	syncCodexConfig,
} from "./src/helpers/configure_codex.js";
import {
	configureExecutorServer,
} from "./src/helpers/configure_executor_server.js";
import { configureDiscordTheme } from "./src/helpers/configure_discord_theme.js";
import {
	ensureGamingConfig,
	setGamingConfig,
	syncDeployedGamingAutostart,
} from "./src/helpers/configure_gaming.js";
import { installGhStack } from "./src/helpers/configure_gh_stack.js";
import { configureHermesRelay } from "./src/helpers/configure_hermes_relay.js";
import { configureKdeConnectCommands } from "./src/helpers/configure_kde_connect.js";
import {
	backupMimeappsConfig,
	syncMimeappsConfig,
} from "./src/helpers/configure_mimeapps.js";
import { configureGtkIconTheme, configureOmarchyAppearance } from "./src/helpers/configure_omarchy_appearance.js";
import {
	backupOmarchyBar,
	configureOmarchyBar,
} from "./src/helpers/configure_omarchy_bar.js";
import { configureOmarchyPlugins } from "./src/helpers/configure_omarchy_plugins.js";
import { configureOmarchyWorkspaces } from "./src/helpers/configure_omarchy_workspaces.js";
import {
	doctorExitCode,
	formatDoctorReport,
	runOmarchyDoctor,
} from "./src/helpers/omarchy_doctor.js";
import { configureTailscaleT3 } from "./src/helpers/configure_tailscale_t3.js";
import { readFleetStatus } from "./src/common/fleet.js";
import { configureFleetSsh, getArchFleetHost } from "./src/helpers/configure_fleet_ssh.js";
import { configureT3CodeServer } from "./src/helpers/configure_t3_code_server.js";
import {
	backupWorktreeCleanup,
	syncWorktreeCleanup,
} from "./src/helpers/configure_worktree_cleanup.js";
import { installUserScripts } from "./src/helpers/install_user_scripts.js";
import { shareLog } from "./src/helpers/share_log.js";
import { runCachyOSSetup } from "./src/os_scripts/cachyos.js";
import { runDebianServerSetup } from "./src/os_scripts/debian_server.js";

// Check raw arguments before parsing or starting logs so retired commands cannot
// fall through to setup, including malformed values and combined modes.
const retiredOption = process.argv
	.slice(2)
	.find((arg) =>
		[
			"--skills",
			"--skills-update",
			"--skills-list",
			"--agent-skills",
			"--explainer-theme",
			"--claude-remote-control",
			"--claude-remote-control-backup",
			"--claude-stay-awake",
			"--claude-stay-awake-backup",
			"--pr-watch",
			"--pr-watch-backup",
			"--monitors",
			"--hyprmoncfg-backup",
		].includes(arg.split("=")[0]),
	);
if (retiredOption) {
	const flag = retiredOption.split("=")[0];
	if (flag === "--monitors" || flag === "--hyprmoncfg-backup") {
		console.error(
			`${flag} has been retired from Haoshoku. Omarchy 4.6 manages monitors natively: use the Omarchy monitor settings UI or omarchy-hyprland-monitor-* (omarchy hyprland monitor ...). Existing hyprmoncfg installs are left untouched; see README/omarchy-workspaces.md to retire them.`,
		);
		process.exit(2);
	}
	const guidance =
		flag.startsWith("--claude-") || flag.startsWith("--pr-watch")
			? "Manage existing services and watchers separately; existing installations are left untouched."
			: "Manage independent skills separately; existing skills are left untouched.";
	console.error(
		`${flag} has been retired from Haoshoku. ${guidance} Use haoshoku --axstack for Axstack workflows.`,
	);
	process.exit(2);
}

const {
	clientMode,
	clientEndpoint,
	clientTargets,
	executorIndex,
	executorOrigin,
} = preflightExecutorArgs();

const program = new Command();

function parseEnabledState(value) {
	if (value === "enabled") return true;
	if (value === "disabled") return false;
	return null;
}

program
	.name("haoshoku")
	.description("Haoshoku: portable setup for Arch / Omarchy and Debian Server.")
	.version("12.13.0")
	.addHelpText("before", getBanner());

const informational = process.argv
	.slice(2)
	.some(
		(arg) =>
			["--help", "-h", "--version", "-V", "--share-log"].includes(arg) ||
			arg.startsWith("--share-log="),
	);

program
	.option("--os <type>", "Specify the target OS (arch, debian-server)")
	.option(
		"--claude",
		"Deploy Claude Code config (statusline, .gitignore)",
	)
	.option(
		"--claude-backup",
		"Backup Claude Code config (statusline, .gitignore)",
	)
	.option("--claude-update", "Redeploy the packaged Claude Code config")
	.option(
		"--codex",
		"Deploy Codex native status line to ~/.codex/",
	)
	.option(
		"--codex-backup",
		"Backup Codex native status line to configs/codex/",
	)
	.option(
		"--agents",
		"Deploy shared agent profile (PROFILE.md) to Claude, Codex, Opencode and Antigravity",
	)
	.option(
		"--agents-backup",
		"Backup live Claude profile to configs/agent-profile/PROFILE.md",
	)
	.option("--axstack", "Install or update the Axstack package only")
	.option("--axstack-check", "Verify the Axstack package only")
	.option("--fleet-ssh", "Configure Tailscale SSH and managed SSH files on an Arch fleet host")
	.option(
		"--server-t3-code",
		"Configure the T3 Code headless service over Tailscale on Debian (keeps Grok CLI on PATH)",
	)
	.option(
		"--tailscale-t3",
		"Configure Tailscale login and T3 Code phone access on Arch",
	)
	.option("--server-hermes-relay", "Configure Hermes relay transport on Debian")
	.option(
		"--server-executor <https-origin>",
		"Provision Executor on Debian (opt-in; HTTPS origin (Tailscale Serve or public proxy))",
	)
	.option(
		"--executor-clients <https-endpoint>",
		"Register Executor HTTP MCP for selected targets (default: claude,codex; opt-in)",
	)
	.option(
		"--executor-targets <list>",
		"Comma-separated targets for --executor-clients: t3, hermes, claude, codex",
	)
	.option(
		"--gh-stack",
		"Install GitHub's gh-stack extension for stacked pull requests",
	)
	.option("--audio", "Sync audio config from configs/audio/ to ~/.config/")
	.option(
		"--audio-backup",
		"Backup audio config from ~/.config/ to configs/audio/",
	)
	.option(
		"--mimeapps",
		"Sync mimeapps.list from configs/mimeapps/ to ~/.config/",
	)
	.option(
		"--mimeapps-backup",
		"Backup mimeapps.list from ~/.config/ to configs/mimeapps/",
	)
	.option(
		"--worktree-cleanup",
		"Deploy disk cleanup to ~/.local/share/disk-cleanup/ and enable the daily disk-cleanup timer",
	)
	.option(
		"--worktree-cleanup-backup",
		"Backup live disk-cleanup scripts, config and systemd units to configs/worktree-cleanup/",
	)
	.option("--device-type <type>", "Set device type (pc, laptop, iobox or iosatellite)")
	.option(
		"--scripts",
		"Deploy user scripts (configs/scripts/ → ~/.local/bin/) and prune retired entries",
	)
	.option(
		"--workspaces",
		"Deploy the Omarchy binding and workspace overlays plus the gaming helper, register the overlay requires in ~/.config/hypr/hyprland.lua, and back up then retire legacy workspace files once nothing uses them",
	)
	.option(
		"--gaming",
		"Ensure the gaming autostart defaults (Steam on, Omakade off) in ~/.config/haoshoku/gaming.json",
	)
	.option(
		"--gaming-split-lock",
		"Install the sudoers rule that lets game launches lift the kernel split-lock penalty while they run",
	)
	.option(
		"--gaming-steam-autostart <state>",
		"Set Steam login autostart into special:steam (enabled or disabled)",
	)
	.option(
		"--gaming-omakade-autostart <state>",
		"Set Omakade login autostart; it opens on gaming slot 4 (enabled or disabled)",
	)
	.option(
		"--omarchy-plugins",
		"Configure the Omarchy plugins declared in common/omarchy-plugins.json",
	)
	.option(
		"--kde-connect-commands",
		"Add Haoshoku remote commands to every paired KDE Connect device",
	)
	.option(
		"--omarchy-bar",
		"Deploy configs/omarchy/bar.json into the bar key of Omarchy shell.json",
	)
	.option(
		"--omarchy-bar-backup",
		"Backup the bar key from Omarchy shell.json to configs/omarchy/bar.json",
	)
	.option(
		"--omarchy-appearance",
		"Apply the Omarchy theme, background, font, and optional GTK icon theme from configs/omarchy/appearance.json",
	)
	.option(
		"--omarchy-doctor",
		"Read-only check that classifies Omarchy 4.6 drift (broken, schema-drift, personal, unverified); exits 1 only when something is broken",
	)
	.option("--icon-theme <name>", "Set the current user's GTK icon theme")
	.option(
		"--discord-theme",
		"Deploy the Omarchy theme's Vencord CSS into Vesktop/Vencord from configs/discord/theme.json",
	)
	.option("--3-4-migrate", "Migrate an Omarchy 3 configuration to Omarchy 4")
	.option(
		"--brave-managed-policies",
		"Configure Brave managed policies used by Omarchy browser theming",
	)
	.option("--share-log [path]", "Share the latest run log, or a specified log")
	.action(async (options) => {
		try {
			await runAction(options);
		} catch (err) {
			log.error(err.message);
			log.dim(err.stack);
			process.exit(1);
		}
	});

// The doctor is read-only: no run log, prompt or file write of any kind. Any
// spelling of the flag before `--` is validated here, so a malformed doctor
// invocation fails before the run log starts; after `--` it is an operand.
const cliArgs = process.argv.slice(2);
const optionArgs = cliArgs.includes("--")
	? cliArgs.slice(0, cliArgs.indexOf("--"))
	: cliArgs;
if (
	!informational &&
	optionArgs.some((arg) => arg.split("=")[0] === "--omarchy-doctor")
) {
	const { operands, unknown } = program.parseOptions(cliArgs);
	if (unknown.length > 0) program.error(`error: unknown option '${unknown[0]}'`);
	if (operands.length > 0) {
		program.error(
			`error: --omarchy-doctor takes no arguments: ${operands.join(" ")}`,
		);
	}
	if (findActiveModeFlags(program.opts()).length >= 2) {
		console.error("Mode flags are mutually exclusive — pass exactly one mode flag.");
		process.exit(2);
	}
	const { findings, skipped } = await runOmarchyDoctor();
	console.log(formatDoctorReport(findings, { skipped }));
	process.exit(doctorExitCode(findings));
}

// Refused fleet mode must leave the host untouched, including run-log files.
if (!informational && process.argv.slice(2).includes("--fleet-ssh")) {
	program.parseOptions(process.argv.slice(2));
	if (findActiveModeFlags(program.opts()).length >= 2) {
		console.error("Mode flags are mutually exclusive — pass exactly one mode flag.");
		process.exit(2);
	}
	if (!getArchFleetHost()) {
		console.error("--fleet-ssh requires an Arch fleet host.");
		process.exit(1);
	}
	try {
		await readFleetStatus();
	} catch (error) {
		console.error(`Tailscale SSH failed: ${error.message}.`);
		process.exit(1);
	}
}
const standaloneAxstack =
	optionArgs.length === 1 && ["--axstack", "--axstack-check"].includes(optionArgs[0]);
const runLog = informational || standaloneAxstack
	? null
	: startRunLog({
			version: program.version(),
			argv: clientMode
				? [
						process.argv[0],
						process.argv[1],
						"--executor-clients",
						"[https-endpoint]",
						...(clientTargets
							? ["--executor-targets", clientTargets.join(",")]
							: []),
					]
				: executorIndex === -1
					? process.argv
					: [
							process.argv[0],
							process.argv[1],
							"--server-executor",
							"[executor-origin]",
						],
		});
if (runLog) process.once("exit", (code) => runLog.finish(code));

async function runAction(options) {
	showBanner();

	// Mutually-exclusive mode flags: pass exactly one. Previously the if/return
	// chain silently ran only the first matching flag and ignored the rest.
	const activeFlags = findActiveModeFlags(options);
	if (activeFlags.length >= 2) {
		log.error(
			`--${activeFlags[0]} and --${activeFlags[1]} are mutually exclusive — pass exactly one mode flag`,
		);
		process.exit(2);
	}

	if (
		["workspaces", "audio", "audioBackup"].includes(activeFlags[0]) &&
		isEngineeringWorker(readConfiguredDeviceType(homedir()))
	) {
		log.error(
			`Device-routed workspace and audio commands are not supported on ${readConfiguredDeviceType(homedir())}.`,
		);
		process.exitCode = 1;
		return;
	}

	if (options.executorClients) {
		if (
			!(await configureExecutorClients(clientEndpoint, {
				targets: clientTargets,
			}))
		)
			process.exitCode = 1;
		return;
	}

	if (options.serverExecutor) {
		if (!(await configureExecutorServer(executorOrigin))) process.exitCode = 1;
		return;
	}

	if (options.shareLog) {
		if (
			!(await shareLog(
				typeof options.shareLog === "string" ? options.shareLog : undefined,
			))
		)
			process.exitCode = 1;
		return;
	}

	if (options.claudeUpdate) {
		await syncClaudeConfig();
		return;
	}

	if (options.claudeBackup) {
		await backupClaudeConfig();
		return;
	}

	if (options.codexBackup) {
		await backupCodexConfig();
		return;
	}

	if (options.codex) {
		await syncCodexConfig();
		return;
	}

	if (options.agentsBackup) {
		await backupAgentsConfig();
		return;
	}

	if (options.agents) {
		await syncAgentsConfig();
		return;
	}

	if (options.axstack) {
		if (!(await configureAxstack()).ok) process.exitCode = 1;
		return;
	}

	if (options.axstackCheck) {
		if (!(await checkAxstack()).ok) process.exitCode = 1;
		return;
	}

	if (options.fleetSsh) {
		if (!(await configureFleetSsh({ standalone: true }))) process.exitCode = 1;
		return;
	}

	if (options.tailscaleT3) {
		if (detectOS() !== "arch") {
			log.error("--tailscale-t3 requires an Arch-family host.");
			process.exitCode = 2;
			return;
		}
		try {
			if (!(await configureTailscaleT3())) process.exitCode = 1;
		} catch (error) {
			log.error(error.message);
			process.exitCode = 1;
		}
		return;
	}

	if (options.serverT3Code) {
		if (detectOS() !== "debian-server") {
			log.error("--server-t3-code requires a Debian-family host.");
			process.exitCode = 2;
			return;
		}
		if (!(await configureT3CodeServer())) process.exitCode = 1;
		return;
	}

	if (options.serverHermesRelay) {
		if (detectOS() !== "debian-server") {
			log.error("--server-hermes-relay requires a Debian-family host.");
			process.exitCode = 2;
			return;
		}
		if (!(await configureHermesRelay())) process.exitCode = 1;
		return;
	}

	if (options.ghStack) {
		const result = await installGhStack();
		if (result !== "installed" && result !== "already-installed") {
			process.exitCode = 1;
		}
		return;
	}

	if (options.claude) {
		await syncClaudeConfig();
		return;
	}

	if (options.audioBackup) {
		await backupAudioConfig();
		return;
	}

	if (options.audio) {
		await syncAudioConfig();
		return;
	}

	if (options.mimeappsBackup) {
		await backupMimeappsConfig();
		return;
	}

	if (options.mimeapps) {
		await syncMimeappsConfig();
		return;
	}

	if (options.worktreeCleanupBackup) {
		await backupWorktreeCleanup();
		return;
	}

	if (options.worktreeCleanup) {
		await syncWorktreeCleanup();
		return;
	}

	if (options.deviceType !== undefined) {
		if (!DEVICE_TYPES.includes(options.deviceType)) {
			log.error("Device type must be pc, laptop, iobox or iosatellite.");
			process.exitCode = 2;
			return;
		}
		await promptDeviceType({
			forcedDeviceType: options.deviceType,
		});
		return;
	}

	if (options.scripts) {
		await installUserScripts();
		return;
	}

	if (options.workspaces) {
		const result = await configureOmarchyWorkspaces();
		if (result?.status === "refused") process.exitCode = 1;
		return;
	}

	if (options.gaming) {
		if (!ensureGamingConfig()) process.exitCode = 1;
		return;
	}

	if (options.gamingSplitLock) {
		if (!(await configureSplitLockSudoers())) process.exitCode = 1;
		return;
	}

	if (options.gamingSteamAutostart !== undefined) {
		const steamAutostart = parseEnabledState(options.gamingSteamAutostart);
		if (steamAutostart === null || !setGamingConfig({ steamAutostart })) {
			if (steamAutostart === null) {
				log.error("Steam autostart must be enabled or disabled.");
			}
			process.exitCode = 1;
			return;
		}
		syncDeployedGamingAutostart();
		if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
			await runCommand("hyprctl reload");
		}
		return;
	}

	if (options.gamingOmakadeAutostart !== undefined) {
		const omakadeAutostart = parseEnabledState(options.gamingOmakadeAutostart);
		if (omakadeAutostart === null || !setGamingConfig({ omakadeAutostart })) {
			if (omakadeAutostart === null) {
				log.error("Omakade autostart must be enabled or disabled.");
			}
			process.exitCode = 1;
			return;
		}
		syncDeployedGamingAutostart();
		if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
			await runCommand("hyprctl reload");
		}
		return;
	}

	if (options.omarchyPlugins) {
		await configureOmarchyPlugins();
		return;
	}

	if (options.kdeConnectCommands) {
		const result = await configureKdeConnectCommands();
		if (result.failed.length > 0) process.exitCode = 1;
		return;
	}

	if (options.omarchyBar) {
		const result = await configureOmarchyBar();
		if (result?.status === "refused") process.exitCode = 1;
		return;
	}

	if (options.omarchyBarBackup) {
		await backupOmarchyBar();
		return;
	}

	if (options.iconTheme !== undefined) {
		if (!(await configureGtkIconTheme(options.iconTheme))) process.exitCode = 1;
		return;
	}

	if (options.omarchyAppearance) {
		const result = await configureOmarchyAppearance();
		if (result.status !== "configured") process.exitCode = 1;
		return;
	}

	if (options.discordTheme) {
		const result = await configureDiscordTheme();
		if (result.status !== "configured") process.exitCode = 1;
		return;
	}

	if (options["34Migrate"]) {
		const { migrateOmarchy3To4 } = await import(
			"./src/helpers/migrate_omarchy_3_to_4.js"
		);
		const result = await migrateOmarchy3To4();
		const status = result?.status ?? "failed";
		const summary = `Omarchy 3→4 migration status: ${status}`;
		for (const step of result?.steps ?? []) {
			log.info(`${step.name}: ${step.status}`);
		}
		const backupPaths = new Set();
		const collectBackups = (value) => {
			if (Array.isArray(value)) {
				for (const item of value) collectBackups(item);
				return;
			}
			if (!value || typeof value !== "object") return;
			for (const [key, child] of Object.entries(value)) {
				if (
					(key === "backup" || key === "restoredFrom") &&
					typeof child === "string"
				) {
					backupPaths.add(child);
				} else collectBackups(child);
			}
		};
		collectBackups(result?.steps ?? []);
		for (const backup of backupPaths) log.info(`Backup: ${backup}`);
		if (result?.manualAuthChecklist?.length > 0) {
			log.info("Manual-auth checklist:");
			for (const item of result.manualAuthChecklist) {
				log.info(`  - ${item.id}: ${item.requirement}`);
			}
		}
		if (result?.recoveryInstruction) {
			log.info(`Recovery: ${result.recoveryInstruction}`);
		}
		if (status === "completed") {
			log.success(summary);
		} else {
			if (status === "failed") log.error(summary);
			else log.warning(summary);
			process.exitCode = 1;
		}
		return;
	}

	if (options.braveManagedPolicies) {
		if (!(await configureBraveManagedPolicies())) process.exit(1);
		return;
	}

	let osType = options.os;
	// Track whether osType came from silent auto-detection (vs the --os flag or
	// the interactive select prompt): a bare `haoshoku` must confirm before
	// mutating the system.
	let osAutoDetected = false;

	if (!osType) {
		const detected = detectOS();
		if (detected) {
			log.info(`Detected OS: ${detected}`);
			osType = detected;
			osAutoDetected = true;
		} else {
			if (!process.stdin.isTTY) {
				log.warning(
					"Interactive OS selection unavailable; declining setup. Re-run with --os arch or --os debian-server.",
				);
				process.exitCode = 1;
				return;
			}
			const response = await prompts({
				type: "select",
				name: "os",
				message: "Select the target operating system:",
				choices: [
					{ title: "Arch / Omarchy", value: "arch" },
					{ title: "Debian Server", value: "debian-server" },
				],
			});
			osType = response.os;
		}
	}

	if (!osType) {
		log.error("No OS selected. Exiting.");
		process.exit(1);
	}

	if (osAutoDetected) {
		// Bare `haoshoku` would otherwise launch a system-mutating setup with
		// zero confirmation. promptUser aborts the process on Ctrl+C.
		const proceed = await promptUser(
			`Detected ${osType} — run the full ${osType} setup now?`,
			true,
		);
		if (!proceed) {
			log.info("Setup cancelled. Exiting.");
			return;
		}
	}

	log.info(`Starting setup for: ${osType}`);

	switch (osType) {
		case "arch":
		case "cachyos":
			if (osType === "cachyos") {
				log.warning("--os cachyos is deprecated; use --os arch.");
			}
			if (!(await runCachyOSSetup())) {
				process.exitCode = 1;
				return;
			}
			break;
		case "debian-server":
			if (!(await runDebianServerSetup())) {
				process.exitCode = 1;
				return;
			}
			break;
		default:
			log.error(`Unsupported OS: ${osType}`);
			process.exit(1);
	}
}

program.parse(process.argv);

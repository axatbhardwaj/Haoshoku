import fs from "node:fs";
import { homedir, hostname as systemHostname } from "node:os";
import path from "node:path";
import { isEngineeringWorker } from "../common/device_type.js";
import {
	checkOmarchyAtLeast,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT as ROOT } from "../common/paths.js";
import {
	log,
	readDeviceType,
	runCommand,
	runCommandCapture,
} from "../common/utils.js";
import {
	ensureGamingConfig,
	syncDeployedGamingAutostart,
} from "./configure_gaming.js";

const BINDINGS_REQUIRE = 'require("hypr.haoshoku.bindings")';
const WORKSPACES_REQUIRE = 'require("hypr.haoshoku.workspaces")';
const PRIMARY_APP_DEFAULT = "t3code\ncom.t3tools.T3Code\n";

function writeAtomically(fsImpl, destination, contents) {
	const temporary = path.join(
		path.dirname(destination),
		`.${path.basename(destination)}.tmp.${process.pid}`,
	);
	fsImpl.writeFileSync(temporary, contents);
	fsImpl.renameSync(temporary, destination);
}

function backupDestination(fsImpl, destination, now) {
	const base = `${destination}.bak.${now()}`;
	let candidate = base;
	let collision = 1;
	while (fsImpl.existsSync(candidate)) {
		candidate = `${base}.${collision}`;
		collision += 1;
	}
	return candidate;
}

function deployFile(fsImpl, source, destination, now) {
	const desired = fsImpl.readFileSync(source);
	if (
		fsImpl.existsSync(destination) &&
		fsImpl.readFileSync(destination).equals(desired)
	)
		return false;

	fsImpl.mkdirSync(path.dirname(destination), { recursive: true });
	if (fsImpl.existsSync(destination)) {
		writeAtomically(
			fsImpl,
			backupDestination(fsImpl, destination, now),
			fsImpl.readFileSync(destination),
		);
	}
	writeAtomically(fsImpl, destination, desired);
	return true;
}

function reconcileRequires(mainText) {
	const lines = mainText.split(/\r\n|\n|\r/);
	const bindingOccurrences = lines.filter(
		(line) => line === BINDINGS_REQUIRE,
	).length;
	const workspaceOccurrences = lines.filter(
		(line) => line === WORKSPACES_REQUIRE,
	).length;
	if (
		bindingOccurrences === 1 &&
		workspaceOccurrences === 1 &&
		lines.indexOf(BINDINGS_REQUIRE) < lines.indexOf(WORKSPACES_REQUIRE)
	)
		return { changed: false, text: mainText };

	const newline = mainText.includes("\r\n") ? "\r\n" : "\n";
	const unrelated = lines.filter(
		(line) => line !== BINDINGS_REQUIRE && line !== WORKSPACES_REQUIRE,
	);
	let text = unrelated.join(newline);
	if (text && !text.endsWith(newline)) text += newline;
	return {
		changed: true,
		text: `${text}${BINDINGS_REQUIRE}${newline}${WORKSPACES_REQUIRE}${newline}`,
	};
}

function refusal(message) {
	return {
		status: "refused",
		message,
		bindingsChanged: false,
		overlayChanged: false,
		gamingChanged: false,
		scriptChanged: false,
		sourceChanged: false,
		reloaded: false,
		replayed: false,
	};
}

/**
 * Omarchy 4.6 entry gate shared by workspace deploy and the 3→4 migration:
 * the overlays bind `{ omarchy = "files" }` and rely on stock `files-cwd`, so
 * refuse unless 4.6+ and every Files binary is present. Never mutates.
 */
export async function checkOmarchyFilesGate({
	captureCommandImpl = runCommandCapture,
	env = process.env,
	logImpl = log,
	versionResult,
	whichImpl = Bun.which,
} = {}) {
	const gate = await checkOmarchyAtLeast({
		major: 4,
		minor: 6,
		captureCommandImpl,
		env,
		logImpl,
		versionResult,
	});
	if (!gate.ok) return { ...gate, failed: "version" };

	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	if (capabilities.launchFiles) return gate;
	const missing = capabilities.missing.launchFiles;
	const message = `Omarchy Files capability is incomplete; missing: ${missing.join(", ")}.`;
	logImpl.warning(message);
	return {
		ok: false,
		status: "refused",
		message,
		missing,
		failed: "capability",
		major: gate.major,
	};
}

function shellEscape(value) {
	return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

/**
 * Deploy the device-specific Omarchy v4 workspace overlay to its stable Lua
 * module name. Unknown device types fall back to `pc` through readDeviceType.
 */
export async function configureOmarchyWorkspaces({
	home = homedir(),
	hostname = systemHostname(),
	projectRoot = ROOT,
	fsImpl = fs,
	now = Date.now,
	env = process.env,
	captureCommandImpl = runCommandCapture,
	runCommandImpl = runCommand,
	logImpl = log,
	versionResult,
	whichImpl = Bun.which,
} = {}) {
	const deviceType = readDeviceType(home);
	if (isEngineeringWorker(deviceType)) {
		const message = `Workspaces are not supported on ${deviceType}.`;
		logImpl.warning(message);
		return refusal(message);
	}
	const gate = await checkOmarchyFilesGate({
		captureCommandImpl,
		env,
		logImpl,
		versionResult,
		whichImpl,
	});
	if (!gate.ok) return refusal(gate.message);

	const hyprDirectory = path.join(home, ".config", "hypr");
	const main = path.join(hyprDirectory, "hyprland.lua");
	if (!fsImpl.existsSync(main)) {
		const message = `Workspace deployment refused: Omarchy v4 Hyprland config not found at ${main}.`;
		logImpl.warning(message);
		return refusal(message);
	}

	const workspaceProfile =
		deviceType === "pc" && hostname.split(".")[0] === "io" ? "io" : deviceType;
	const sourceDirectory = path.join(
		projectRoot,
		"configs",
		"omarchy",
		"haoshoku",
	);
	const overlayDirectory = path.join(hyprDirectory, "haoshoku");
	const bindingsDestination = path.join(overlayDirectory, "bindings.lua");
	const workspacesDestination = path.join(overlayDirectory, "workspaces.lua");
	const scriptDestination = path.join(
		home,
		".local",
		"bin",
		"haoshoku-special-workspace",
	);

	const bindingsChanged = deployFile(
		fsImpl,
		path.join(sourceDirectory, "bindings.lua"),
		bindingsDestination,
		now,
	);
	const overlayChanged = deployFile(
		fsImpl,
		path.join(sourceDirectory, `workspaces-${workspaceProfile}.lua`),
		workspacesDestination,
		now,
	);
	deployFile(
		fsImpl,
		path.join(sourceDirectory, "workspace_targets.lua"),
		path.join(overlayDirectory, "workspace_targets.lua"),
		now,
	);
	deployFile(
		fsImpl,
		path.join(
			projectRoot,
			"configs",
			"omarchy",
			`workspace-monitors-${workspaceProfile}`,
		),
		path.join(home, ".config", "haoshoku", "workspace-monitors"),
		now,
	);
	for (const name of [
		"haoshoku-workspace-target",
		"haoshoku-gaming-workspace",
	]) {
		const destination = path.join(home, ".local", "bin", name);
		deployFile(
			fsImpl,
			path.join(projectRoot, "configs", "scripts", name),
			destination,
			now,
		);
		if ((fsImpl.statSync(destination).mode & 0o111) !== 0o111)
			fsImpl.chmodSync(destination, 0o755);
	}
	deployFile(
		fsImpl,
		path.join(sourceDirectory, "primary_app.lua"),
		path.join(overlayDirectory, "primary_app.lua"),
		now,
	);

	// The shipped overlay carries the default gaming autostart (Steam only).
	// Reconcile the deployed copy with the persisted gaming policy so a redeploy
	// never reverts an explicit `--gaming-*-autostart` choice.
	let gamingChanged = false;
	if (ensureGamingConfig({ home, fsImpl, logger: logImpl })) {
		gamingChanged = syncDeployedGamingAutostart({
			home,
			fsImpl,
			logger: logImpl,
			now,
		}).changed;
	}

	const scriptChanged = deployFile(
		fsImpl,
		path.join(projectRoot, "configs", "scripts", "haoshoku-special-workspace"),
		scriptDestination,
		now,
	);
	if (
		scriptChanged ||
		(fsImpl.statSync(scriptDestination).mode & 0o111) !== 0o111
	)
		fsImpl.chmodSync(scriptDestination, 0o755);
	const primaryScript = path.join(
		home,
		".local",
		"bin",
		"haoshoku-primary-app",
	);
	deployFile(
		fsImpl,
		path.join(projectRoot, "configs", "scripts", "haoshoku-primary-app"),
		primaryScript,
		now,
	);
	if ((fsImpl.statSync(primaryScript).mode & 0o111) !== 0o111)
		fsImpl.chmodSync(primaryScript, 0o755);
	const primaryConfig = path.join(home, ".config", "haoshoku", "primary-app");
	// Migrate exact Haoshoku defaults; preserve custom executables and classes.
	if (
		!fsImpl.existsSync(primaryConfig) ||
		["stably-orca\n", "t3code-nightly\ncom.t3tools.T3Code\n"].includes(
			fsImpl.readFileSync(primaryConfig, "utf8"),
		)
	) {
		fsImpl.mkdirSync(path.dirname(primaryConfig), { recursive: true });
		writeAtomically(fsImpl, primaryConfig, PRIMARY_APP_DEFAULT);
	}

	const mainText = fsImpl.readFileSync(main, "utf8");
	const requires = reconcileRequires(mainText);
	if (requires.changed) {
		writeAtomically(
			fsImpl,
			backupDestination(fsImpl, main, now),
			fsImpl.readFileSync(main),
		);
		writeAtomically(fsImpl, main, requires.text);
	}

	let reloaded = false;
	let replayed = false;
	const globalOverride = ["hyprmoncfg-monitors.lua", "monitors.lua"].some(
		(name) => {
			const generatedPath = path.join(hyprDirectory, name);
			const generated = fsImpl.existsSync(generatedPath)
				? fsImpl.readFileSync(generatedPath, "utf8")
				: "";
			return /o\.workspaces\.(?:enabled|reconcile|focus|move_window|move_to_monitor)\s*=|function\s+o\.workspaces\.|hl\.workspace_rule\([^\n]*workspace\s*=\s*"\d+"[^\n]*monitor\s*=/.test(
				generated,
			);
		},
	);
	if (env.HYPRLAND_INSTANCE_SIGNATURE && globalOverride) {
		logImpl.warning(
			"Workspace files staged; reload and login replay deferred: regenerate hyprmoncfg-monitors.lua (or legacy monitors.lua) with hyprmoncfg workspace strategy Off first. Remove the entire generated o.workspaces override and global rules through hyprmoncfg, then rerun --workspaces. Haoshoku left both generated outputs untouched.",
		);
	} else if (env.HYPRLAND_INSTANCE_SIGNATURE) {
		reloaded = Boolean(await runCommandImpl("hyprctl reload"));
		if (reloaded) {
			replayed = Boolean(
				await runCommandImpl(
					`${shellEscape(scriptDestination)} numbered-login 7 ghostty`,
				),
			);
			await runCommandImpl(`${shellEscape(primaryScript)} login`);
		}
	} else {
		logImpl.info(
			"Hyprland is not active; workspace reload and exec-once replay are deferred to login.",
		);
	}

	return {
		bindingsChanged,
		overlayChanged,
		gamingChanged,
		scriptChanged,
		sourceChanged: requires.changed,
		reloaded,
		replayed,
	};
}

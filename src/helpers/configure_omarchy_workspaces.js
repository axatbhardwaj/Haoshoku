import fs from "node:fs";
import { homedir } from "node:os";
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
// Pre-4.6 helpers. They are retired by backup-then-prune here, never by the
// user-script installer, so a live desktop still calling them keeps them.
const RETIRED_SCRIPTS = [
	"haoshoku-special-workspace",
	"haoshoku-workspace-target",
	"haoshoku-primary-app",
];
const RETIRED_MODULES = ["workspace_targets", "primary_app", "voa_desk"];

function writeAtomically(fsImpl, destination, contents) {
	const temporary = path.join(
		path.dirname(destination),
		`.${path.basename(destination)}.tmp.${process.pid}`,
	);
	fsImpl.writeFileSync(temporary, contents);
	fsImpl.renameSync(temporary, destination);
}

function uniquePath(fsImpl, base) {
	let candidate = base;
	let collision = 1;
	while (fsImpl.existsSync(candidate)) {
		candidate = `${base}.${collision}`;
		collision += 1;
	}
	return candidate;
}

function backupDestination(fsImpl, destination, now) {
	return uniquePath(fsImpl, `${destination}.bak.${now()}`);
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
		sourceChanged: false,
		reloaded: false,
		pruned: [],
		pruneDeferred: message,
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

function retiredArtifacts(home) {
	const overlay = path.join(home, ".config", "hypr", "haoshoku");
	return [
		...RETIRED_MODULES.map((name) => path.join(overlay, `${name}.lua`)),
		path.join(home, ".config", "haoshoku", "workspace-monitors"),
		...RETIRED_SCRIPTS.map((name) => path.join(home, ".local", "bin", name)),
	];
}

/**
 * Every `.lua` path Hyprland could load from below `directory`, following
 * symlinked files and directories. Directories are entered once each by real
 * path, which stops cycles; every `.lua` name is kept, even an alias of a file
 * already seen under another name. Entries that cannot be resolved or listed
 * come back as `unreadable`, so callers can fail closed.
 */
function luaFilesBelow(fsImpl, directory) {
	const files = [];
	const unreadable = [];
	const enteredDirectories = new Set();
	const visit = (entryPath) => {
		let real;
		let stats;
		try {
			real = fsImpl.realpathSync(entryPath);
			stats = fsImpl.statSync(entryPath);
		} catch {
			unreadable.push(entryPath);
			return;
		}
		if (stats.isDirectory()) {
			if (enteredDirectories.has(real)) return;
			enteredDirectories.add(real);
			let names;
			try {
				names = fsImpl.readdirSync(entryPath);
			} catch {
				unreadable.push(entryPath);
				return;
			}
			for (const name of names) visit(path.join(entryPath, name));
		} else if (stats.isFile() && entryPath.endsWith(".lua"))
			files.push({ path: entryPath, real });
	};
	if (fsImpl.existsSync(directory)) visit(directory);
	return { files, unreadable };
}

// `require "m"`, `require('m')`, `require [[m]]` and `require([==[m]==])`.
// Lua drops a line break right after a long-bracket opener.
const REQUIRES_RETIRED = new RegExp(
	String.raw`require\s*\(?\s*(?:["']|\[(=*)\[(?:\r\n|\n\r|\n|\r)?)hypr\.haoshoku\.(?:${RETIRED_MODULES.join("|")})(?:["']|\]\1\])`,
);

/**
 * Deployed callers that would break if the retired files went away: the
 * browser and gaming helpers, any desktop entry whose Exec runs a retired
 * script, and any Hyprland Lua still requiring a retired module. `unreadable`
 * lists Hyprland config entries that could not be checked.
 */
function retiredCallers(fsImpl, home) {
	const read = (file) => fsImpl.readFileSync(file, "utf8");
	const callsRetired = (text) =>
		RETIRED_SCRIPTS.some((script) => text.includes(script));
	const callers = ["haoshoku-browser", "haoshoku-gaming-workspace"]
		.map((name) => path.join(home, ".local", "bin", name))
		.filter((file) => fsImpl.existsSync(file) && callsRetired(read(file)));

	const applications = path.join(home, ".local", "share", "applications");
	if (fsImpl.existsSync(applications)) {
		for (const name of fsImpl.readdirSync(applications)) {
			const file = path.join(applications, name);
			if (
				!name.endsWith(".desktop") ||
				!fsImpl.existsSync(file) ||
				!fsImpl.statSync(file).isFile()
			)
				continue;
			const execs = read(file)
				.split(/\r?\n/)
				.filter((line) => line.startsWith("Exec="));
			if (execs.some(callsRetired)) callers.push(file);
		}
	}

	const retired = new Set(
		retiredArtifacts(home)
			.filter((file) => fsImpl.existsSync(file))
			.map((file) => fsImpl.realpathSync(file)),
	);
	const { files, unreadable } = luaFilesBelow(
		fsImpl,
		path.join(home, ".config", "hypr"),
	);
	for (const file of files) {
		if (retired.has(file.real)) continue;
		let source;
		try {
			source = read(file.path);
		} catch {
			unreadable.push(file.path);
			continue;
		}
		if (REQUIRES_RETIRED.test(source)) callers.push(file.path);
	}
	return { callers, unreadable };
}

function hyprlandRunsElsewhere(fsImpl, env) {
	const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
	const instances = path.join(runtime, "hypr");
	return (
		fsImpl.existsSync(instances) && fsImpl.readdirSync(instances).length > 0
	);
}

/** Copy every retired file to a collision-safe backup, then delete it. */
function pruneRetired(fsImpl, home, now) {
	const backups = path.join(home, ".config", "haoshoku", "backups");
	const pruned = [];
	for (const file of retiredArtifacts(home)) {
		if (!fsImpl.existsSync(file)) continue;
		fsImpl.mkdirSync(backups, { recursive: true });
		fsImpl.copyFileSync(
			file,
			uniquePath(fsImpl, path.join(backups, `${path.basename(file)}.${now()}`)),
			fs.constants.COPYFILE_EXCL,
		);
		fsImpl.rmSync(file);
		pruned.push(file);
	}
	return pruned;
}

/**
 * Deploy the Omarchy 4.6 binding and workspace overlays (one geometric
 * workspaces.lua for every desktop) plus the gaming helper, then retire the
 * pre-4.6 workspace files. Retirement backs each file up first and waits until
 * no deployed caller needs it and the running Hyprland, if any, has reloaded
 * onto the new overlays without config errors.
 */
export async function configureOmarchyWorkspaces({
	home = homedir(),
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

	const sourceDirectory = path.join(
		projectRoot,
		"configs",
		"omarchy",
		"haoshoku",
	);
	const overlayDirectory = path.join(hyprDirectory, "haoshoku");
	const bindingsChanged = deployFile(
		fsImpl,
		path.join(sourceDirectory, "bindings.lua"),
		path.join(overlayDirectory, "bindings.lua"),
		now,
	);
	const overlayChanged = deployFile(
		fsImpl,
		path.join(sourceDirectory, "workspaces.lua"),
		path.join(overlayDirectory, "workspaces.lua"),
		now,
	);
	const gamingScript = path.join(
		home,
		".local",
		"bin",
		"haoshoku-gaming-workspace",
	);
	deployFile(
		fsImpl,
		path.join(projectRoot, "configs", "scripts", "haoshoku-gaming-workspace"),
		gamingScript,
		now,
	);
	if ((fsImpl.statSync(gamingScript).mode & 0o111) !== 0o111)
		fsImpl.chmodSync(gamingScript, 0o755);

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

	const reload = await reloadHyprland({
		fsImpl,
		hyprDirectory,
		env,
		runCommandImpl,
		captureCommandImpl,
		logImpl,
	});
	const { callers, unreadable } = reload.deferred
		? { callers: [], unreadable: [] }
		: retiredCallers(fsImpl, home);
	const pruneDeferred =
		reload.deferred ??
		(unreadable.length > 0
			? `cannot read ${unreadable.join(", ")} to rule out callers`
			: callers.length > 0
				? `still referenced by ${callers.join(", ")}`
				: null);
	const pruned = pruneDeferred ? [] : pruneRetired(fsImpl, home, now);
	if (pruneDeferred && retiredArtifacts(home).some((f) => fsImpl.existsSync(f)))
		logImpl.warning(
			`Legacy workspace files kept (${pruneDeferred}); rerun --workspaces once that is resolved to back them up under ~/.config/haoshoku/backups and remove them.`,
		);
	else if (pruned.length > 0)
		logImpl.info(
			`Retired ${pruned.length} legacy workspace files; backups are in ~/.config/haoshoku/backups.`,
		);

	return {
		bindingsChanged,
		overlayChanged,
		gamingChanged,
		sourceChanged: requires.changed,
		reloaded: reload.reloaded,
		pruned,
		pruneDeferred,
	};
}

/**
 * Reload a reachable Hyprland onto the deployed overlays. `deferred` names
 * why retired files must stay: an override that would fight the overlays, a
 * failed reload, config errors, or a session this shell cannot reach.
 */
async function reloadHyprland({
	fsImpl,
	hyprDirectory,
	env,
	runCommandImpl,
	captureCommandImpl,
	logImpl,
}) {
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
			"Workspace files staged; reload deferred: a leftover hyprmoncfg-monitors.lua (or monitors.lua) still overrides o.workspaces or sets global workspace rules. Retire hyprmoncfg with the native-monitor runbook in README/omarchy-workspaces.md, then rerun --workspaces. Haoshoku left both files untouched.",
		);
		return {
			reloaded: false,
			deferred: "a hyprmoncfg workspace override defers the reload",
		};
	}
	if (env.HYPRLAND_INSTANCE_SIGNATURE) {
		if (!(await runCommandImpl("hyprctl reload")))
			return { reloaded: false, deferred: "hyprctl reload failed" };
		const errors = await captureCommandImpl("hyprctl configerrors");
		if (errors?.exitCode !== 0 || String(errors?.stdout ?? "").trim() !== "")
			return {
				reloaded: true,
				deferred: "hyprctl configerrors reported errors after the reload",
			};
		return { reloaded: true, deferred: null };
	}
	if (hyprlandRunsElsewhere(fsImpl, env))
		return {
			reloaded: false,
			deferred:
				"Hyprland is running but this shell has no HYPRLAND_INSTANCE_SIGNATURE (for example over SSH); reload from the desktop session",
		};
	logImpl.info(
		"Hyprland is not active; workspace overlays load at the next login.",
	);
	return { reloaded: false, deferred: null };
}

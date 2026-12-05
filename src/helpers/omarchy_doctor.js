import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { isEngineeringWorker } from "../common/device_type.js";
import {
	OMARCHY_PATH,
	omarchyEnv,
	runOmarchy,
} from "../common/omarchy_command.js";
import {
	omarchyVersion,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { readDeviceType } from "../common/utils.js";
import {
	BAR_SECTIONS,
	parseBarManifest,
	readLiveBar,
	readPluginSnapshot,
} from "./configure_omarchy_bar.js";
import {
	OMAKADE_AUTOSTART_LINE,
	STEAM_AUTOSTART_LINE,
} from "./configure_gaming.js";

/**
 * Read-only Omarchy 4.6 drift doctor. It reads files and runs only the fixed
 * read-only commands below; it never writes, and reports personal settings by
 * key name only.
 */
const DOCTOR_CLASSES = ["broken", "schema-drift", "personal", "unverified"];

const DOCTOR_COMMANDS = new Set([
	"omarchy version",
	"omarchy icons current",
	"omarchy icons list",
	"omarchy plugin list --json",
	"systemctl --user is-active hyprmoncfgd.service",
	"hyprctl configerrors",
]);

/** Capabilities each role needs; workers only apply version and appearance. */
const REQUIRED_CAPABILITIES = {
	desktop: ["bar", "icons", "launchFiles", "hyprlandMonitor"],
	worker: ["icons"],
};
/** Overlay modules hyprland.lua must load, deployed as `<module>.lua`. */
const OVERLAY_MODULES = ["bindings", "workspaces"];
const GAMING_LINES = new Set([STEAM_AUTOSTART_LINE, OMAKADE_AUTOSTART_LINE]);
/** Overlay modules hyprland.lua may load; dictation is wired by its own helper. */
const MAIN_MODULES = new Set(["bindings", "workspaces", "dictation"]);
/** Retired overlay modules; voa_desk was retired explicitly at OM-4 approval. */
const RETIRED_MODULES = new Set([
	"voa_desk",
	"workspace_targets",
	"primary_app",
]);
// `require("m")`, `require 'm'`, `require [[m]]` and `require([==[m]==])`.
const REQUIRE_CALL =
	/(?<![\w.:])require\s*(?:\(\s*)?(?:"([^"\n]*)"|'([^'\n]*)'|\[(=*)\[(?:\r\n|\n)?([\s\S]*?)\]\3\])(?:\s*\))?/g;
const HAOSHOKU_PREFIX = "hypr.haoshoku.";
const LEGACY_FILES = [
	".config/hypr/haoshoku/voa_desk.lua",
	".config/hypr/haoshoku/workspace_targets.lua",
	".config/hypr/haoshoku/primary_app.lua",
	".config/haoshoku/workspace-monitors",
	".local/bin/haoshoku-special-workspace",
	".local/bin/haoshoku-workspace-target",
	".local/bin/haoshoku-primary-app",
];
const RETIRED_PLUGINS = ["xzat.tray", "crmne.hyprmoncfg"];

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

function createContext({ home, fsImpl, runImpl, env }) {
	const findings = [];
	return {
		home,
		fsImpl,
		env,
		findings,
		add(cls, area, message, evidence = "") {
			findings.push({ class: cls, area, message, evidence });
		},
		read(file) {
			try {
				return fsImpl.readFileSync(file, "utf8");
			} catch {
				return null;
			}
		},
		exists: (file) => fsImpl.existsSync(file),
		runImpl,
	};
}

/** Run one allowlisted read-only command with the system OMARCHY_PATH. */
async function runDoctorCommand(ctx, argv) {
	if (!DOCTOR_COMMANDS.has(argv.join(" "))) {
		throw new Error(`omarchy doctor refuses ${argv.join(" ")}`);
	}
	try {
		return await ctx.runImpl(argv, { env: omarchyEnv(ctx.env) });
	} catch (error) {
		return { exitCode: 127, stdout: "", stderr: error?.message ?? "" };
	}
}

async function checkVersion(ctx) {
	const result = await runDoctorCommand(ctx, ["omarchy", "version"]);
	const version = omarchyVersion(result);
	if (!version) {
		ctx.add(
			"broken",
			"version",
			"Omarchy is installed but `omarchy version` failed.",
			`exit ${result.exitCode}`,
		);
	} else if (version.major < 4 || (version.major === 4 && version.minor < 6)) {
		ctx.add(
			"broken",
			"version",
			"Haoshoku needs Omarchy 4.6 or newer.",
			`${version.major}.${version.minor}`,
		);
	}
}

function checkCapabilities(ctx, capabilities, role) {
	const missing = REQUIRED_CAPABILITIES[role].flatMap(
		(name) => capabilities.missing[name],
	);
	if (missing.length > 0) {
		ctx.add(
			"broken",
			"capability",
			"Required Omarchy binaries are missing.",
			missing.join(", "),
		);
	}
}

async function checkAppearance(ctx, projectRoot, capabilities) {
	let manifest;
	try {
		manifest = JSON.parse(
			ctx.read(path.join(projectRoot, "configs", "omarchy", "appearance.json")),
		);
	} catch {
		return ctx.add(
			"unverified",
			"appearance",
			"configs/omarchy/appearance.json is unreadable.",
		);
	}
	if (!manifest?.iconSet || !capabilities.icons) return;
	const slug = (name) => name.trim().toLowerCase().replaceAll(" ", "-");
	const listed = await runDoctorCommand(ctx, ["omarchy", "icons", "list"]);
	if (listed.exitCode !== 0) {
		return ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons list` failed.",
			`exit ${listed.exitCode}`,
		);
	}
	const sets = listed.stdout.split("\n").filter((line) => line.trim());
	if (!sets.some((line) => slug(line) === slug(manifest.iconSet))) {
		return ctx.add(
			"broken",
			"appearance",
			"The manifest icon set is not offered by `omarchy icons list`.",
			"iconSet",
		);
	}
	const current = await runDoctorCommand(ctx, ["omarchy", "icons", "current"]);
	if (current.exitCode !== 0) {
		ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons current` failed.",
			`exit ${current.exitCode}`,
		);
	} else if (slug(current.stdout) !== slug(manifest.iconSet)) {
		ctx.add(
			"personal",
			"appearance",
			"Live icon set differs from the manifest.",
			"iconSet",
		);
	}
}

/**
 * Lua source with every comment removed, keeping strings (so `"a -- b"`
 * survives) and line breaks. Handles `--[[ ]]` block comments and long
 * bracket strings.
 */
function luaCode(source) {
	const longOpen = /\[(=*)\[/y;
	let code = "";
	let index = 0;
	const skipLong = (start, level) => {
		const close = source.indexOf(`]${level}]`, start);
		return close === -1 ? source.length : close + level.length + 2;
	};
	while (index < source.length) {
		const character = source[index];
		if (character === '"' || character === "'") {
			let end = index + 1;
			while (end < source.length && !["\n", character].includes(source[end]))
				end += source[end] === "\\" ? 2 : 1;
			code += source.slice(index, end + 1);
			index = end + 1;
			continue;
		}
		longOpen.lastIndex = index;
		const long = character === "[" && longOpen.exec(source);
		if (long) {
			const end = skipLong(index + long[0].length, long[1]);
			code += source.slice(index, end);
			index = end;
			continue;
		}
		if (source.startsWith("--", index)) {
			longOpen.lastIndex = index + 2;
			const block = longOpen.exec(source);
			const end = block
				? skipLong(index + 2 + block[0].length, block[1])
				: (source.indexOf("\n", index) + 1 || source.length + 1) - 1;
			code += source.slice(index, end).replace(/[^\n]/g, "");
			index = end;
			continue;
		}
		code += character;
		index += 1;
	}
	return code;
}

/** Active `require("hypr.haoshoku.<module>")` calls in comment-free Lua code. */
function haoshokuRequires(code) {
	return [...code.matchAll(REQUIRE_CALL)]
		.map((match) => ({
			text: match[0],
			name: (match[1] ?? match[2] ?? match[4]).trim(),
		}))
		.filter(({ name }) => name.startsWith(HAOSHOKU_PREFIX))
		.map(({ text, name }) => ({
			text,
			module: name.slice(HAOSHOKU_PREFIX.length),
		}));
}

/** A local `require("hypr.haoshoku.<module>")` the repo does not ship. */
function classifyExtraRequire(ctx, area, module) {
	const evidence = `require("hypr.haoshoku.${module}")`;
	if (RETIRED_MODULES.has(module)) {
		ctx.add(
			"schema-drift",
			area,
			"Retired overlay module is still required.",
			evidence,
		);
	} else {
		ctx.add("personal", area, "Local extra overlay module.", evidence);
	}
}

/** hyprland.lua must load both overlays; other Haoshoku modules are classified. */
function checkRequires(ctx, hypr) {
	const main = ctx.read(path.join(hypr, "hyprland.lua")) ?? "";
	const modules = haoshokuRequires(luaCode(main)).map(({ module }) => module);
	for (const module of modules) {
		if (!MAIN_MODULES.has(module)) {
			classifyExtraRequire(ctx, "hyprland.lua", module);
		}
	}
	const missing = OVERLAY_MODULES.filter((module) => !modules.includes(module));
	if (missing.length > 0) {
		ctx.add(
			"broken",
			"hyprland.lua",
			"hyprland.lua does not load the Haoshoku overlays.",
			missing
				.map((module) => `require("${HAOSHOKU_PREFIX}${module}")`)
				.join(", "),
		);
	}
}

/** Compare a deployed overlay with the repo, setting aside sanctioned local lines. */
function checkOverlay(ctx, name, repoText, deployedText, whichImpl) {
	if (deployedText === null) {
		return ctx.add(
			"broken",
			name,
			`${name} is not deployed.`,
			`~/.config/hypr/haoshoku/${name}`,
		);
	}
	// Comments and blank lines are not drift; configure_gaming.js toggles its
	// autostart lines on either side.
	const lines = (code) =>
		code
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !GAMING_LINES.has(line));
	const repoCode = luaCode(repoText);
	const repoModules = new Set(
		haoshokuRequires(repoCode).map(({ module }) => module),
	);
	const deployedCode = luaCode(deployedText);
	let kept = deployedCode;
	for (const { text, module } of haoshokuRequires(deployedCode)) {
		if (repoModules.has(module)) continue;
		classifyExtraRequire(ctx, name, module);
		kept = kept.replace(text, "");
	}
	if (!isDeepStrictEqual(lines(kept), lines(repoCode))) {
		ctx.add(
			"broken",
			name,
			`Deployed ${name} differs from the repo; rerun haoshoku --workspaces.`,
			"content differs",
		);
	}
	if (
		/\bnautilus\b/.test(deployedCode) &&
		!whichImpl("nautilus", { PATH: ctx.env.PATH })
	) {
		ctx.add("broken", name, `${name} launches a missing binary.`, "nautilus");
	}
}

function checkLegacyFiles(ctx) {
	for (const file of LEGACY_FILES) {
		if (ctx.exists(path.join(ctx.home, file))) {
			ctx.add(
				"schema-drift",
				"workspaces",
				"Retired pre-4.6 workspace file is still deployed.",
				`~/${file}`,
			);
		}
	}
}

/** Every swap-registry stock literal must still ship in Omarchy's default binds. */
function checkSwapRegistry(ctx, projectRoot, omarchyPath) {
	let swaps;
	try {
		swaps = JSON.parse(
			ctx.read(
				path.join(projectRoot, "configs", "omarchy", "keybinding-swaps.json"),
			),
		).swaps;
	} catch {
		return ctx.add(
			"unverified",
			"keybindings",
			"configs/omarchy/keybinding-swaps.json is unreadable.",
		);
	}
	const stockDir = path.join(omarchyPath, "default", "hypr");
	const luaText = (dir) =>
		ctx.fsImpl
			.readdirSync(dir, { withFileTypes: true })
			.map((entry) => {
				const file = path.join(dir, entry.name);
				if (entry.isDirectory()) return luaText(file);
				return entry.name.endsWith(".lua") ? (ctx.read(file) ?? "") : "";
			})
			.join("\n");
	let stock;
	try {
		stock = luaText(stockDir);
	} catch {
		return ctx.add(
			"unverified",
			"keybindings",
			"Stock Omarchy bindings are unreadable.",
			stockDir,
		);
	}
	for (const swap of swaps) {
		// dictation.lua's F9 hold is personal and has no stock counterpart.
		if (swap.config_file.endsWith("dictation.lua")) continue;
		if (!stock.includes(swap.previous_binding)) {
			ctx.add(
				"schema-drift",
				"keybindings",
				"Swap registry records a stock binding Omarchy no longer ships.",
				swap.hl_unbind,
			);
		}
	}
}

/** Live layout entries with their section, normalized to `{ section, id, entry }`. */
function liveEntries(bar) {
	const layout = isObject(bar.layout) ? bar.layout : {};
	return Object.entries(layout).flatMap(([section, entries]) =>
		(Array.isArray(entries) ? entries : [])
			.map((entry) => ({
				section,
				entry,
				id: typeof entry === "string" ? entry : entry?.id,
			}))
			.filter(({ id }) => typeof id === "string"),
	);
}

function checkLegacyBarKeys(ctx, bar, entries, clones) {
	if ("transparent" in bar) {
		ctx.add(
			"schema-drift",
			"bar",
			"shell.json still has the pre-4.6 transparent key.",
			"bar.transparent",
		);
	}
	const trays = entries.filter(
		({ id }) => (clones.get(id) ?? id) === "omarchy.tray",
	);
	if (
		trays.some(({ entry }) => isObject(entry) && "embeddedWidgets" in entry)
	) {
		ctx.add(
			"schema-drift",
			"bar",
			"The tray entry still has the legacy embedded widget list.",
			"omarchy.tray.embeddedWidgets",
		);
	}
}

/** Personal bar choices, reported by widget id or key name, never by value. */
function checkBarPreferences(ctx, manifest, bar, entries, clones) {
	const personal = (message, evidence) =>
		ctx.add("personal", "bar", message, evidence);
	if ((bar.position ?? "top") !== manifest.position)
		personal("Bar position differs from the manifest.", "position");
	const background =
		bar.background ?? (bar.transparent === false ? "opaque" : "none");
	if (background !== manifest.background)
		personal("Bar background differs from the manifest.", "background");

	const declared = new Map(
		BAR_SECTIONS.flatMap((section) =>
			manifest.widgets[section].map((id) => [id, section]),
		),
	);
	const effective = (id) =>
		entries.find((e) => e.id === id) ??
		entries.find((e) => clones.get(e.id) === id);
	for (const [id, section] of declared) {
		const live = effective(id);
		if (!live) personal("Declared widget is missing from the bar.", id);
		else if (live.section !== section)
			personal("Declared widget sits in another section.", id);
	}
	for (const section of BAR_SECTIONS) {
		const wanted = manifest.widgets[section].filter(
			(id) => effective(id)?.section === section,
		);
		const order = entries
			.filter((e) => e.section === section)
			.map((e) => (declared.has(e.id) ? e.id : clones.get(e.id)))
			.filter((id) => wanted.includes(id));
		if (!isDeepStrictEqual([...new Set(order)], wanted))
			personal("Widget order differs from the manifest.", section);
	}
	for (const { id, entry } of entries) {
		const source = clones.get(id);
		const duplicate = source && entries.some((e) => e.id === source);
		if (!declared.has(id) && (!declared.has(source) || duplicate))
			personal("Live-only bar widget.", id);
		if (!isObject(entry)) continue;
		const managed =
			manifest.settings[source ?? id] ?? manifest.settings[id] ?? {};
		for (const key of Object.keys(entry)) {
			if (key === "id" || key === "embeddedWidgets") continue;
			if (key in managed) {
				if (!isDeepStrictEqual(entry[key], managed[key]))
					personal("Managed widget setting differs.", `${source ?? id}.${key}`);
			} else personal("Undeclared per-widget setting.", `${id}.${key}`);
		}
	}
	for (const [id, values] of Object.entries(manifest.settings)) {
		const live = effective(id);
		for (const key of Object.keys(values)) {
			if (live && !(isObject(live.entry) && key in live.entry))
				personal("Managed widget setting is unset.", `${id}.${key}`);
		}
	}
}

function checkPluginInventory(ctx, projectRoot, snapshot, entries) {
	const absent = [
		...new Set(
			entries.map(({ id }) => id).filter((id) => !snapshot.ids.has(id)),
		),
	];
	if (absent.length > 0) {
		ctx.add(
			"broken",
			"bar",
			"The bar shows widgets whose plugin is not installed.",
			absent.join(", "),
		);
	}
	let catalog;
	try {
		catalog = new Set(
			JSON.parse(
				ctx.read(path.join(projectRoot, "common", "omarchy-plugins.json")),
			).map(({ id }) => id),
		);
	} catch {
		return ctx.add(
			"unverified",
			"plugins",
			"common/omarchy-plugins.json is unreadable.",
		);
	}
	for (const id of snapshot.ids) {
		if (RETIRED_PLUGINS.includes(id))
			ctx.add("personal", "plugins", "Retired plugin is still installed.", id);
		else if (!id.startsWith("omarchy.") && !catalog.has(id))
			ctx.add(
				"personal",
				"plugins",
				"Plugin installed outside the manifest.",
				id,
			);
	}
}

async function checkBar(ctx, projectRoot, capabilities) {
	const live = readLiveBar(
		ctx.fsImpl,
		path.join(ctx.home, ".config", "omarchy", "shell.json"),
	);
	if (!live.ok) {
		return ctx.add(
			"broken",
			"bar",
			"shell.json is malformed; Omarchy cannot read the bar.",
			"~/.config/omarchy/shell.json",
		);
	}
	const snapshot = capabilities.bar
		? await readPluginSnapshot((argv) => runDoctorCommand(ctx, argv), ctx.env)
		: { ok: false, reason: "bar capability is missing" };
	if (!snapshot.ok) {
		ctx.add(
			"unverified",
			"plugins",
			"Omarchy plugin inventory is unavailable or incomplete (headless or still starting).",
			snapshot.reason,
		);
	}
	if (!live.shell)
		return ctx.add(
			"unverified",
			"bar",
			"shell.json is absent; the bar has not been written yet.",
		);
	let manifest;
	try {
		manifest = parseBarManifest(
			ctx.read(path.join(projectRoot, "configs", "omarchy", "bar.json")),
		);
	} catch {
		return ctx.add(
			"unverified",
			"bar",
			"configs/omarchy/bar.json is unreadable.",
		);
	}
	const clones = snapshot.ok ? snapshot.clones : new Map();
	const entries = liveEntries(live.bar);
	checkLegacyBarKeys(ctx, live.bar, entries, clones);
	checkBarPreferences(ctx, manifest, live.bar, entries, clones);
	if (snapshot.ok) checkPluginInventory(ctx, projectRoot, snapshot, entries);
}

async function checkMonitors(ctx, hypr) {
	const overrides = ctx.read(path.join(hypr, "hyprmoncfg-monitors.lua"));
	if (
		!overrides ||
		!/\bomarchy_monitor_panel_settings\s*=\s*false\b/.test(luaCode(overrides))
	)
		return;
	// hyprmoncfg appends a late `dofile` loader for its override to hyprland.lua.
	const main = ctx.read(path.join(hypr, "hyprland.lua")) ?? "";
	if (!luaCode(main).includes("hyprmoncfg-monitors")) {
		return ctx.add(
			"schema-drift",
			"monitors",
			"Leftover hyprmoncfg-monitors.lua is no longer loaded; see README/omarchy-workspaces.md.",
			"~/.config/hypr/hyprmoncfg-monitors.lua",
		);
	}
	const result = await runDoctorCommand(ctx, [
		"systemctl",
		"--user",
		"is-active",
		"hyprmoncfgd.service",
	]);
	const state = result.stdout.trim();
	if (["inactive", "failed"].includes(state)) {
		ctx.add(
			"broken",
			"monitors",
			"hyprmoncfg-monitors.lua disables Omarchy monitor settings but hyprmoncfgd is not running.",
			"~/.config/hypr/hyprmoncfg-monitors.lua",
		);
	} else if (["active", "activating", "reloading"].includes(state)) {
		ctx.add(
			"schema-drift",
			"monitors",
			"Retired hyprmoncfg still owns monitor settings; see README/omarchy-workspaces.md.",
			"hyprmoncfgd.service",
		);
	} else {
		ctx.add(
			"unverified",
			"monitors",
			"User systemd is unavailable; hyprmoncfgd state is unknown.",
			`exit ${result.exitCode}`,
		);
	}
}

async function checkConfigErrors(ctx) {
	if (!ctx.env.HYPRLAND_INSTANCE_SIGNATURE) {
		return ctx.add(
			"unverified",
			"hyprland",
			"No Hyprland session; config errors were not checked.",
			"HYPRLAND_INSTANCE_SIGNATURE unset",
		);
	}
	const result = await runDoctorCommand(ctx, ["hyprctl", "configerrors"]);
	if (result.exitCode !== 0) {
		ctx.add(
			"unverified",
			"hyprland",
			"hyprctl could not reach Hyprland (stale session?).",
			`exit ${result.exitCode}`,
		);
	} else if (result.stdout.trim()) {
		const count = result.stdout.trim().split("\n").length;
		ctx.add(
			"broken",
			"hyprland",
			"Hyprland reports config errors; run hyprctl configerrors.",
			`${count} line(s)`,
		);
	}
}

/**
 * Classify live Omarchy drift without changing anything. Returns
 * `{ findings: [{ class, area, message, evidence }] }`; a host without Omarchy
 * is skipped cleanly.
 */
export async function runOmarchyDoctor({
	home = homedir(),
	fsImpl = fs,
	runImpl = runOmarchy,
	whichImpl = Bun.which,
	projectRoot = PROJECT_ROOT,
	env = process.env,
	omarchyPath = OMARCHY_PATH,
	deviceType = readDeviceType(home),
} = {}) {
	if (!whichImpl("omarchy", { PATH: env.PATH })) {
		return { findings: [], skipped: "Omarchy is not installed" };
	}
	const ctx = createContext({ home, fsImpl, runImpl, env });
	const role = isEngineeringWorker(deviceType) ? "worker" : "desktop";
	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	await checkVersion(ctx);
	checkCapabilities(ctx, capabilities, role);
	await checkAppearance(ctx, projectRoot, capabilities);
	if (role === "desktop") {
		const hypr = path.join(home, ".config", "hypr");
		checkRequires(ctx, hypr);
		for (const name of OVERLAY_MODULES.map((module) => `${module}.lua`)) {
			const repoText =
				ctx.read(
					path.join(projectRoot, "configs", "omarchy", "haoshoku", name),
				) ?? "";
			checkOverlay(
				ctx,
				name,
				repoText,
				ctx.read(path.join(hypr, "haoshoku", name)),
				whichImpl,
			);
		}
		checkLegacyFiles(ctx);
		checkSwapRegistry(ctx, projectRoot, omarchyPath);
		await checkBar(ctx, projectRoot, capabilities);
		await checkMonitors(ctx, hypr);
		await checkConfigErrors(ctx);
	}
	return { findings: ctx.findings };
}

export function doctorExitCode(findings) {
	return findings.some((finding) => finding.class === "broken") ? 1 : 0;
}

export function formatDoctorReport(findings, { skipped } = {}) {
	if (skipped) return `Omarchy doctor: ${skipped}; nothing to check.`;
	if (findings.length === 0) return "Omarchy doctor: no drift found.";
	const lines = [];
	for (const cls of DOCTOR_CLASSES) {
		const group = findings.filter((finding) => finding.class === cls);
		if (group.length === 0) continue;
		lines.push(`${cls} (${group.length})`);
		for (const { area, message, evidence } of group) {
			lines.push(`  - ${area}: ${message}${evidence ? ` [${evidence}]` : ""}`);
		}
	}
	return lines.join("\n");
}

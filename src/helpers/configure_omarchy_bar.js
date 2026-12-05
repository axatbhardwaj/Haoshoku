import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { omarchyEnv, runOmarchy } from "../common/omarchy_command.js";
import {
	checkOmarchyAtLeast,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { log } from "../common/utils.js";

export const BAR_SECTIONS = [
	"left",
	"centerBegin",
	"center",
	"centerEnd",
	"right",
	"tray",
];
const POSITIONS = ["top", "bottom", "left", "right"];
const BACKGROUNDS = ["opaque", "glassy", "none"];
/** Clones Haoshoku retires: disabling restores their source in place. */
const RETIRED_CLONES = { "xzat.tray": "omarchy.tray" };

function resolvePaths({
	home = homedir(),
	projectRoot = PROJECT_ROOT,
	repoBarPath,
	manifestPath,
	liveShellPath,
} = {}) {
	return {
		repoBarPath:
			repoBarPath ?? path.join(projectRoot, "configs", "omarchy", "bar.json"),
		manifestPath:
			manifestPath ?? path.join(projectRoot, "common", "omarchy-plugins.json"),
		liveShellPath:
			liveShellPath ?? path.join(home, ".config", "omarchy", "shell.json"),
	};
}

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/** Parse and validate a schema-v2 bar manifest; throws on any violation. */
export function parseBarManifest(text) {
	const bar = JSON.parse(text);
	if (!isObject(bar) || bar.schemaVersion !== 2) {
		throw new Error("bar.json must be an object with schemaVersion 2");
	}
	if (!POSITIONS.includes(bar.position)) {
		throw new Error(`position must be one of ${POSITIONS.join(", ")}`);
	}
	if (!BACKGROUNDS.includes(bar.background)) {
		throw new Error(`background must be one of ${BACKGROUNDS.join(", ")}`);
	}
	if (!isObject(bar.widgets)) throw new Error("widgets must be an object");
	const seen = new Set();
	for (const [section, ids] of Object.entries(bar.widgets)) {
		if (!BAR_SECTIONS.includes(section)) {
			throw new Error(`unknown widget section ${section}`);
		}
		if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
			throw new Error(`widgets.${section} must be an array of ids`);
		}
		for (const id of ids) {
			if (seen.has(id)) throw new Error(`widget ${id} is declared twice`);
			seen.add(id);
		}
	}
	const settings = bar.settings ?? {};
	if (!isObject(settings)) throw new Error("settings must be an object");
	for (const [id, values] of Object.entries(settings)) {
		if (!seen.has(id)) throw new Error(`settings name undeclared widget ${id}`);
		if (!isObject(values)) throw new Error(`settings.${id} must be an object`);
	}
	return {
		...bar,
		widgets: Object.fromEntries(
			BAR_SECTIONS.map((section) => [section, bar.widgets[section] ?? []]),
		),
		settings,
	};
}

function readCatalogIds(fsImpl, manifestPath) {
	const catalog = JSON.parse(fsImpl.readFileSync(manifestPath, "utf8"));
	if (!Array.isArray(catalog)) {
		throw new Error("common/omarchy-plugins.json must contain an array");
	}
	return new Set(catalog.map(({ id }) => id));
}

/**
 * Same validity guard as configure_omarchy_plugins.js: a snapshot is trusted
 * only when it is a JSON array that lists at least one first-party plugin.
 */
export async function readPluginSnapshot(runOmarchyImpl, env) {
	let listed;
	try {
		listed = await runOmarchyImpl(["omarchy", "plugin", "list", "--json"], {
			env: omarchyEnv(env),
		});
	} catch (error) {
		return { ok: false, reason: `plugin list failed (${error?.message})` };
	}
	if (listed?.exitCode !== 0) {
		return { ok: false, reason: `plugin list exited ${listed?.exitCode}` };
	}
	let plugins;
	try {
		plugins = JSON.parse(listed.stdout);
	} catch {
		return { ok: false, reason: "plugin list returned invalid JSON" };
	}
	if (!Array.isArray(plugins)) {
		return { ok: false, reason: "plugin list is not a JSON array" };
	}
	plugins = plugins.filter((plugin) => typeof plugin?.id === "string");
	if (!plugins.some(({ id }) => id.startsWith("omarchy."))) {
		return { ok: false, reason: "plugin list has no first-party plugin ids" };
	}
	const clones = new Map(
		plugins
			.filter(({ enabled, clonedFrom }) => enabled && clonedFrom)
			.map(({ id, clonedFrom }) => [id, clonedFrom]),
	);
	return { ok: true, ids: new Set(plugins.map(({ id }) => id)), clones };
}

/** Omarchy stores a layout entry as either `"id"` or `{ id, ...settings }`. */
const entryIdOf = (entry) => (typeof entry === "string" ? entry : entry?.id);

/** Marks an entry normalized from a plain-string id. */
const PLAIN = Symbol("plain");

/** Layout entries normalized to objects; string entries become `{ id, [PLAIN] }`. */
function layoutEntries(bar) {
	const layout = isObject(bar?.layout) ? bar.layout : {};
	return Object.values(layout)
		.filter(Array.isArray)
		.flat()
		.filter((entry) => typeof entryIdOf(entry) === "string")
		.map((entry) =>
			typeof entry === "string" ? { id: entry, [PLAIN]: true } : entry,
		);
}

const positionOf = (bar) => bar?.position ?? "top";
/** Mirrors omarchy-bar's `current_background`, including legacy `transparent`. */
const backgroundOf = (bar) =>
	bar?.background ?? (bar?.transparent === false ? "opaque" : "none");

/** Every declared target the live bar does not satisfy yet. */
function barDrift(manifest, bar, clones) {
	const entries = layoutEntries(bar);
	const present = new Set(entries.map(({ id }) => id));
	const effectiveId = (id) =>
		present.has(id)
			? id
			: ([...clones].find(
					([clone, source]) => source === id && present.has(clone),
				)?.[0] ?? null);

	const drift = [];
	if (positionOf(bar) !== manifest.position) {
		drift.push({ kind: "position", value: manifest.position });
	}
	if (backgroundOf(bar) !== manifest.background) {
		drift.push({ kind: "background", value: manifest.background });
	}
	for (const section of BAR_SECTIONS) {
		manifest.widgets[section].forEach((id, index, ids) => {
			if (effectiveId(id)) return;
			const previous = ids[index - 1];
			const after = previous ? (effectiveId(previous) ?? previous) : null;
			drift.push({ kind: "widget", id, section, after });
		});
	}
	for (const [id, values] of Object.entries(manifest.settings)) {
		const target = effectiveId(id) ?? id;
		const entry = entries.find((candidate) => candidate.id === target);
		for (const [key, value] of Object.entries(values)) {
			if (!isDeepStrictEqual(entry?.[key], value)) {
				// Omarchy 4.6 `bar set` edits object entries only; a plain id is blocked.
				const kind = entry?.[PLAIN] ? "blocked-setting" : "setting";
				drift.push({ kind, id: target, source: id, key, value });
			}
		}
	}
	for (const retired of Object.keys(RETIRED_CLONES)) {
		if (present.has(retired)) drift.push({ kind: "retired", id: retired });
	}
	return drift;
}

function describeDrift(item) {
	if (item.kind === "widget") return `widget ${item.id}`;
	if (item.kind === "setting" || item.kind === "blocked-setting") {
		return `setting ${item.source}.${item.key}`;
	}
	if (item.kind === "retired") return `retired clone ${item.id}`;
	return item.kind;
}

function commandFor(item) {
	switch (item.kind) {
		case "position":
		case "background":
			return ["omarchy", "bar", item.kind, item.value];
		case "widget":
			return [
				"omarchy",
				"bar",
				"put",
				item.id,
				"--section",
				item.section,
				...(item.after ? ["--after", item.after] : []),
			];
		case "setting":
			return typeof item.value === "string"
				? ["omarchy", "bar", "set", item.id, item.key, item.value]
				: [
						"omarchy",
						"bar",
						"set",
						item.id,
						item.key,
						JSON.stringify(item.value),
						"--json",
					];
		default:
			return null;
	}
}

/** Retired clones that are enabled or still on the bar, plus clones to keep. */
function partitionClones(clones, liveBar) {
	const present = new Set(layoutEntries(liveBar).map(({ id }) => id));
	const retired = Object.keys(RETIRED_CLONES).filter(
		(id) => clones.has(id) || present.has(id),
	);
	const kept = new Map([...clones].filter(([id]) => !(id in RETIRED_CLONES)));
	return { retired, kept };
}

/**
 * Pure plan: disable retired clones (restoring their source in place), then
 * position/background, `put` for unsatisfied widgets (never `move`) and `set`
 * for differing managed settings. Undeclared widgets and keys are untouched.
 * Settings on plain-string entries cannot be set and come back as blocked.
 */
export function planBar(manifest, liveBar, activeClones = new Map()) {
	const { retired, kept } = partitionClones(activeClones, liveBar);
	const restore = (entry) => {
		const id = entryIdOf(entry);
		if (!retired.includes(id)) return entry;
		return typeof entry === "string"
			? RETIRED_CLONES[id]
			: { ...entry, id: RETIRED_CLONES[id] };
	};
	const layout = Object.fromEntries(
		Object.entries(isObject(liveBar?.layout) ? liveBar.layout : {}).map(
			([section, entries]) => [
				section,
				Array.isArray(entries) ? entries.map(restore) : entries,
			],
		),
	);
	const restored = { ...liveBar, layout };
	const drift = barDrift(manifest, restored, kept);
	return {
		commands: [
			...retired.map((id) => ["omarchy", "plugin", "disable", id]),
			...drift.map(commandFor).filter(Boolean),
		],
		blocked: drift.filter(({ kind }) => kind === "blocked-setting"),
	};
}

export function planBarCommands(manifest, liveBar, activeClones = new Map()) {
	return planBar(manifest, liveBar, activeClones).commands;
}

/**
 * Declared widgets with no installed plugin and no placed enabled clone. A
 * stale entry for an uninstalled plugin does not count as available.
 */
function unavailableWidgets(manifest, liveBar, snapshot, clones) {
	const present = new Set(layoutEntries(liveBar).map(({ id }) => id));
	return Object.values(manifest.widgets)
		.flat()
		.filter(
			(id) =>
				!snapshot.ids.has(id) &&
				![...clones].some(
					([clone, source]) => source === id && present.has(clone),
				),
		);
}

export function readLiveBar(fsImpl, liveShellPath) {
	if (!fsImpl.existsSync(liveShellPath)) return { ok: true, bar: {} };
	try {
		const shell = JSON.parse(fsImpl.readFileSync(liveShellPath, "utf8"));
		if (!isObject(shell)) return { ok: false, reason: "not a JSON object" };
		if (shell.version !== undefined && shell.version !== 1) {
			return { ok: false, reason: `unsupported version ${shell.version}` };
		}
		return { ok: true, shell, bar: isObject(shell.bar) ? shell.bar : {} };
	} catch (error) {
		return { ok: false, reason: error?.message ?? String(error) };
	}
}

/** The manifest minus settings Omarchy cannot apply to plain-string entries. */
function withoutSettings(manifest, blocked) {
	if (blocked.length === 0) return manifest;
	const settings = {};
	for (const [id, values] of Object.entries(manifest.settings)) {
		settings[id] = Object.fromEntries(
			Object.entries(values).filter(
				([key]) =>
					!blocked.some((item) => item.source === id && item.key === key),
			),
		);
	}
	return { ...manifest, settings };
}

/** The manifest minus widgets (and their settings) that cannot be placed. */
function withoutWidgets(manifest, ids) {
	if (ids.length === 0) return manifest;
	return {
		...manifest,
		widgets: Object.fromEntries(
			Object.entries(manifest.widgets).map(([section, widgets]) => [
				section,
				widgets.filter((id) => !ids.includes(id)),
			]),
		),
		settings: Object.fromEntries(
			Object.entries(manifest.settings).filter(([id]) => !ids.includes(id)),
		),
	};
}

const refused = (logImpl, message, extra = {}) => {
	logImpl.warning(message);
	return { status: "refused", changed: false, message, ...extra };
};

/** Poll read-only shell.json until every declared target converges or time runs out. */
async function awaitConvergence({
	manifest,
	clones,
	fsImpl,
	liveShellPath,
	sleepImpl,
	readbackTimeoutMs,
	readbackIntervalMs,
}) {
	const attempts = Math.max(
		1,
		Math.ceil(readbackTimeoutMs / readbackIntervalMs),
	);
	let drift = [];
	for (let attempt = 0; attempt <= attempts; attempt += 1) {
		const live = readLiveBar(fsImpl, liveShellPath);
		drift = live.ok
			? barDrift(manifest, live.bar, clones)
			: [{ kind: "shell.json" }];
		if (drift.length === 0 || attempt === attempts) break;
		await sleepImpl(readbackIntervalMs);
	}
	return drift.map(describeDrift);
}

/**
 * Converge the live bar on configs/omarchy/bar.json through the Omarchy 4.6
 * `omarchy bar` / `omarchy plugin disable` CLIs only. shell.json is read, never
 * written; success requires a bounded readback that every target landed.
 */
export async function configureOmarchyBar({
	fsImpl = fs,
	logImpl = log,
	captureCommandImpl,
	runOmarchyImpl = runOmarchy,
	whichImpl = Bun.which,
	sleepImpl = Bun.sleep,
	env = process.env,
	versionResult,
	readbackTimeoutMs = 5000,
	readbackIntervalMs = 250,
	...pathOptions
} = {}) {
	const gate = await checkOmarchyAtLeast({
		major: 4,
		minor: 6,
		captureCommandImpl,
		env,
		logImpl,
		versionResult,
	});
	if (!gate.ok)
		return { status: "refused", message: gate.message, changed: false };

	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	if (!capabilities.bar) {
		return refused(
			logImpl,
			`Refusing Omarchy bar deployment: missing ${capabilities.missing.bar.join(", ")}.`,
		);
	}

	const { repoBarPath, manifestPath, liveShellPath } =
		resolvePaths(pathOptions);
	let manifest;
	let catalogIds;
	try {
		manifest = parseBarManifest(fsImpl.readFileSync(repoBarPath, "utf8"));
		catalogIds = readCatalogIds(fsImpl, manifestPath);
	} catch (error) {
		return refused(
			logImpl,
			`Refusing Omarchy bar deployment: invalid bar or plugin manifest (${error?.message ?? error}).`,
		);
	}
	const unknownIds = Object.values(manifest.widgets)
		.flat()
		.filter((id) => !id.startsWith("omarchy.") && !catalogIds.has(id));
	if (unknownIds.length > 0) {
		return refused(
			logImpl,
			`Refusing Omarchy bar deployment: widget ids missing from common/omarchy-plugins.json: ${unknownIds.join(", ")}.`,
			{ unknownIds },
		);
	}

	const snapshot = await readPluginSnapshot(runOmarchyImpl, env);
	if (!snapshot.ok) {
		return refused(
			logImpl,
			`Refusing Omarchy bar deployment: ${snapshot.reason}. No bar commands were run.`,
		);
	}
	const live = readLiveBar(fsImpl, liveShellPath);
	if (!live.ok) {
		return refused(
			logImpl,
			`Refusing Omarchy bar deployment: ${liveShellPath} is unusable (${live.reason}); left untouched.`,
		);
	}

	const { kept } = partitionClones(snapshot.clones, live.bar);
	const missingPlugins = unavailableWidgets(manifest, live.bar, snapshot, kept);
	const available = withoutWidgets(manifest, missingPlugins);
	const { commands, blocked } = planBar(available, live.bar, snapshot.clones);
	const blockedSettings = blocked.map(({ source, key }) => `${source}.${key}`);
	const notes = [
		missingPlugins.length > 0
			? `Omarchy bar widget(s) not installed: ${missingPlugins.join(", ")}; run haoshoku --omarchy-plugins first, then re-run haoshoku --omarchy-bar.`
			: null,
		blockedSettings.length > 0
			? `Omarchy bar setting(s) not applied: ${blockedSettings.join(", ")}. The live bar stores ${[...new Set(blocked.map(({ id }) => id))].join(", ")} as a plain id, and Omarchy 4.6 \`omarchy bar set\` only edits object entries; change it to { "id": ... } in shell.json, then re-run haoshoku --omarchy-bar.`
			: null,
	].filter(Boolean);
	const outcome = (changed, failed, unconverged) => {
		const message = [
			unconverged.length > 0
				? `Omarchy bar did not converge after ${commands.length} command(s): ${unconverged.join(", ")}. Is omarchy-shell running? Re-run haoshoku --omarchy-bar in a graphical session.`
				: null,
			...notes,
		]
			.join(" ")
			.trim();
		logImpl.warning(message);
		return {
			status: "refused",
			changed,
			partial: true,
			message,
			commands,
			failed,
			unconverged,
			missingPlugins,
			blockedSettings,
		};
	};
	if (commands.length === 0) {
		if (notes.length === 0)
			return { status: "configured", changed: false, commands };
		return outcome(false, [], []);
	}

	const failed = [];
	for (const argv of commands) {
		const result = await runOmarchyImpl(argv, { env: omarchyEnv(env) });
		if (result?.exitCode !== 0) failed.push(argv.join(" "));
	}
	const unconverged = await awaitConvergence({
		manifest: withoutSettings(available, blocked),
		clones: kept,
		fsImpl,
		liveShellPath,
		sleepImpl,
		readbackTimeoutMs,
		readbackIntervalMs,
	});
	if (unconverged.length > 0 || notes.length > 0) {
		return outcome(true, failed, unconverged);
	}
	logImpl.success("Omarchy bar converged via the omarchy bar CLI.");
	return { status: "configured", changed: true, commands, failed };
}

/**
 * Capture the live bar into schema-v2 bar.json. Undeclared clones map back to
 * their portable source; declared widgets and settings keys stay the managed
 * set, so live-only widgets are reported, never promoted.
 */
export async function backupOmarchyBar({
	fsImpl = fs,
	logImpl = log,
	runOmarchyImpl = runOmarchy,
	env = process.env,
	...pathOptions
} = {}) {
	const { repoBarPath, manifestPath, liveShellPath } =
		resolvePaths(pathOptions);
	const skip = (message) => {
		logImpl.warning(message);
		return { status: "skipped" };
	};
	if (!fsImpl.existsSync(liveShellPath)) {
		return skip(
			`No live Omarchy shell.json found at ${liveShellPath} — skipping`,
		);
	}
	const live = readLiveBar(fsImpl, liveShellPath);
	if (!live.ok || !isObject(live.shell?.bar)) {
		return skip(`No usable bar object found in ${liveShellPath} — skipping`);
	}
	let declared;
	let catalogIds;
	try {
		declared = parseBarManifest(fsImpl.readFileSync(repoBarPath, "utf8"));
		catalogIds = readCatalogIds(fsImpl, manifestPath);
	} catch (error) {
		return skip(
			`Could not read the declared bar or plugin catalog (${error?.message ?? error}) — skipping`,
		);
	}
	const snapshot = await readPluginSnapshot(runOmarchyImpl, env);
	if (!snapshot.ok)
		return skip(`Skipping Omarchy bar backup: ${snapshot.reason}.`);

	const portable = (id) =>
		snapshot.clones.has(id) && !catalogIds.has(id)
			? snapshot.clones.get(id)
			: id;
	const declaredIds = new Set(Object.values(declared.widgets).flat());
	const layout = isObject(live.bar.layout) ? live.bar.layout : {};
	const seen = new Set();
	const liveOnly = [];
	const widgets = {};
	for (const section of BAR_SECTIONS) {
		widgets[section] = [];
		for (const entry of Array.isArray(layout[section]) ? layout[section] : []) {
			const id = portable(entryIdOf(entry));
			if (!declaredIds.has(id)) liveOnly.push(entryIdOf(entry));
			else if (!seen.has(id)) {
				seen.add(id);
				widgets[section].push(id);
			}
		}
	}
	const entries = layoutEntries(live.bar);
	const settings = {};
	for (const [id, values] of Object.entries(declared.settings)) {
		if (!seen.has(id)) continue;
		const entry = entries.find((candidate) => portable(candidate.id) === id);
		settings[id] = Object.fromEntries(
			Object.entries(values).map(([key, value]) => [
				key,
				entry?.[key] ?? value,
			]),
		);
	}
	if (liveOnly.length > 0) {
		logImpl.warning(
			`Live-only Omarchy bar widgets not captured: ${[...new Set(liveOnly)].join(", ")}. Declare them in configs/omarchy/bar.json to manage them.`,
		);
	}

	const captured = {
		schemaVersion: 2,
		position: positionOf(live.bar),
		background: backgroundOf(live.bar),
		widgets,
		settings,
	};
	fsImpl.mkdirSync(path.dirname(repoBarPath), { recursive: true });
	fsImpl.writeFileSync(
		repoBarPath,
		`${JSON.stringify(captured, null, "\t")}\n`,
	);
	logImpl.success("Omarchy bar backed up to configs/omarchy/bar.json.");
	return { status: "backed-up", liveOnly };
}

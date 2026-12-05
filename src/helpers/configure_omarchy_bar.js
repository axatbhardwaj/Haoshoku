import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { runOmarchy } from "../common/omarchy_command.js";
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
async function readPluginSnapshot(runOmarchyImpl, env) {
	let listed;
	try {
		listed = await runOmarchyImpl(["omarchy", "plugin", "list", "--json"], {
			env,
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
	if (
		!Array.isArray(plugins) ||
		!plugins.some(({ id } = {}) => String(id).startsWith("omarchy."))
	) {
		return { ok: false, reason: "plugin list has no first-party plugin ids" };
	}
	const clones = new Map(
		plugins
			.filter(({ enabled, clonedFrom }) => enabled && clonedFrom)
			.map(({ id, clonedFrom }) => [id, clonedFrom]),
	);
	return { ok: true, ids: new Set(plugins.map(({ id }) => id)), clones };
}

function layoutEntries(bar) {
	const layout = isObject(bar?.layout) ? bar.layout : {};
	return Object.values(layout)
		.filter(Array.isArray)
		.flat()
		.filter((entry) => typeof entry?.id === "string");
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
				drift.push({ kind: "setting", id: target, source: id, key, value });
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
	if (item.kind === "setting") return `setting ${item.source}.${item.key}`;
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
 */
export function planBarCommands(manifest, liveBar, activeClones = new Map()) {
	const { retired, kept } = partitionClones(activeClones, liveBar);
	const restore = (entry) =>
		retired.includes(entry?.id)
			? { ...entry, id: RETIRED_CLONES[entry.id] }
			: entry;
	const layout = Object.fromEntries(
		Object.entries(isObject(liveBar?.layout) ? liveBar.layout : {}).map(
			([section, entries]) => [
				section,
				Array.isArray(entries) ? entries.map(restore) : entries,
			],
		),
	);
	const restored = { ...liveBar, layout };
	return [
		...retired.map((id) => ["omarchy", "plugin", "disable", id]),
		...barDrift(manifest, restored, kept).map(commandFor).filter(Boolean),
	];
}

function readLiveBar(fsImpl, liveShellPath) {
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

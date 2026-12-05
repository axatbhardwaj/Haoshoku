import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	backupOmarchyBar,
	configureOmarchyBar,
} from "../src/helpers/configure_omarchy_bar.js";

const PROJECT_ROOT = path.resolve(import.meta.dir, "..");
const SHIPPED_BAR = path.join(PROJECT_ROOT, "configs", "omarchy", "bar.json");
const SHIPPED_MANIFEST = path.join(
	PROJECT_ROOT,
	"common",
	"omarchy-plugins.json",
);
const SECTIONS = ["left", "centerBegin", "center", "centerEnd", "right", "tray"];
const CLOCK_FORMAT = "ddd d MMM HH:mm";
const tempRoots = [];

function shippedBar() {
	return JSON.parse(fs.readFileSync(SHIPPED_BAR, "utf8"));
}

function declaredIds(bar) {
	return SECTIONS.flatMap((section) => bar.widgets?.[section] ?? []);
}

/** Every plugin the shipped bar and catalog name, enabled and clone-free. */
function stockPlugins(extra = []) {
	const ids = new Set([
		...declaredIds(shippedBar()),
		...JSON.parse(fs.readFileSync(SHIPPED_MANIFEST, "utf8")).map(({ id }) => id),
		"omarchy.mv7plus",
		"superwhisper.panel",
	]);
	const plugins = [...ids].map((id) => ({ id, enabled: true, clonedFrom: "" }));
	for (const plugin of extra) {
		const index = plugins.findIndex(({ id }) => id === plugin.id);
		if (index === -1) plugins.push(plugin);
		else plugins[index] = plugin;
	}
	return plugins;
}

function readFlags(args) {
	const flags = {};
	for (let index = 0; index < args.length; index += 2) {
		flags[args[index].replace(/^--/, "")] = args[index + 1];
	}
	return flags;
}

/**
 * Simulates the Omarchy 4.6 CLI against shell.json with raw `fs`, so a spy on
 * the helper's own `fsImpl` sees only Haoshoku's reads.
 */
function fakeOmarchy({
	liveShellPath,
	plugins = stockPlugins(),
	list,
	dropPuts = false,
	dropSets = false,
}) {
	const calls = [];
	const state = plugins.map((plugin) => ({ ...plugin }));
	const ok = { exitCode: 0, stdout: "", stderr: "" };
	const read = () =>
		fs.existsSync(liveShellPath)
			? JSON.parse(fs.readFileSync(liveShellPath, "utf8"))
			: { version: 1 };
	const findEntry = (layout, id) =>
		Object.values(layout)
			.flat()
			.find((entry) => entry.id === id);

	async function run(argv) {
		calls.push(argv.join(" "));
		const [, group, verb, ...args] = argv;
		if (group === "plugin" && verb === "list") {
			return list ?? { ...ok, stdout: JSON.stringify(state) };
		}
		const shell = read();
		shell.bar ??= {};
		shell.bar.layout ??= {};
		const layout = shell.bar.layout;
		if (group === "plugin" && verb === "disable") {
			const plugin = state.find(({ id }) => id === args[0]);
			plugin.enabled = false;
			for (const section of Object.keys(layout)) {
				layout[section] = layout[section].flatMap((entry) => {
					if (entry.id !== args[0]) return [entry];
					return plugin.clonedFrom ? [{ ...entry, id: plugin.clonedFrom }] : [];
				});
			}
		} else if (verb === "position") {
			shell.bar.position = args[0];
		} else if (verb === "background") {
			shell.bar.background = args[0];
			delete shell.bar.transparent;
		} else if (verb === "put") {
			if (dropPuts) return ok;
			const flags = readFlags(args.slice(1));
			if (!findEntry(layout, args[0])) {
				layout[flags.section] ??= [];
				const entries = layout[flags.section];
				const after = entries.findIndex(({ id }) => id === flags.after);
				entries.splice(
					after === -1 ? entries.length : after + 1,
					0,
					{ id: args[0] },
				);
			}
		} else if (verb === "set") {
			if (dropSets) return ok;
			const [id, key, value, ...rest] = args;
			const entry = findEntry(layout, id);
			if (!entry) return { exitCode: 1, stdout: "", stderr: "not on bar" };
			entry[key] = rest.includes("--json") ? JSON.parse(value) : value;
		} else {
			return { exitCode: 2, stdout: "", stderr: `unexpected ${argv}` };
		}
		fs.mkdirSync(path.dirname(liveShellPath), { recursive: true });
		fs.writeFileSync(liveShellPath, `${JSON.stringify(shell, null, "\t")}\n`);
		return ok;
	}

	return {
		run,
		calls,
		mutations: () => calls.filter((call) => call !== "omarchy plugin list --json"),
	};
}

function makeFixture({ bar, manifest, shell, omarchy = {} } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-omarchy-bar-"));
	tempRoots.push(root);
	const repoBarPath = path.join(root, "repo", "configs", "omarchy", "bar.json");
	const manifestPath = path.join(root, "repo", "common", "omarchy-plugins.json");
	const liveShellPath = path.join(root, "home", ".config", "omarchy", "shell.json");
	fs.mkdirSync(path.dirname(repoBarPath), { recursive: true });
	fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
	fs.writeFileSync(
		repoBarPath,
		bar === undefined
			? fs.readFileSync(SHIPPED_BAR)
			: typeof bar === "string"
				? bar
				: `${JSON.stringify(bar, null, "\t")}\n`,
	);
	fs.writeFileSync(manifestPath, manifest ?? fs.readFileSync(SHIPPED_MANIFEST));
	if (shell !== undefined) {
		fs.mkdirSync(path.dirname(liveShellPath), { recursive: true });
		fs.writeFileSync(
			liveShellPath,
			typeof shell === "string" ? shell : `${JSON.stringify(shell, null, "\t")}\n`,
		);
	}
	const cli = fakeOmarchy({ liveShellPath, ...omarchy });
	const warnings = [];
	return {
		repoBarPath,
		manifestPath,
		liveShellPath,
		cli,
		warnings,
		live: () => JSON.parse(fs.readFileSync(liveShellPath, "utf8")),
		opts: {
			repoBarPath,
			manifestPath,
			liveShellPath,
			runOmarchyImpl: cli.run,
			whichImpl: () => "/usr/bin/omarchy-stub",
			sleepImpl: async () => {},
			versionResult: { exitCode: 0, stdout: "4.6.0-1" },
			logImpl: {
				dim() {},
				info() {},
				success() {},
				warning(message) {
					warnings.push(message);
				},
			},
		},
	};
}

/** The live `io` bar shape on Omarchy 4.6.0-1, with clone-only clock and agents. */
function ioShell() {
	return {
		version: 1,
		plugins: [{ id: "keep.me", enabled: true }],
		idle: { screensaver: 150, lock: 300 },
		bar: {
			position: "top",
			transparent: false,
			centerAnchor: "omarchy.clock",
			layout: {
				left: [
					{ id: "omarchy.menu" },
					{ id: "omarchy.workspaces" },
					{ id: "omarchy.media" },
					{ id: "io.github.nag3sy.feishin" },
				],
				centerBegin: [],
				center: [
					{ id: "omarchy.indicators" },
					{ id: "omarchy.keyboard-layout" },
					{ id: "omarchy.weather" },
					{ id: "xzat.clock", format: "HH:mm" },
					{ id: "omarchy.elsewhen", cities: [{ name: "London", zone: "Europe/London" }] },
					{ id: "io.github.woogy7.vitals" },
					{ id: "omarchy.system-update" },
				],
				centerEnd: [],
				right: [
					{ id: "xzat.tray" },
					{ id: "omaconnect" },
					{ id: "xzat.agents" },
					{ id: "omarchy.bluetooth" },
					{ id: "omarchy.network" },
					{ id: "omarchy.mv7plus" },
					{ id: "ssupt.audio-control" },
					{ id: "omarchy.power" },
				],
				tray: [
					{ id: "aislandener.galaxy-buds" },
					{ id: "crmne.hyprmoncfg" },
					{ id: "omarchy.monitor" },
					{ id: "white.nights" },
					{ id: "superwhisper.panel" },
				],
			},
		},
	};
}

const IO_CLONES = [
	{ id: "xzat.tray", enabled: true, clonedFrom: "omarchy.tray" },
	{ id: "xzat.agents", enabled: true, clonedFrom: "omarchy.agents" },
	{ id: "xzat.clock", enabled: true, clonedFrom: "omarchy.clock" },
	{ id: "ssupt.audio-control", enabled: true, clonedFrom: "omarchy.audio" },
];

afterEach(() => {
	for (const root of tempRoots.splice(0)) {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

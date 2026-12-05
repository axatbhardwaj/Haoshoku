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

describe("configureOmarchyBar", () => {
	it("applies the shipped bar to a fresh home with exact put/set argv and no move", async () => {
		const fixture = makeFixture();

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "configured", changed: true }),
		);
		expect(fixture.cli.calls).toEqual([
			"omarchy plugin list --json",
			"omarchy bar background glassy",
			"omarchy bar put omarchy.menu --section left",
			"omarchy bar put omarchy.workspaces --section left --after omarchy.menu",
			"omarchy bar put omarchy.media --section left --after omarchy.workspaces",
			"omarchy bar put io.github.nag3sy.feishin --section left --after omarchy.media",
			"omarchy bar put omarchy.indicators --section center",
			"omarchy bar put omarchy.keyboard-layout --section center --after omarchy.indicators",
			"omarchy bar put omarchy.weather --section center --after omarchy.keyboard-layout",
			"omarchy bar put omarchy.clock --section center --after omarchy.weather",
			"omarchy bar put omarchy.elsewhen --section center --after omarchy.clock",
			"omarchy bar put io.github.woogy7.vitals --section center --after omarchy.elsewhen",
			"omarchy bar put omarchy.system-update --section center --after io.github.woogy7.vitals",
			"omarchy bar put omarchy.tray --section right",
			"omarchy bar put omaconnect --section right --after omarchy.tray",
			"omarchy bar put omarchy.agents --section right --after omaconnect",
			"omarchy bar put omarchy.bluetooth --section right --after omarchy.agents",
			"omarchy bar put omarchy.network --section right --after omarchy.bluetooth",
			"omarchy bar put ssupt.audio-control --section right --after omarchy.network",
			"omarchy bar put omarchy.power --section right --after ssupt.audio-control",
			"omarchy bar put aislandener.galaxy-buds --section tray",
			"omarchy bar put omarchy.monitor --section tray --after aislandener.galaxy-buds",
			"omarchy bar put white.nights --section tray --after omarchy.monitor",
			`omarchy bar set omarchy.clock format ${CLOCK_FORMAT}`,
		]);
		expect(fixture.cli.calls.some((call) => call.includes(" move "))).toBe(false);
		expect(fixture.live().bar.background).toBe("glassy");
	});

	it("is unchanged on a second run", async () => {
		const fixture = makeFixture();
		await configureOmarchyBar(fixture.opts);
		const before = fs.readFileSync(fixture.liveShellPath);
		fixture.cli.calls.length = 0;

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "configured", changed: false }),
		);
		expect(fixture.cli.calls).toEqual(["omarchy plugin list --json"]);
		expect(fs.readFileSync(fixture.liveShellPath)).toEqual(before);
	});

	it("disables an active xzat.tray clone while preserving clones, personal widgets and settings", async () => {
		const fixture = makeFixture({
			shell: ioShell(),
			omarchy: { plugins: stockPlugins(IO_CLONES) },
		});

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "configured", changed: true }),
		);
		expect(fixture.cli.mutations()).toEqual([
			"omarchy plugin disable xzat.tray",
			"omarchy bar background glassy",
			`omarchy bar set xzat.clock format ${CLOCK_FORMAT}`,
		]);
		const { bar, plugins, idle } = fixture.live();
		const ids = Object.values(bar.layout).flat().map(({ id }) => id);
		expect(bar.layout.right[0]).toEqual({ id: "omarchy.tray" });
		expect(ids).not.toContain("xzat.tray");
		expect(ids).not.toContain("omarchy.agents");
		expect(ids.filter((id) => id === "xzat.agents")).toHaveLength(1);
		expect(ids).toContain("omarchy.mv7plus");
		expect(ids).not.toContain("omarchy.clock");
		expect(bar.layout.center.find(({ id }) => id === "xzat.clock").format).toBe(
			CLOCK_FORMAT,
		);
		expect(bar.layout.center.find(({ id }) => id === "omarchy.elsewhen").cities).toEqual(
			[{ name: "London", zone: "Europe/London" }],
		);
		expect(plugins).toEqual([{ id: "keep.me", enabled: true }]);
		expect(idle).toEqual({ screensaver: 150, lock: 300 });

		fixture.cli.calls.length = 0;
		const second = await configureOmarchyBar(fixture.opts);
		expect(second).toEqual(
			expect.objectContaining({ status: "configured", changed: false }),
		);
		expect(fixture.cli.mutations()).toEqual([]);
	});

	it("never writes shell.json or anything under the home directly", async () => {
		const fixture = makeFixture({
			shell: ioShell(),
			omarchy: { plugins: stockPlugins(IO_CLONES) },
		});
		const writes = [];
		const spy = (name) =>
			function (...args) {
				writes.push(`${name} ${args[0]}`);
				return fs[name](...args);
			};
		const fsImpl = { ...fs };
		for (const name of [
			"writeFileSync",
			"renameSync",
			"copyFileSync",
			"rmSync",
			"unlinkSync",
			"mkdirSync",
			"appendFileSync",
			"openSync",
		]) {
			fsImpl[name] = spy(name);
		}

		const result = await configureOmarchyBar({ ...fixture.opts, fsImpl });

		expect(result.status).toBe("configured");
		expect(writes).toEqual([]);
	});

	it("refuses with partial status when a headless put exits 0 without landing", async () => {
		const fixture = makeFixture({ omarchy: { dropPuts: true } });

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "refused", changed: true, partial: true }),
		);
		expect(result.unconverged).toContain("widget omarchy.tray");
		expect(fixture.warnings.join("\n")).toContain("did not converge");
	});

	it("refuses with partial status when the clock format update never flushes", async () => {
		const fixture = makeFixture({ omarchy: { dropSets: true } });

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "refused", changed: true, partial: true }),
		);
		expect(result.unconverged).toEqual(["setting omarchy.clock.format"]);
	});

	it("refuses below Omarchy 4.6 without running any Omarchy command", async () => {
		const fixture = makeFixture();

		const result = await configureOmarchyBar({
			...fixture.opts,
			versionResult: { exitCode: 0, stdout: "4.5.2-1" },
		});

		expect(result.status).toBe("refused");
		expect(fixture.cli.calls).toEqual([]);
	});

	it("refuses when a bar capability binary is missing", async () => {
		const fixture = makeFixture();

		const result = await configureOmarchyBar({
			...fixture.opts,
			whichImpl: (binary) =>
				binary === "omarchy-plugin-disable" ? null : "/usr/bin/omarchy-stub",
		});

		expect(result.status).toBe("refused");
		expect(result.message).toContain("omarchy-plugin-disable");
		expect(fixture.cli.calls).toEqual([]);
	});

	it("fails closed before any mutation when the plugin snapshot is untrustworthy", async () => {
		for (const list of [
			{ exitCode: 1, stdout: "", stderr: "boom" },
			{ exitCode: 0, stdout: "{ not json", stderr: "" },
			{ exitCode: 0, stdout: "{}", stderr: "" },
			{
				exitCode: 0,
				stdout: JSON.stringify([{ id: "white.nights", enabled: true }]),
				stderr: "",
			},
		]) {
			const fixture = makeFixture({ omarchy: { list } });

			const result = await configureOmarchyBar(fixture.opts);

			expect(result).toEqual(
				expect.objectContaining({ status: "refused", changed: false }),
			);
			expect(fixture.cli.mutations()).toEqual([]);
		}
	});

	it("refuses unknown third-party ids and invalid bar manifests before any command", async () => {
		const valid = shippedBar();
		for (const bar of [
			"{ not json\n",
			{ ...valid, schemaVersion: 1 },
			{ ...valid, background: "transparent" },
			{ ...valid, widgets: { ...valid.widgets, left: "omarchy.menu" } },
			{ ...valid, widgets: { ...valid.widgets, bogus: [] } },
			{ ...valid, widgets: { ...valid.widgets, tray: ["unknown.plugin"] } },
			{ ...valid, settings: { "omarchy.not-declared": { format: "x" } } },
		]) {
			const fixture = makeFixture({ bar });

			const result = await configureOmarchyBar(fixture.opts);

			expect(result.status).toBe("refused");
			expect(fixture.cli.calls).toEqual([]);
		}
	});

	it("refuses a malformed live shell.json without touching it", async () => {
		const fixture = makeFixture({ shell: "{ broken\n" });

		const result = await configureOmarchyBar(fixture.opts);

		expect(result.status).toBe("refused");
		expect(fixture.cli.mutations()).toEqual([]);
		expect(fs.readFileSync(fixture.liveShellPath, "utf8")).toBe("{ broken\n");
	});
});

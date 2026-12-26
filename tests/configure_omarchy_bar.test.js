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
const SECTIONS = [
	"left",
	"centerBegin",
	"center",
	"centerEnd",
	"right",
	"tray",
];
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
		...JSON.parse(fs.readFileSync(SHIPPED_MANIFEST, "utf8")).map(
			({ id }) => id,
		),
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
	const idOf = (entry) => (typeof entry === "string" ? entry : entry?.id);
	const findEntry = (layout, id) =>
		Object.values(layout)
			.flat()
			.find((entry) => idOf(entry) === id);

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
					if (idOf(entry) !== args[0]) return [entry];
					if (!plugin.clonedFrom) return [];
					return [
						typeof entry === "string"
							? plugin.clonedFrom
							: { ...entry, id: plugin.clonedFrom },
					];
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
				const after = entries.findIndex((entry) => idOf(entry) === flags.after);
				entries.splice(after === -1 ? entries.length : after + 1, 0, {
					id: args[0],
				});
			}
		} else if (verb === "set") {
			if (dropSets) return ok;
			const [id, key, value, ...rest] = args;
			const entry = findEntry(layout, id);
			if (!entry) return { exitCode: 1, stdout: "", stderr: "not on bar" };
			// Omarchy 4.6's registry edits object entries only (PluginRegistry.qml:397).
			if (typeof entry === "string") {
				return {
					exitCode: 1,
					stdout: "",
					stderr: "omarchy-bar: widget entry must be an object",
				};
			}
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
		mutations: () =>
			calls.filter((call) => call !== "omarchy plugin list --json"),
	};
}

function makeFixture({ bar, manifest, shell, omarchy = {} } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-omarchy-bar-"));
	tempRoots.push(root);
	const repoBarPath = path.join(root, "repo", "configs", "omarchy", "bar.json");
	const manifestPath = path.join(
		root,
		"repo",
		"common",
		"omarchy-plugins.json",
	);
	const liveShellPath = path.join(
		root,
		"home",
		".config",
		"omarchy",
		"shell.json",
	);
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
			typeof shell === "string"
				? shell
				: `${JSON.stringify(shell, null, "\t")}\n`,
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
					{
						id: "omarchy.elsewhen",
						cities: [{ name: "London", zone: "Europe/London" }],
					},
					{ id: "io.github.woogy7.vitals" },
					{ id: "omarchy.system-update" },
				],
				centerEnd: [],
				right: [
					{ id: "xzat.tray" },
					{ id: "omaconnect" },
					{ id: "xzat.agents" },
					{ id: "jankeesvw.meeting-recorder" },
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
			"omarchy bar put jankeesvw.meeting-recorder --section right --after omarchy.agents",
			"omarchy bar put omarchy.bluetooth --section right --after jankeesvw.meeting-recorder",
			"omarchy bar put omarchy.network --section right --after omarchy.bluetooth",
			"omarchy bar put ssupt.audio-control --section right --after omarchy.network",
			"omarchy bar put omarchy.power --section right --after ssupt.audio-control",
			"omarchy bar put aislandener.galaxy-buds --section tray",
			"omarchy bar put omarchy.monitor --section tray --after aislandener.galaxy-buds",
			"omarchy bar put white.nights --section tray --after omarchy.monitor",
			`omarchy bar set omarchy.clock format ${CLOCK_FORMAT}`,
		]);
		expect(fixture.cli.calls.some((call) => call.includes(" move "))).toBe(
			false,
		);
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
		const ids = Object.values(bar.layout)
			.flat()
			.map(({ id }) => id);
		expect(bar.layout.right[0]).toEqual({ id: "omarchy.tray" });
		expect(ids).not.toContain("xzat.tray");
		expect(ids).not.toContain("omarchy.agents");
		expect(ids.filter((id) => id === "xzat.agents")).toHaveLength(1);
		expect(ids).toContain("omarchy.mv7plus");
		expect(ids).not.toContain("omarchy.clock");
		expect(bar.layout.center.find(({ id }) => id === "xzat.clock").format).toBe(
			CLOCK_FORMAT,
		);
		expect(
			bar.layout.center.find(({ id }) => id === "omarchy.elsewhen").cities,
		).toEqual([{ name: "London", zone: "Europe/London" }]);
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
		const spy =
			(name) =>
			(...args) => {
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
			expect.objectContaining({
				status: "refused",
				changed: true,
				partial: true,
			}),
		);
		expect(result.unconverged).toContain("widget omarchy.tray");
		expect(fixture.warnings.join("\n")).toContain("did not converge");
	});

	it("refuses with partial status when the clock format update never flushes", async () => {
		const fixture = makeFixture({ omarchy: { dropSets: true } });

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: true,
				partial: true,
			}),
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
			{ exitCode: 0, stdout: "[null]", stderr: "" },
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

describe("backupOmarchyBar", () => {
	it("maps undeclared clones and legacy transparent, keeps declared clones, and never promotes live-only widgets", async () => {
		const fixture = makeFixture({
			shell: ioShell(),
			omarchy: { plugins: stockPlugins(IO_CLONES) },
		});

		const result = await backupOmarchyBar(fixture.opts);

		expect(result.status).toBe("backed-up");
		const captured = JSON.parse(fs.readFileSync(fixture.repoBarPath, "utf8"));
		expect(captured.schemaVersion).toBe(2);
		expect(captured.position).toBe("top");
		expect(captured.background).toBe("opaque");
		expect(captured.widgets.right).toEqual([
			"omarchy.tray",
			"omaconnect",
			"omarchy.agents",
			"jankeesvw.meeting-recorder",
			"omarchy.bluetooth",
			"omarchy.network",
			"ssupt.audio-control",
			"omarchy.power",
		]);
		expect(captured.widgets.tray).toEqual([
			"aislandener.galaxy-buds",
			"omarchy.monitor",
			"white.nights",
		]);
		expect(captured.widgets.center).toContain("omarchy.clock");
		expect(captured.settings).toEqual({ "omarchy.clock": { format: "HH:mm" } });
		const warnings = fixture.warnings.join("\n");
		expect(warnings).toContain("omarchy.mv7plus");
		expect(warnings).toContain("superwhisper.panel");
		expect(JSON.stringify(captured)).not.toContain("cities");
		expect(fixture.cli.mutations()).toEqual([]);
	});

	it("skips without touching the repo bar when the plugin snapshot fails", async () => {
		const fixture = makeFixture({
			shell: ioShell(),
			omarchy: { list: { exitCode: 1, stdout: "", stderr: "" } },
		});
		const before = fs.readFileSync(fixture.repoBarPath);

		const result = await backupOmarchyBar(fixture.opts);

		expect(result.status).toBe("skipped");
		expect(fs.readFileSync(fixture.repoBarPath)).toEqual(before);
	});

	it("skips when the live shell file is missing, unparseable or has no bar", async () => {
		for (const shell of [
			undefined,
			"{ broken\n",
			{ version: 1 },
			{ version: 1, bar: [] },
		]) {
			const fixture = makeFixture({ shell });
			const before = fs.readFileSync(fixture.repoBarPath);

			const result = await backupOmarchyBar(fixture.opts);

			expect(result.status).toBe("skipped");
			expect(fs.readFileSync(fixture.repoBarPath)).toEqual(before);
		}
	});

	it("round-trips the shipped bar through deploy and backup on a clean second home", async () => {
		const fixture = makeFixture();
		await configureOmarchyBar(fixture.opts);

		await backupOmarchyBar(fixture.opts);

		expect(fs.readFileSync(fixture.repoBarPath)).toEqual(
			fs.readFileSync(SHIPPED_BAR),
		);
	});
});

describe("shipped Omarchy bar", () => {
	it("declares the schema-v2 4.6 bar with native tray and clock format", () => {
		const bar = shippedBar();

		expect(bar.schemaVersion).toBe(2);
		expect(bar.position).toBe("top");
		expect(bar.background).toBe("glassy");
		expect(Object.keys(bar.widgets)).toEqual(SECTIONS);
		expect(bar.widgets.right[0]).toBe("omarchy.tray");
		expect(bar.widgets.tray).toEqual([
			"aislandener.galaxy-buds",
			"omarchy.monitor",
			"white.nights",
		]);
		expect(declaredIds(bar)).not.toContain("crmne.hyprmoncfg");
		expect(declaredIds(bar)).not.toContain("xzat.tray");
		expect(bar.settings).toEqual({ "omarchy.clock": { format: CLOCK_FORMAT } });
	});

	it("keeps every shipped third-party widget installable from the plugin catalog", () => {
		const catalog = new Set(
			JSON.parse(fs.readFileSync(SHIPPED_MANIFEST, "utf8")).map(({ id }) => id),
		);
		const thirdParty = declaredIds(shippedBar()).filter(
			(id) => !id.startsWith("omarchy."),
		);

		expect(thirdParty.filter((id) => !catalog.has(id))).toEqual([]);
	});

	it("keeps stock workspaces, media, agents, world clock and Advanced Audio Control placement", () => {
		const { widgets } = shippedBar();

		expect(widgets.left).toEqual([
			"omarchy.menu",
			"omarchy.workspaces",
			"omarchy.media",
			"io.github.nag3sy.feishin",
		]);
		expect(widgets.center.indexOf("omarchy.elsewhen")).toBe(
			widgets.center.indexOf("omarchy.clock") + 1,
		);
		expect(widgets.right.slice(-3)).toEqual([
			"omarchy.network",
			"ssupt.audio-control",
			"omarchy.power",
		]);
		expect(widgets.right.indexOf("jankeesvw.meeting-recorder")).toBe(
			widgets.right.indexOf("omarchy.agents") + 1,
		);
		expect(widgets.right.indexOf("jankeesvw.meeting-recorder")).toBe(
			widgets.right.indexOf("omarchy.bluetooth") - 1,
		);
		expect(declaredIds(shippedBar())).not.toContain("omarchy.audio");
	});

	it("no longer bundles the xzat.tray plugin", () => {
		expect(
			fs.existsSync(
				path.join(PROJECT_ROOT, "configs", "omarchy", "plugins", "xzat.tray"),
			),
		).toBe(false);
		expect(
			fs.existsSync(
				path.join(PROJECT_ROOT, "tests", "omarchy_tray_model.test.js"),
			),
		).toBe(false);
		expect(
			fs.readFileSync(path.join(PROJECT_ROOT, "biome.json"), "utf8"),
		).not.toContain("xzat.tray");
	});
});

describe("Arch setup bar outcome", () => {
	async function setupSummary(barOutcome) {
		const { runCachyOSSetup } = await import("../src/os_scripts/cachyos.js");
		const { log } = await import("../src/common/utils.js");
		const warnings = [];
		const originalWarning = log.warning;
		log.warning = (message) => warnings.push(message);
		const noop = async () => {};
		try {
			await runCachyOSSetup({
				configureFleetSshImpl: async () => true,
				configureTailscaleT3Impl: async () => true,
				readDeviceTypeImpl: () => "pc",
				promptDeviceTypeImpl: noop,
				startSudoSessionImpl: async () => () => {},
				prepareArchPackageManagerImpl: async () => true,
				ensureRustToolchainImpl: noop,
				ensureAurHelperImpl: async () => "paru",
				installDevToolsImpl: noop,
				commandExistsImpl: async () => true,
				installSystemPackagesImpl: noop,
				installFlatpakAppsImpl: noop,
				configureUserAppsImpl: noop,
				configureBraveOriginFlagsImpl: async () => {},
				configureBraveManagedPoliciesImpl: noop,
				configureOmarchyWorkspacesImpl: noop,
				configureOmarchyPluginsImpl: noop,
				configureOmarchyLauncherImpl: async () => {},
				configureOmarchyDictationImpl: noop,
				configureKdeConnectCommandsImpl: noop,
				configureOmarchyBarImpl: async () => barOutcome,
				configureOmazedImpl: noop,
				configureOmarchyAppearanceImpl: noop,
			});
		} finally {
			log.warning = originalWarning;
		}

		return warnings.find((message) =>
			message.startsWith("Arch setup finished"),
		);
	}

	it("surfaces a partial bar outcome in the setup summary", async () => {
		const summary = await setupSummary({
			status: "refused",
			changed: true,
			partial: true,
			unconverged: ["widget omarchy.tray"],
		});

		expect(summary).toContain("Omarchy bar partially applied");
		expect(summary).toContain("widget omarchy.tray");
	});

	it("names uninstalled bar plugins in the setup summary", async () => {
		const summary = await setupSummary({
			status: "refused",
			changed: false,
			partial: true,
			unconverged: [],
			missingPlugins: ["white.nights"],
		});

		expect(summary).toContain("Omarchy bar partially applied");
		expect(summary).toContain("white.nights not installed");
	});
});

/** A shell whose bar already matches the shipped manifest; entries as strings or objects. */
function convergedShell({ form = "object", omit = [] } = {}) {
	const bar = shippedBar();
	const layout = {};
	for (const section of SECTIONS) {
		layout[section] = bar.widgets[section]
			.filter((id) => !omit.includes(id))
			.map((id) => {
				if (id === "omarchy.clock") return { id, format: CLOCK_FORMAT };
				return form === "string" ? id : { id };
			});
	}
	return {
		version: 1,
		bar: { position: bar.position, background: bar.background, layout },
	};
}

describe("string-form layout entries", () => {
	it("treats string entries as present and leaves a converged bar untouched", async () => {
		const fixture = makeFixture({ shell: convergedShell({ form: "string" }) });
		const before = fs.readFileSync(fixture.liveShellPath);

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "configured", changed: false }),
		);
		expect(fixture.cli.mutations()).toEqual([]);
		expect(fs.readFileSync(fixture.liveShellPath)).toEqual(before);
	});

	it("backs up string entries, including string-form clones", async () => {
		const shell = ioShell();
		for (const section of SECTIONS) {
			shell.bar.layout[section] = shell.bar.layout[section].map((entry) =>
				Object.keys(entry).length === 1 ? entry.id : entry,
			);
		}
		const fixture = makeFixture({
			shell,
			omarchy: { plugins: stockPlugins(IO_CLONES) },
		});

		const result = await backupOmarchyBar(fixture.opts);

		expect(result.status).toBe("backed-up");
		const captured = JSON.parse(fs.readFileSync(fixture.repoBarPath, "utf8"));
		expect(captured.widgets).toEqual({
			...shippedBar().widgets,
		});
		expect(captured.settings).toEqual({ "omarchy.clock": { format: "HH:mm" } });
	});

	it("deploys a clone-bearing backup onto a clean second home", async () => {
		const first = makeFixture({
			shell: ioShell(),
			omarchy: { plugins: stockPlugins(IO_CLONES) },
		});
		await backupOmarchyBar(first.opts);
		const second = makeFixture({
			bar: fs.readFileSync(first.repoBarPath, "utf8"),
		});

		const result = await configureOmarchyBar(second.opts);

		expect(result).toEqual(
			expect.objectContaining({ status: "configured", changed: true }),
		);
		const { bar } = second.live();
		expect(bar.background).toBe("opaque");
		expect(bar.layout.right.map(({ id }) => id)).toEqual(
			shippedBar().widgets.right,
		);
		expect(
			bar.layout.center.find(({ id }) => id === "omarchy.clock").format,
		).toBe("HH:mm");
	});
});

describe("declared widgets whose plugin is not installed", () => {
	const withoutWhiteNights = () =>
		stockPlugins().filter(({ id }) => id !== "white.nights");

	it("refuses instead of reporting success when the missing plugin is the only drift", async () => {
		const fixture = makeFixture({
			shell: convergedShell({ omit: ["white.nights"] }),
			omarchy: { plugins: withoutWhiteNights() },
		});

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: false,
				partial: true,
				missingPlugins: ["white.nights"],
			}),
		);
		expect(fixture.cli.mutations()).toEqual([]);
		expect(result.message).toContain("white.nights");
	});

	it("verifies the applied mutations without waiting on the missing plugin", async () => {
		let sleeps = 0;
		const fixture = makeFixture({ omarchy: { plugins: withoutWhiteNights() } });

		const result = await configureOmarchyBar({
			...fixture.opts,
			sleepImpl: async () => {
				sleeps += 1;
			},
		});

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: true,
				partial: true,
				missingPlugins: ["white.nights"],
				unconverged: [],
			}),
		);
		expect(sleeps).toBe(0);
		expect(result.message).toContain("haoshoku --omarchy-plugins");
		expect(result.message).not.toContain("omarchy-shell running");
		expect(
			fixture.cli.calls.some((call) => call.includes("white.nights")),
		).toBe(false);
	});
});

describe("Omarchy 4.6 setter and plugin availability edge cases", () => {
	it("refuses clearly instead of setting a managed key on a plain-string entry", async () => {
		const shell = convergedShell({ form: "string" });
		shell.bar.layout.center = shell.bar.layout.center.map((entry) =>
			entry?.id === "omarchy.clock" ? "omarchy.clock" : entry,
		);
		const fixture = makeFixture({ shell });
		const before = fs.readFileSync(fixture.liveShellPath);

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: false,
				partial: true,
				blockedSettings: ["omarchy.clock.format"],
			}),
		);
		expect(result.message).toContain("object");
		expect(fixture.cli.mutations()).toEqual([]);
		expect(fs.readFileSync(fixture.liveShellPath)).toEqual(before);
	});

	it("refuses a plain-string clone entry for a managed setting the same way", async () => {
		const shell = convergedShell();
		shell.bar.layout.center = shell.bar.layout.center.map((entry) =>
			entry?.id === "omarchy.clock" ? "xzat.clock" : entry,
		);
		const fixture = makeFixture({
			shell,
			omarchy: {
				plugins: stockPlugins([
					{ id: "xzat.clock", enabled: true, clonedFrom: "omarchy.clock" },
				]),
			},
		});

		const result = await configureOmarchyBar(fixture.opts);

		expect(result.blockedSettings).toEqual(["omarchy.clock.format"]);
		expect(fixture.cli.mutations()).toEqual([]);
	});

	it("reports an uninstalled plugin even when a stale entry is already on the bar", async () => {
		const fixture = makeFixture({
			shell: convergedShell(),
			omarchy: {
				plugins: stockPlugins().filter(({ id }) => id !== "white.nights"),
			},
		});

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: false,
				partial: true,
				missingPlugins: ["white.nights"],
			}),
		);
		expect(fixture.cli.mutations()).toEqual([]);
	});

	it("never sets a managed key for a widget whose plugin is not installed", async () => {
		const bar = shippedBar();
		bar.settings["white.nights"] = { mode: "auto" };
		const fixture = makeFixture({
			bar,
			shell: convergedShell({ omit: ["white.nights"] }),
			omarchy: {
				plugins: stockPlugins().filter(({ id }) => id !== "white.nights"),
			},
		});

		const result = await configureOmarchyBar(fixture.opts);

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				changed: false,
				partial: true,
				missingPlugins: ["white.nights"],
			}),
		);
		expect(fixture.cli.mutations()).toEqual([]);
	});

	it("names blocked settings in the Arch setup summary", async () => {
		const { runCachyOSSetup } = await import("../src/os_scripts/cachyos.js");
		const { log } = await import("../src/common/utils.js");
		const warnings = [];
		const originalWarning = log.warning;
		log.warning = (message) => warnings.push(message);
		const noop = async () => {};
		try {
			await runCachyOSSetup({
				configureFleetSshImpl: async () => true,
				configureTailscaleT3Impl: async () => true,
				readDeviceTypeImpl: () => "pc",
				promptDeviceTypeImpl: noop,
				startSudoSessionImpl: async () => () => {},
				prepareArchPackageManagerImpl: async () => true,
				ensureRustToolchainImpl: noop,
				ensureAurHelperImpl: async () => "paru",
				installDevToolsImpl: noop,
				commandExistsImpl: async () => true,
				installSystemPackagesImpl: noop,
				installFlatpakAppsImpl: noop,
				configureUserAppsImpl: noop,
				configureBraveOriginFlagsImpl: async () => {},
				configureBraveManagedPoliciesImpl: noop,
				configureOmarchyWorkspacesImpl: noop,
				configureOmarchyPluginsImpl: noop,
				configureOmarchyLauncherImpl: async () => {},
				configureOmarchyDictationImpl: noop,
				configureKdeConnectCommandsImpl: noop,
				configureOmarchyBarImpl: async () => ({
					status: "refused",
					changed: false,
					partial: true,
					unconverged: [],
					missingPlugins: [],
					blockedSettings: ["omarchy.clock.format"],
				}),
				configureOmazedImpl: noop,
				configureOmarchyAppearanceImpl: noop,
			});
		} finally {
			log.warning = originalWarning;
		}

		const summary = warnings.find((message) =>
			message.startsWith("Arch setup finished"),
		);
		expect(summary).toContain("omarchy.clock.format needs an object bar entry");
	});
});

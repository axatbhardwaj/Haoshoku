import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	doctorExitCode,
	formatDoctorReport,
	runOmarchyDoctor,
} from "../src/helpers/omarchy_doctor.js";

const projectRoot = path.resolve(import.meta.dir, "..");
const repo = (...parts) => path.join(projectRoot, ...parts);
const bar = JSON.parse(
	fs.readFileSync(repo("configs/omarchy/bar.json"), "utf8"),
);
const catalog = JSON.parse(
	fs.readFileSync(repo("common/omarchy-plugins.json"), "utf8"),
);
const swaps = JSON.parse(
	fs.readFileSync(repo("configs/omarchy/keybinding-swaps.json"), "utf8"),
).swaps;

/** The doctor's whole command surface, as exact argv; anything else fails the test. */
const ALLOWED = new Set([
	"omarchy version",
	"omarchy icons current",
	"omarchy icons list",
	"omarchy plugin list --json",
	"systemctl --user is-active hyprmoncfgd.service",
	"hyprctl configerrors",
]);

const WRITE =
	/^(?:write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp|symlink|link|chmod|chown|truncate|utimes|futimes|lchown|lutimes|open|createWriteStream)/;

/** fs whose every mutating method throws, so any write fails the test. */
const readOnlyFs = new Proxy(fs, {
	get(target, property, receiver) {
		if (typeof property === "string" && WRITE.test(property)) {
			return () => {
				throw new Error(`omarchy doctor attempted fs.${property}`);
			};
		}
		return Reflect.get(target, property, receiver);
	},
});

const CAPABILITY_BINARIES = [
	"omarchy",
	"omarchy-bar",
	"omarchy-plugin-list",
	"omarchy-plugin-disable",
	"omarchy-icons-list",
	"omarchy-icons-current",
	"omarchy-icons-set",
	"omarchy-launch-files",
	"omarchy-launch-files-cwd",
	"folio",
	"omarchy-hyprland-monitor-scaling",
	"omarchy-hyprland-monitor-resolution",
	"omarchy-hyprland-monitor-rotate",
	"omarchy-hyprland-monitor-layout",
];

const temporary = [];
afterEach(() => {
	for (const dir of temporary.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

function write(file, contents) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, contents);
}

function healthyShell() {
	const layout = Object.fromEntries(
		Object.entries(bar.widgets).map(([section, ids]) => [
			section,
			ids.map((id) => (bar.settings[id] ? { id, ...bar.settings[id] } : id)),
		]),
	);
	return { version: 1, bar: { position: "top", background: "glassy", layout } };
}

function healthyPlugins() {
	const ids = new Set([
		...catalog.map(({ id }) => id),
		...Object.values(bar.widgets).flat(),
	]);
	return [...ids].map((id) => ({ id, enabled: true }));
}

/** A desktop home that matches the repo exactly, plus a stock Omarchy tree. */
function fixture({ deviceType = "pc" } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-doctor-"));
	temporary.push(root);
	const home = path.join(root, "home");
	const omarchyPath = path.join(root, "omarchy");
	const hypr = path.join(home, ".config", "hypr");
	if (deviceType === "pc" || deviceType === "laptop") {
		write(
			path.join(hypr, "hyprland.lua"),
			'require("default.hypr.main")\nrequire("hypr.haoshoku.bindings")\nrequire("hypr.haoshoku.workspaces")\n',
		);
		for (const name of ["bindings.lua", "workspaces.lua"]) {
			write(
				path.join(hypr, "haoshoku", name),
				fs.readFileSync(repo("configs/omarchy/haoshoku", name)),
			);
		}
		write(
			path.join(home, ".config", "omarchy", "shell.json"),
			JSON.stringify(healthyShell(), null, 2),
		);
	}
	const literals = swaps
		.filter((swap) => !swap.config_file.endsWith("dictation.lua"))
		.map((swap) => swap.previous_binding);
	write(
		path.join(omarchyPath, "default", "hypr", "bindings.lua"),
		`${literals.join("\n")}\n`,
	);
	const outputs = {
		"omarchy version": { exitCode: 0, stdout: "4.6.0-1\n" },
		"omarchy icons list": { exitCode: 0, stdout: "Papercraft\nYaru\n" },
		"omarchy icons current": { exitCode: 0, stdout: "Papercraft\n" },
		"omarchy plugin list --json": {
			exitCode: 0,
			stdout: JSON.stringify(healthyPlugins()),
		},
		"systemctl --user is-active hyprmoncfgd.service": {
			exitCode: 3,
			stdout: "inactive\n",
		},
		"hyprctl configerrors": { exitCode: 0, stdout: "" },
	};
	const calls = [];
	// Recorded here, outside the doctor's own catch, so a swallowed throw
	// still fails the test.
	const violations = [];
	const binaries = new Set(CAPABILITY_BINARIES);
	const runImpl = async (argv, options = {}) => {
		const command = argv.join(" ");
		calls.push({ command, env: options.env });
		if (!ALLOWED.has(command)) {
			violations.push(command);
			throw new Error(
				`omarchy doctor ran a non-allowlisted command: ${command}`,
			);
		}
		return { stderr: "", ...(outputs[command] ?? { exitCode: 1, stdout: "" }) };
	};
	const run = async (overrides = {}) => {
		const result = await runOmarchyDoctor({
			home,
			projectRoot,
			omarchyPath,
			fsImpl: readOnlyFs,
			runImpl,
			whichImpl: (binary) =>
				binaries.has(binary) ? `/usr/bin/${binary}` : null,
			env: { PATH: "/usr/bin", HYPRLAND_INSTANCE_SIGNATURE: "sig" },
			deviceType,
			...overrides,
		});
		expect(violations).toEqual([]);
		return result;
	};
	return { root, home, hypr, omarchyPath, outputs, calls, binaries, run };
}

const shellPath = (f) => path.join(f.home, ".config", "omarchy", "shell.json");
const editShell = (f, edit) => {
	const shell = JSON.parse(fs.readFileSync(shellPath(f), "utf8"));
	edit(shell);
	fs.writeFileSync(shellPath(f), JSON.stringify(shell));
};
/** The late loader block hyprmoncfg appends to hyprland.lua. */
const HYPRMONCFG_LOADER =
	'dofile(os.getenv("HOME") .. "/.config/hypr/hyprmoncfg-monitors.lua")\n';
const classes = (findings) => findings.map((finding) => finding.class);
const only = (findings, cls) =>
	findings.filter((finding) => finding.class === cls);

describe("runOmarchyDoctor on a desktop", () => {
	it("reports nothing for a desktop that matches the repo and exits 0", async () => {
		const f = fixture();
		const { findings } = await f.run();

		expect(findings).toEqual([]);
		expect(doctorExitCode(findings)).toBe(0);
		expect(f.calls.map((call) => call.command)).toContain(
			"hyprctl configerrors",
		);
	});

	it("routes every command through the system OMARCHY_PATH", async () => {
		const f = fixture();
		await f.run();

		expect(f.calls.length).toBeGreaterThan(0);
		for (const call of f.calls) {
			expect(call.env?.OMARCHY_PATH, call.command).toBe("/usr/share/omarchy");
		}
	});

	it("skips a non-Omarchy host cleanly without running anything", async () => {
		const f = fixture();
		f.binaries.clear();
		const { findings } = await f.run();

		expect(findings).toEqual([]);
		expect(f.calls).toEqual([]);
		expect(doctorExitCode(findings)).toBe(0);
	});

	it("is broken below Omarchy 4.6 and when the version probe fails", async () => {
		const f = fixture();
		f.outputs["omarchy version"] = { exitCode: 0, stdout: "4.5.2\n" };
		const old = await f.run();
		expect(old.findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "version" }),
		);
		expect(doctorExitCode(old.findings)).toBe(1);

		f.outputs["omarchy version"] = { exitCode: 1, stdout: "" };
		const failed = await f.run();
		expect(failed.findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "version" }),
		);
	});

	it("is broken when a required capability binary is missing, naming it", async () => {
		const f = fixture();
		f.binaries.delete("folio");
		const { findings } = await f.run();

		const capability = findings.find(
			(finding) => finding.area === "capability",
		);
		expect(capability).toEqual(expect.objectContaining({ class: "broken" }));
		expect(capability.evidence).toContain("folio");
	});

	it("is broken when hyprland.lua lacks an overlay require", async () => {
		const f = fixture();
		fs.writeFileSync(
			path.join(f.hypr, "hyprland.lua"),
			'require("hypr.haoshoku.bindings")\n',
		);
		const { findings } = await f.run();

		expect(findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "hyprland.lua" }),
		);
	});

	it("is broken when a deployed overlay differs from the repo or calls nautilus", async () => {
		const f = fixture();
		const bindings = path.join(f.hypr, "haoshoku", "bindings.lua");
		fs.appendFileSync(
			bindings,
			'o.bind("SUPER + E", "Files", { launch = "nautilus" })\n',
		);
		const { findings } = await f.run();

		const overlay = only(findings, "broken").filter(
			(x) => x.area === "bindings.lua",
		);
		expect(overlay.length).toBeGreaterThanOrEqual(1);
		expect(JSON.stringify(overlay)).toContain("nautilus");
	});

	it("accepts the configure_gaming autostart lines in workspaces.lua", async () => {
		const f = fixture();
		fs.appendFileSync(
			path.join(f.hypr, "haoshoku", "workspaces.lua"),
			'o.exec_on_start("[workspace special:steam silent] uwsm-app -- steam")\no.launch_on_start("omakade")\n',
		);
		const { findings } = await f.run();

		expect(findings).toEqual([]);
	});

	it("classifies the retired voa_desk module as schema-drift, not broken", async () => {
		const f = fixture();
		fs.appendFileSync(
			path.join(f.hypr, "haoshoku", "bindings.lua"),
			'require("hypr.haoshoku.voa_desk")\n',
		);
		write(path.join(f.hypr, "haoshoku", "voa_desk.lua"), "-- voa desk\n");
		const { findings } = await f.run();

		expect(only(findings, "broken")).toEqual([]);
		const drift = only(findings, "schema-drift");
		expect(drift.map((x) => x.evidence).join("\n")).toContain("voa_desk");
		expect(drift.length).toBe(2);
		expect(doctorExitCode(findings)).toBe(0);
	});

	it("classifies extra hyprland.lua requires, keeping the dictation module", async () => {
		const f = fixture();
		fs.appendFileSync(
			path.join(f.hypr, "hyprland.lua"),
			'require("hypr.haoshoku.dictation")\nrequire("hypr.haoshoku.voa_desk")\nrequire("hypr.haoshoku.workspace_targets")\nrequire("hypr.haoshoku.my_tweaks")\n',
		);
		const { findings } = await f.run();

		expect(findings.map((x) => [x.class, x.evidence])).toEqual([
			["schema-drift", 'require("hypr.haoshoku.voa_desk")'],
			["schema-drift", 'require("hypr.haoshoku.workspace_targets")'],
			["personal", 'require("hypr.haoshoku.my_tweaks")'],
		]);
	});

	it("classifies overlay requires with trailing comments or other Lua spellings", async () => {
		const f = fixture();
		fs.appendFileSync(
			path.join(f.hypr, "haoshoku", "bindings.lua"),
			[
				'require("hypr.haoshoku.voa_desk") -- SUPER + V',
				"require('hypr.haoshoku.my_tweaks') -- mine",
				"require [[hypr.haoshoku.other_tweaks]]",
				'-- require("hypr.haoshoku.commented_out")',
				"",
			].join("\n"),
		);
		const { findings } = await f.run();

		expect(findings.map((x) => [x.class, x.evidence])).toEqual([
			["schema-drift", 'require("hypr.haoshoku.voa_desk")'],
			["personal", 'require("hypr.haoshoku.my_tweaks")'],
			["personal", 'require("hypr.haoshoku.other_tweaks")'],
		]);
	});

	it("accepts single-quoted and commented overlay loaders in hyprland.lua", async () => {
		const f = fixture();
		fs.writeFileSync(
			path.join(f.hypr, "hyprland.lua"),
			[
				'require("default.hypr.main")',
				"require('hypr.haoshoku.bindings') -- Haoshoku overlays",
				'require "hypr.haoshoku.workspaces"',
				'require("hypr.haoshoku.voa_desk") -- retired',
				'-- require("hypr.haoshoku.ignored")',
				"",
			].join("\n"),
		);
		const { findings } = await f.run();

		expect(findings.map((x) => [x.class, x.evidence])).toEqual([
			["schema-drift", 'require("hypr.haoshoku.voa_desk")'],
		]);
	});

	it("is broken when an overlay loader in hyprland.lua is commented out", async () => {
		const f = fixture();
		fs.writeFileSync(
			path.join(f.hypr, "hyprland.lua"),
			'-- require("hypr.haoshoku.bindings")\nrequire("hypr.haoshoku.workspaces")\n',
		);
		const { findings } = await f.run();

		expect(findings).toEqual([
			expect.objectContaining({ class: "broken", area: "hyprland.lua" }),
		]);
		expect(findings[0].evidence).toContain("bindings");
	});

	it("classifies another local hypr.haoshoku require as personal", async () => {
		const f = fixture();
		fs.appendFileSync(
			path.join(f.hypr, "haoshoku", "bindings.lua"),
			'require("hypr.haoshoku.my_tweaks")\n',
		);
		const { findings } = await f.run();

		expect(classes(findings)).toEqual(["personal"]);
		expect(findings[0].evidence).toContain("my_tweaks");
	});

	it("reports stale pre-4.6 workspace files as schema-drift", async () => {
		const f = fixture();
		write(path.join(f.hypr, "haoshoku", "workspace_targets.lua"), "-- old\n");
		write(
			path.join(f.home, ".local", "bin", "haoshoku-special-workspace"),
			"#!/bin/sh\n",
		);
		const { findings } = await f.run();

		expect(classes(findings)).toEqual(["schema-drift", "schema-drift"]);
	});

	it("is broken for non-whitespace configerrors and clean for whitespace-only", async () => {
		const f = fixture();
		f.outputs["hyprctl configerrors"] = { exitCode: 0, stdout: "  \n\t\n" };
		expect((await f.run()).findings).toEqual([]);

		f.outputs["hyprctl configerrors"] = {
			exitCode: 0,
			stdout: "line 4: bad\n",
		};
		expect((await f.run()).findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "hyprland" }),
		);
	});

	it("is broken when a loaded hyprmoncfg override disables panel settings while its daemon is inactive", async () => {
		const f = fixture();
		write(
			path.join(f.hypr, "hyprmoncfg-monitors.lua"),
			"omarchy_monitor_panel_settings = false\n",
		);
		fs.appendFileSync(path.join(f.hypr, "hyprland.lua"), HYPRMONCFG_LOADER);
		const inactive = await f.run();
		expect(inactive.findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "monitors" }),
		);

		f.outputs["systemctl --user is-active hyprmoncfgd.service"] = {
			exitCode: 1,
			stdout: "",
			stderr: "Failed to connect to bus",
		};
		const noBus = await f.run();
		expect(only(noBus.findings, "broken")).toEqual([]);
		expect(noBus.findings).toContainEqual(
			expect.objectContaining({ class: "unverified", area: "monitors" }),
		);
	});

	it("reports an unloaded hyprmoncfg override as a leftover, not broken", async () => {
		const f = fixture();
		write(
			path.join(f.hypr, "hyprmoncfg-monitors.lua"),
			"omarchy_monitor_panel_settings = false\n",
		);
		fs.appendFileSync(
			path.join(f.hypr, "hyprland.lua"),
			`-- ${HYPRMONCFG_LOADER}`,
		);
		const { findings } = await f.run();

		expect(only(findings, "broken")).toEqual([]);
		expect(findings).toEqual([
			expect.objectContaining({ class: "schema-drift", area: "monitors" }),
		]);
		expect(doctorExitCode(findings)).toBe(0);
	});

	it("ignores a commented-out panel-settings override", async () => {
		const f = fixture();
		write(
			path.join(f.hypr, "hyprmoncfg-monitors.lua"),
			"-- omarchy_monitor_panel_settings = false\n--[[\nomarchy_monitor_panel_settings = false\n]]\n",
		);
		fs.appendFileSync(path.join(f.hypr, "hyprland.lua"), HYPRMONCFG_LOADER);
		const { findings } = await f.run();

		expect(findings).toEqual([]);
		expect(f.calls.map((call) => call.command)).not.toContain(
			"systemctl --user is-active hyprmoncfgd.service",
		);
	});

	it("is broken when shell.json is malformed", async () => {
		const f = fixture();
		fs.writeFileSync(shellPath(f), "{ not json");
		const { findings } = await f.run();

		expect(findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "bar" }),
		);
	});

	it("reports legacy shell.json keys as schema-drift", async () => {
		const f = fixture();
		editShell(f, (shell) => {
			shell.bar.transparent = false;
			shell.bar.layout.right[0] = { id: "omarchy.tray", embeddedWidgets: [] };
		});
		const { findings } = await f.run();

		expect(only(findings, "schema-drift").length).toBe(2);
		expect(only(findings, "broken")).toEqual([]);
	});

	it("is broken when the bar shows a plugin missing from a valid inventory", async () => {
		const f = fixture();
		editShell(f, (shell) => shell.bar.layout.left.push("ghost.widget"));
		const { findings } = await f.run();

		const broken = only(findings, "broken");
		expect(broken.map((x) => x.area)).toEqual(["bar"]);
		expect(broken[0].evidence).toContain("ghost.widget");
	});

	it("reports personal bar choices with key names only, never their values", async () => {
		const f = fixture();
		editShell(f, (shell) => {
			shell.bar.background = "opaque";
			const clock = shell.bar.layout.center.find(
				(e) => e.id === "omarchy.clock",
			);
			clock.format = "SECRET-FORMAT-123";
			shell.bar.layout.center.push({
				id: "omarchy.elsewhen",
				cities: ["Secret City"],
			});
			shell.bar.layout.center = shell.bar.layout.center.filter(
				(e) => e !== "omarchy.elsewhen",
			);
			shell.bar.layout.right.push("xzat.agents");
		});
		f.outputs["omarchy icons current"] = {
			exitCode: 0,
			stdout: "PrivateIcons\n",
		};
		f.outputs["omarchy plugin list --json"].stdout = JSON.stringify([
			...healthyPlugins(),
			{ id: "xzat.agents", enabled: true, clonedFrom: "omarchy.agents" },
			{ id: "xzat.tray", enabled: false, clonedFrom: "omarchy.tray" },
			{ id: "crmne.hyprmoncfg", enabled: false },
		]);
		const { findings } = await f.run();

		expect(only(findings, "broken")).toEqual([]);
		expect(findings.length).toBeGreaterThanOrEqual(5);
		expect(new Set(classes(findings))).toEqual(new Set(["personal"]));
		const text = `${JSON.stringify(findings)}\n${formatDoctorReport(findings)}`;
		for (const secret of [
			"SECRET-FORMAT-123",
			"Secret City",
			"PrivateIcons",
			"opaque",
		]) {
			expect(text).not.toContain(secret);
		}
		for (const name of [
			"format",
			"cities",
			"background",
			"iconSet",
			"xzat.tray",
			"crmne.hyprmoncfg",
		]) {
			expect(text).toContain(name);
		}
	});

	it("is broken when the manifest iconSet is not in omarchy icons list", async () => {
		const f = fixture();
		f.outputs["omarchy icons list"] = { exitCode: 0, stdout: "Yaru\n" };
		const { findings } = await f.run();

		expect(findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "appearance" }),
		);
	});

	it("reports stale swap-registry stock literals as schema-drift but skips personal F9", async () => {
		const f = fixture();
		const stock = path.join(f.omarchyPath, "default", "hypr", "bindings.lua");
		const literal = swaps.find((s) =>
			s.config_file.endsWith("bindings.lua"),
		).previous_binding;
		fs.writeFileSync(
			stock,
			fs.readFileSync(stock, "utf8").replace(literal, ""),
		);
		const { findings } = await f.run();

		expect(classes(findings)).toEqual(["schema-drift"]);
		expect(JSON.stringify(findings)).not.toContain("F9");
	});
});

describe("runOmarchyDoctor without a trustworthy session", () => {
	it("reports a headless desktop as unverified, never broken", async () => {
		const f = fixture();
		f.outputs["omarchy plugin list --json"] = { exitCode: 1, stdout: "" };
		const { findings } = await f.run({ env: { PATH: "/usr/bin" } });

		expect(only(findings, "broken")).toEqual([]);
		expect(findings.map((x) => [x.class, x.area])).toEqual(
			expect.arrayContaining([
				["unverified", "plugins"],
				["unverified", "hyprland"],
			]),
		);
		expect(f.calls.map((call) => call.command)).not.toContain(
			"hyprctl configerrors",
		);
		expect(doctorExitCode(findings)).toBe(0);
	});

	for (const [name, stdout] of [
		["an empty startup snapshot", "[]"],
		["malformed JSON", "{ nope"],
	]) {
		it(`treats ${name} as unverified and suppresses inventory-dependent breaks`, async () => {
			const f = fixture();
			f.outputs["omarchy plugin list --json"] = { exitCode: 0, stdout };
			editShell(f, (shell) => {
				shell.bar.layout.left.push("ghost.widget");
				shell.bar.transparent = false;
			});
			const { findings } = await f.run();

			expect(only(findings, "broken")).toEqual([]);
			expect(findings).toContainEqual(
				expect.objectContaining({ class: "unverified", area: "plugins" }),
			);
			// Independent on-disk findings are still reported.
			expect(only(findings, "schema-drift").length).toBe(1);
		});
	}
});

describe("runOmarchyDoctor on engineering workers", () => {
	for (const deviceType of ["iobox", "iosatellite"]) {
		it(`skips desktop-only checks on ${deviceType}`, async () => {
			const f = fixture({ deviceType });
			// Desktop drift that must not be evaluated on a worker.
			write(path.join(f.hypr, "haoshoku", "bindings.lua"), "-- stale\n");
			const { findings } = await f.run({ env: { PATH: "/usr/bin" } });

			expect(findings).toEqual([]);
			expect(doctorExitCode(findings)).toBe(0);
			const commands = f.calls.map((call) => call.command);
			expect(commands).toEqual(
				expect.arrayContaining(["omarchy version", "omarchy icons list"]),
			);
			expect(commands).not.toContain("omarchy plugin list --json");
			expect(commands).not.toContain(
				"systemctl --user is-active hyprmoncfgd.service",
			);
		});
	}

	for (const deviceType of ["iobox", "iosatellite"]) {
		it(`never runs the desktop configerrors check on a signed-in ${deviceType}`, async () => {
			const f = fixture({ deviceType });
			f.outputs["hyprctl configerrors"] = {
				exitCode: 0,
				stdout: "line 1: bad\n",
			};
			const { findings } = await f.run();

			expect(findings).toEqual([]);
			expect(doctorExitCode(findings)).toBe(0);
			expect(f.calls.map((call) => call.command)).not.toContain(
				"hyprctl configerrors",
			);
		});
	}

	it("still breaks a worker on a missing appearance capability", async () => {
		const f = fixture({ deviceType: "iobox" });
		f.binaries.delete("omarchy-icons-set");
		f.binaries.delete("folio");
		const { findings } = await f.run({ env: { PATH: "/usr/bin" } });

		const capability = findings.find((x) => x.area === "capability");
		expect(capability?.class).toBe("broken");
		expect(capability.evidence).toContain("omarchy-icons-set");
		expect(capability.evidence).not.toContain("folio");
	});
});

describe("doctorExitCode and formatDoctorReport", () => {
	it("exits 1 only when a broken finding exists", () => {
		const finding = (cls) => ({
			class: cls,
			area: "a",
			message: "m",
			evidence: "e",
		});
		expect(doctorExitCode([])).toBe(0);
		expect(
			doctorExitCode([
				finding("schema-drift"),
				finding("personal"),
				finding("unverified"),
			]),
		).toBe(0);
		expect(doctorExitCode([finding("personal"), finding("broken")])).toBe(1);
	});

	it("groups findings by class and states a clean result", () => {
		expect(formatDoctorReport([])).toContain("no drift");
		const report = formatDoctorReport([
			{
				class: "personal",
				area: "bar",
				message: "extra widget",
				evidence: "xzat.agents",
			},
			{ class: "broken", area: "version", message: "too old", evidence: "4.5" },
		]);
		expect(report.indexOf("broken")).toBeLessThan(report.indexOf("personal"));
		expect(report).toContain("xzat.agents");
	});
});

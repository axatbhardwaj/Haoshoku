import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lua, runWorkspacesLua } from "./workspaces_lua_harness.js";

const root = path.join(import.meta.dir, "..");
const script = path.join(
	root,
	"configs",
	"scripts",
	"haoshoku-gaming-workspace",
);
const workspacesPath = path.join(
	root,
	"configs",
	"omarchy",
	"haoshoku",
	"workspaces.lua",
);
const readWorkspaces = () =>
	fs.existsSync(workspacesPath) ? fs.readFileSync(workspacesPath, "utf8") : "";

// One topology description feeds both Hyprland's `hyprctl monitors -j` and the
// Lua harness, so the bash and Lua monitor sorts are compared on equal input.
const topologies = {
	three: [
		{ name: "HDMI-A-1", x: 5000, block: 2 },
		{ name: "DP-2", x: 0, block: 4 },
		{ name: "DP-1", x: 1440, block: 3 },
	],
	four: [
		{ name: "DP-4", x: 9000, block: 1 },
		{ name: "DP-3", x: 6000, block: 5 },
		{ name: "DP-2", x: 3000, block: 6 },
		{ name: "DP-1", x: 0, block: 7 },
	],
	two: [
		{ name: "DP-9", x: 2560, block: 5 },
		{ name: "eDP-1", x: 0, block: 1 },
	],
	tie: [
		{ name: "DP-3", x: 0, block: 7 },
		{ name: "DP-2", x: 0, block: 6 },
		{ name: "HDMI-A-2", x: -1920, block: 9, mirror: true },
	],
	single: [{ name: "eDP-1", x: 0, block: 0 }],
};

function hyprMonitors(topology) {
	return topology.map(({ name, x, mirror }) => ({
		name,
		x,
		disabled: false,
		mirrorOf: mirror ? "eDP-1" : "none",
	}));
}

function nativeState(topology) {
	return topology
		.map(({ block, name }) => `${block}\t${name}\tVendor ${name}\n`)
		.concat("8\t\tUnplugged Monitor\n")
		.join("");
}

describe("gaming workspace configuration", () => {
	it("routes Steam silently to special:steam and tiles only its main window", () => {
		expect(readWorkspaces()).toContain(
			'o.window({ class = "^[Ss]team$", title = "^Steam$" }, { workspace = "special:steam silent", tile = true })',
		);
	});

	it("starts Steam silently in special:steam at login while Omakade stays on-demand", () => {
		const source = readWorkspaces();
		expect(source).toContain(
			'o.exec_on_start("[workspace special:steam silent] uwsm-app -- steam")',
		);
		expect(source).not.toContain('o.launch_on_start("omakade")');
		expect(source).not.toContain("numbered-login 2 omakade");
	});

	it("binds SUPER SHIFT G to the gaming workspace script", () => {
		expect(readWorkspaces()).toContain(
			'o.bind("SUPER + SHIFT + G", "Toggle gaming slot 2", "haoshoku-gaming-workspace toggle")',
		);
	});
});

describe("haoshoku-gaming-workspace toggle", () => {
	let directory;
	let log;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-gaming-"));
		log = path.join(directory, "calls");
		const hyprctl = path.join(directory, "hyprctl");
		fs.writeFileSync(
			hyprctl,
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALL_LOG"
case "$1 $2" in
  "monitors -j") printf '%s\\n' "$HYPR_MONITORS" ;;
  "activeworkspace -j") printf '{"id":%s}\\n' "$ACTIVE_WORKSPACE" ;;
  "clients -j") printf '%s\\n' "$HYPR_CLIENTS" ;;
  "binds -j") printf '%s\\n' "$HYPR_BINDS" ;;
esac
if [[ "$1" == "dispatch" ]]; then
  [[ -z "$DISPATCH_OUTPUT" ]] || printf '%s\\n' "$DISPATCH_OUTPUT"
  exit "$DISPATCH_EXIT_CODE"
fi
`,
		);
		fs.chmodSync(hyprctl, 0o755);
	});

	afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

	// The running compositor decides the slot: only a live 4.6 workspaces.lua
	// registers the slot-4 toggle description. Before that, the legacy role
	// map (`roles`) still drives the pre-4.6 overlay's placement.
	const liveBinds = [
		{ key: "G", modmask: 65, description: "Toggle gaming slot 2" },
	];
	const legacyBinds = [
		{ key: "G", modmask: 65, description: "Toggle gaming workspace" },
	];
	const ioRoles = "1\tDP-1\t1\n2\tDP-1\t2\n4\tHDMI-A-1\t4\n";
	const laptopRoles = Array.from(
		{ length: 10 },
		(_, index) => `${index + 1}\t@single\t${index + 1}\n`,
	).join("");

	function arrange({ topology, roles, stagedMarker }) {
		const state = path.join(directory, ".local/state/omarchy/monitors");
		fs.mkdirSync(state, { recursive: true });
		fs.writeFileSync(path.join(state, "workspaces"), nativeState(topology));
		if (roles) {
			const config = path.join(directory, ".config/haoshoku");
			fs.mkdirSync(config, { recursive: true });
			fs.writeFileSync(path.join(config, "workspace-monitors"), roles);
		}
		if (stagedMarker) {
			// What a passive parse of the staged 4.6 overlay used to leave behind.
			const overlay = path.join(directory, ".config/hypr/haoshoku");
			fs.mkdirSync(overlay, { recursive: true });
			fs.writeFileSync(path.join(overlay, "workspaces.lua"), readWorkspaces());
			const instance = path.join(directory, "run/hypr/sig");
			fs.mkdirSync(instance, { recursive: true });
			fs.writeFileSync(path.join(instance, "haoshoku-gaming-slot"), "4\n");
		}
	}

	async function runToggle({
		topology = topologies.three,
		activeWorkspace,
		clients = [],
		dispatchExitCode = "0",
		dispatchOutput = "",
		binds = liveBinds,
		roles,
		stagedMarker = false,
		dropState = false,
	}) {
		arrange({ topology, roles, stagedMarker });
		if (dropState)
			fs.rmSync(path.join(directory, ".local/state"), { recursive: true });
		const proc = Bun.spawn([script, "toggle"], {
			env: {
				...process.env,
				HOME: directory,
				XDG_CONFIG_HOME: `${directory}/.config`,
				XDG_STATE_HOME: `${directory}/.local/state`,
				XDG_RUNTIME_DIR: `${directory}/run`,
				HYPRLAND_INSTANCE_SIGNATURE: "sig",
				ACTIVE_WORKSPACE: String(activeWorkspace),
				CALL_LOG: log,
				DISPATCH_EXIT_CODE: dispatchExitCode,
				DISPATCH_OUTPUT: dispatchOutput,
				HAOSHOKU_GW_HYPRCTL: path.join(directory, "hyprctl"),
				HYPR_MONITORS: JSON.stringify(hyprMonitors(topology)),
				HYPR_CLIENTS: JSON.stringify(clients),
				HYPR_BINDS: typeof binds === "string" ? binds : JSON.stringify(binds),
				PATH: `${directory}:${process.env.PATH}`,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		return {
			exitCode: await proc.exited,
			stderr: await new Response(proc.stderr).text(),
		};
	}

	function calls() {
		if (!fs.existsSync(log)) return [];
		return fs
			.readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.filter((call) => call !== "monitors -j" && call !== "binds -j");
	}

	it("toggles into middle slot 2 and launches a missing Omakade there", async () => {
		const result = await runToggle({ activeWorkspace: 31 });

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "32" })',
			"clients -j",
			'dispatch hl.dsp.exec_cmd("[workspace 32 silent] uwsm-app -- omakade")',
		]);
	});

	it("does not relaunch Omakade when it is already mapped", async () => {
		const result = await runToggle({
			activeWorkspace: 31,
			clients: [{ class: "io.github.tsouth89.Omakade", workspace: { id: 32 } }],
		});

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "32" })',
			"clients -j",
		]);
	});

	it("toggles out to the previous workspace without launching anything", async () => {
		const result = await runToggle({ activeWorkspace: 32 });

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "previous" })',
		]);
	});

	it.each([
		["io's pre-4.6 role map", { roles: ioRoles }, "32"],
		[
			"a staged overlay a passive parse marked live",
			{ roles: ioRoles, stagedMarker: true },
			"32",
		],
		[
			"the laptop @single role map with the panel left of an external",
			{
				roles: laptopRoles,
				topology: [
					{ name: "eDP-1", x: 0, block: 0 },
					{ name: "DP-9", x: 1920, block: 3 },
				],
			},
			"2",
		],
		["no role map left", {}, "32"],
		// jq 1.6 (Debian bookworm, the CI image) exits 0 for `jq -e` on empty input.
		["an empty binds reply", { roles: ioRoles, binds: "" }, "32"],
	])("stays where the running pre-4.6 overlay puts games, with %s", async (_, options, id) => {
		const result = await runToggle({
			activeWorkspace: 99,
			clients: [
				{ class: "io.github.tsouth89.Omakade", workspace: { id: Number(id) } },
			],
			binds: legacyBinds,
			...options,
		});

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			`dispatch hl.dsp.focus({ workspace = "${id}" })`,
			"clients -j",
		]);
	});

	it("moves an Omakade stranded on another slot into slot 2 after the cutover", async () => {
		const result = await runToggle({
			activeWorkspace: 31,
			clients: [
				{
					class: "io.github.tsouth89.Omakade",
					address: "0xom",
					workspace: { id: 34 },
				},
			],
		});

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "32" })',
			"clients -j",
			'dispatch hl.dsp.window.move({ workspace = "32", window = "address:0xom", follow = false })',
		]);
	});

	it.each([
		["four", "62"],
		["two", "12"],
		["tie", "62"],
		["single", "2"],
	])("resolves the %s-monitor gaming slot geometrically", async (name, id) => {
		const result = await runToggle({
			topology: topologies[name],
			activeWorkspace: 99,
			clients: [{ class: "io.github.tsouth89.Omakade" }],
		});

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()[1]).toBe(`dispatch hl.dsp.focus({ workspace = "${id}" })`);
	});

	it("refuses without dispatching when native monitor state is missing", async () => {
		const result = await runToggle({ activeWorkspace: 31, dropState: true });

		expect(result.exitCode).toBe(1);
		expect(calls().filter((call) => call.startsWith("dispatch"))).toEqual([]);
	});

	it("treats exit-zero dispatch diagnostics as failures", async () => {
		const result = await runToggle({
			activeWorkspace: 34,
			dispatchOutput: "invalid dispatcher",
		});

		expect(result).toEqual({
			exitCode: 1,
			stderr: "invalid dispatcher\n",
		});
	});

	it("surfaces non-zero dispatch failures", async () => {
		const result = await runToggle({
			activeWorkspace: 34,
			dispatchExitCode: "23",
			dispatchOutput: "dispatch unavailable",
		});

		expect(result).toEqual({
			exitCode: 1,
			stderr: "dispatch unavailable\n",
		});
	});

	(lua ? it : it.skip).each(Object.keys(topologies))(
		"matches workspaces.lua Omakade placement on the %s topology",
		async (name) => {
			const topology = topologies[name];
			const luaMonitors = topology
				.map(
					({ name: monitor, x, block, mirror }) =>
						`{ name = "${monitor}", x = ${x}, block = ${block}, is_mirror = ${Boolean(mirror)} }`,
				)
				.join(", ");
			const luaRun = runWorkspacesLua(`monitors = { ${luaMonitors} }
load_workspaces()
open("io.github.tsouth89.Omakade", "omakade")
report(obs.moves)`);
			const luaTarget = luaRun.reports[0]?.[0]?.workspace;

			await runToggle({
				topology,
				activeWorkspace: 999,
				clients: [{ class: "io.github.tsouth89.Omakade" }],
			});
			const bashTarget = calls()[1]?.match(/workspace = "(\d+)"/)?.[1];

			expect(luaTarget).toEqual(expect.any(String));
			expect(bashTarget).toBe(luaTarget);
		},
	);
});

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
	it("routes Steam windows silently to special:steam and tiles them", () => {
		expect(readWorkspaces()).toContain(
			'o.window("^[Ss]team$", { workspace = "special:steam silent", tile = true })',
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
			'o.bind("SUPER + SHIFT + G", "Toggle gaming workspace", "haoshoku-gaming-workspace toggle")',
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

	// `deployed`: "current" (this checkout's workspaces.lua), "legacy" (a
	// pre-4.6 overlay still requiring workspace_targets) or null (none).
	function arrange({ topology, deployed = "current", live = true }) {
		const state = path.join(directory, ".local/state/omarchy/monitors");
		fs.mkdirSync(state, { recursive: true });
		fs.writeFileSync(path.join(state, "workspaces"), nativeState(topology));
		const overlay = path.join(directory, ".config/hypr/haoshoku");
		fs.mkdirSync(overlay, { recursive: true });
		if (deployed === "current")
			fs.writeFileSync(path.join(overlay, "workspaces.lua"), readWorkspaces());
		if (deployed === "legacy")
			fs.writeFileSync(
				path.join(overlay, "workspaces.lua"),
				'local targets = require("hypr.haoshoku.workspace_targets")\n',
			);
		const instance = path.join(directory, "run/hypr/sig");
		fs.mkdirSync(instance, { recursive: true });
		if (live)
			fs.writeFileSync(path.join(instance, "haoshoku-gaming-slot"), "4\n");
	}

	async function runToggle({
		topology = topologies.three,
		activeWorkspace,
		clients = [],
		dispatchExitCode = "0",
		dispatchOutput = "",
		deployed,
		live,
		dropState = false,
	}) {
		arrange({ topology, deployed, live });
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
			.filter((call) => call !== "monitors -j");
	}

	it("toggles into middle slot 4 and launches a missing Omakade there", async () => {
		const result = await runToggle({ activeWorkspace: 31 });

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "34" })',
			"clients -j",
			'dispatch hl.dsp.exec_cmd("[workspace 34 silent] uwsm-app -- omakade")',
		]);
	});

	it("does not relaunch Omakade when it is already mapped", async () => {
		const result = await runToggle({
			activeWorkspace: 31,
			clients: [{ class: "io.github.tsouth89.Omakade" }],
		});

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "34" })',
			"clients -j",
		]);
	});

	it("toggles out to the previous workspace without launching anything", async () => {
		const result = await runToggle({ activeWorkspace: 34 });

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls()).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "previous" })',
		]);
	});

	it.each([
		["a legacy workspace_targets overlay", { deployed: "legacy" }],
		["a staged overlay whose reload is deferred", { live: false }],
		["no deployed overlay", { deployed: null }],
	])("stays on legacy slot 2 with %s", async (_, options) => {
		const result = await runToggle({ activeWorkspace: 31, ...options });

		expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect(calls().slice(0, 2)).toEqual([
			"activeworkspace -j",
			'dispatch hl.dsp.focus({ workspace = "32" })',
		]);
	});

	it.each([
		["four", "64"],
		["two", "54"],
		["tie", "74"],
		["single", "4"],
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

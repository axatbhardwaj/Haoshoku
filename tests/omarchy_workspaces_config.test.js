import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const overlayDirectory = path.join(root, "configs", "omarchy", "haoshoku");
const workspacesPath = path.join(overlayDirectory, "workspaces.lua");
const source = () =>
	fs.existsSync(workspacesPath) ? fs.readFileSync(workspacesPath, "utf8") : "";
// Executable Lua only: comments may explain history without reviving it.
const code = () =>
	source()
		.split("\n")
		.map((line) => line.replace(/--.*$/, ""))
		.join("\n");

describe("Omarchy 4.6 single workspaces.lua", () => {
	it("omits the retired Paseo desktop package from the Arch install list", () => {
		const packages = fs
			.readFileSync(path.join(root, "common/paru_applist.txt"), "utf8")
			.split(/\s+/);
		expect(packages).not.toContain("paseo-bin");
	});

	it("replaces every per-device overlay, role table and bash resolver", () => {
		const retired = [
			"configs/omarchy/haoshoku/workspaces-io.lua",
			"configs/omarchy/haoshoku/workspaces-pc.lua",
			"configs/omarchy/haoshoku/workspaces-laptop.lua",
			"configs/omarchy/haoshoku/workspace_targets.lua",
			"configs/omarchy/haoshoku/primary_app.lua",
			"configs/omarchy/workspace-monitors-io",
			"configs/omarchy/workspace-monitors-pc",
			"configs/omarchy/workspace-monitors-laptop",
			"configs/scripts/haoshoku-special-workspace",
			"configs/scripts/haoshoku-workspace-target",
			"configs/scripts/haoshoku-primary-app",
			"configs/mimeapps/applications/twitch.desktop",
		];

		expect(fs.existsSync(workspacesPath)).toBe(true);
		expect(
			retired.filter((file) => fs.existsSync(path.join(root, file))),
		).toEqual([]);
	});

	it("hardcodes no connector and calls no retired helper", () => {
		expect(code()).toContain("o.workspaces.workspace_id");
		expect(code()).not.toMatch(/"(?:DP|HDMI-A|eDP|DSI|LVDS)-\d/);
		expect(code()).not.toMatch(
			/haoshoku-(?:special-workspace|workspace-target|primary-app)|workspace_targets|primary_app|voa_desk/,
		);
	});

	it("reads windows through hl.get_windows and compares classes exactly", () => {
		expect(code()).toContain("hl.get_windows()");
		expect(code()).not.toContain("get_clients");
		expect(code()).not.toMatch(/class\s*:\s*(?:match|find|gmatch)\(/);
		expect(code()).not.toMatch(/string\.(?:match|find)\([^)]*class/);
	});

	it("drops every retired special workspace and Fn favorite", () => {
		for (const workspace of [
			"assistants",
			"twitch",
			"youtube",
			"jiohotstar",
			"crunchyroll",
			"reanime",
			"netflix",
			"special:x",
			"browser-flux",
			"haki",
			"agents",
		])
			expect(code(), workspace).not.toContain(workspace);
		expect(code()).not.toMatch(/"SUPER \+ F\d+"/);
		expect(code()).not.toMatch(
			/(?:o\.bind|hl\.unbind)\("SUPER \+ (?:SHIFT \+ )?(?:ALT \+ )?code:/,
		);
	});

	it("keeps the Steam login anchor that --gaming-* reconciliation patches", () => {
		const lines = source().split("\n");
		const anchor = lines.findIndex((line) =>
			line.startsWith("-- Steam lives in special:steam"),
		);

		expect(anchor).toBeGreaterThan(-1);
		expect(lines[anchor + 1]).toBe(
			'o.exec_on_start("[workspace special:steam silent] uwsm-app -- steam")',
		);
	});
});

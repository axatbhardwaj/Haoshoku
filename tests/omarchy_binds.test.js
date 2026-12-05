import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	canonicalChord,
	parseBindOperations,
	stockBindChords,
} from "../src/common/omarchy_binds.js";

const operations = (source) =>
	parseBindOperations(source).map(({ type, chord, api }) => ({
		type,
		chord,
		api,
	}));

describe("Omarchy bind parser", () => {
	const temporaryDirectories = [];
	afterEach(() => {
		for (const directory of temporaryDirectories.splice(0))
			fs.rmSync(directory, { recursive: true, force: true });
	});

	it("orders modifiers canonically while keeping the key last", () => {
		expect(canonicalChord("SUPER + ALT + SHIFT + F")).toBe(
			"SUPER + SHIFT + ALT + F",
		);
		expect(canonicalChord("SUPER + SHIFT + CTRL + G")).toBe(
			"SUPER + CTRL + SHIFT + G",
		);
		expect(canonicalChord("XF86AudioMute")).toBe("XF86AudioMute");
	});

	it("reads o.rebind as an unbind followed by a same-chord bind", () => {
		expect(
			operations(
				'o.rebind("SUPER + SHIFT + D", "Docker", { tui = "lazydocker" })\n',
			),
		).toEqual([
			{ type: "unbind", chord: "SUPER + SHIFT + D", api: "o.rebind" },
			{ type: "bind", chord: "SUPER + SHIFT + D", api: "o.rebind" },
		]);
	});

	it("resolves keyboard.key keysyms directly and through locals", () => {
		const source = `local keyboard = require("default.hypr.keyboard")
local slash = keyboard.key("SLASH")
o.bind("SUPER + SHIFT + " .. keyboard.key("SLASH"), "Passwords", { omarchy = "1password" })
o.bind("SUPER + " .. slash, "Monitor scaling up", "omarchy-hyprland-monitor-scaling up")
o.bind("SUPER + CTRL + " .. keyboard.key("PERIOD"), "Transcode", "omarchy-transcode")
`;
		expect(operations(source).map(({ chord }) => chord)).toEqual([
			"SUPER + SHIFT + SLASH",
			"SUPER + SLASH",
			"SUPER + CTRL + PERIOD",
		]);
	});

	it("resolves keyboard.key through a supplied layout key map", () => {
		const source = `local keyboard = require("default.hypr.keyboard")
local slash = keyboard.key("SLASH")
o.bind("SUPER + SHIFT + " .. keyboard.key("SLASH"), "Passwords", { omarchy = "1password" })
hl.unbind("SUPER + SHIFT + " .. slash)
o.bind("SUPER + CTRL + " .. keyboard.key("PERIOD"), "Transcode", "omarchy-transcode")
`;
		const german = { SLASH: "code:61", PERIOD: "code:60" };

		expect(
			parseBindOperations(source, { keyMap: german }).map(({ chord }) => chord),
		).toEqual([
			"SUPER + SHIFT + code:61",
			"SUPER + SHIFT + code:61",
			"SUPER + CTRL + code:60",
		]);
		expect(
			parseBindOperations(source, { keyMap: { SLASH: "code:61" } }).map(
				({ chord }) => chord,
			),
		).toEqual([
			"SUPER + SHIFT + code:61",
			"SUPER + SHIFT + code:61",
			"SUPER + CTRL + PERIOD",
		]);
	});

	it("treats o.bind_toggle and o.bind_hold as binds and hl.unbind as an unbind", () => {
		const source = `o.bind_toggle("SUPER + CTRL + I", "Toggle locking on idle", "idle")
o.bind_hold("F9", "Start", "omarchy-dictation start", "Stop", "omarchy-dictation stop")
hl.unbind("SUPER + W")
`;
		expect(operations(source)).toEqual([
			{ type: "bind", chord: "SUPER + CTRL + I", api: "o.bind_toggle" },
			{ type: "bind", chord: "F9", api: "o.bind_hold" },
			{ type: "unbind", chord: "SUPER + W", api: "hl.unbind" },
		]);
	});

	it("expands numeric for-loop chords and skips unresolvable ones", () => {
		const source = `for workspace = 1, 3 do
  local key = "code:" .. tostring(workspace + 9)
  o.bind("SUPER + " .. key, "Switch to workspace " .. workspace, o.workspaces.focus(workspace))
end
for panel = 1, 2 do
  o.bind(
    "SUPER + CTRL + code:" .. tostring(panel + 9),
    "Bar panel " .. panel,
    { panel_at = "right:" .. panel }
  )
end
function o.rebind(keys, description, dispatcher, options)
  hl.unbind(keys)
end
`;
		expect(operations(source).map(({ chord }) => chord)).toEqual([
			"SUPER + code:10",
			"SUPER + code:11",
			"SUPER + code:12",
			"SUPER + CTRL + code:10",
			"SUPER + CTRL + code:11",
		]);
	});

	it("ignores commented-out bindings but keeps -- inside strings", () => {
		const source = `-- o.bind("SUPER + SHIFT + R", nil, "alacritty")
o.bind("SUPER + Z", "Zed", "uwsm-app -- zeditor --new") -- trailing note
`;
		expect(operations(source)).toEqual([
			{ type: "bind", chord: "SUPER + Z", api: "o.bind" },
		]);
	});

	it("collects canonical stock bind chords from every Lua file below a directory", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-stock-"));
		temporaryDirectories.push(directory);
		fs.mkdirSync(path.join(directory, "bindings"), { recursive: true });
		fs.writeFileSync(
			path.join(directory, "bindings", "applications.lua"),
			'o.bind("SUPER + ALT + SHIFT + F", "File manager (cwd)", { omarchy = "files-cwd" })\n',
		);
		fs.writeFileSync(
			path.join(directory, "bindings", "notes.txt"),
			'o.bind("SUPER + Y", "ignored", "true")\n',
		);

		fs.writeFileSync(
			path.join(directory, "bindings", "passwords.lua"),
			'o.bind("SUPER + SHIFT + " .. keyboard.key("SLASH"), "Passwords", { omarchy = "1password" })\n',
		);

		expect([...stockBindChords(directory)]).toEqual([
			"SUPER + SHIFT + ALT + F",
			"SUPER + SHIFT + SLASH",
		]);
		expect([
			...stockBindChords(directory, { keyMap: { SLASH: "code:61" } }),
		]).toEqual(["SUPER + SHIFT + ALT + F", "SUPER + SHIFT + code:61"]);
	});
});

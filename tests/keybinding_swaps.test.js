import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import {
	canonicalChord,
	parseBindOperations,
} from "../src/common/omarchy_binds.js";

const repoRoot = path.join(import.meta.dir, "..");
const { schema_version: schemaVersion, swaps } = JSON.parse(
	fs.readFileSync(
		path.join(repoRoot, "configs", "omarchy", "keybinding-swaps.json"),
		"utf8",
	),
);
const allowedReasons = new Set([
	"workspace_collision",
	"modifier_reordering",
	"displaced_by_app_launcher",
	"displaced_by_workspace_toggle",
	"deleted_by_user",
	"reclaimed_by_overlay",
	"relocated_to_different_key",
	"superseded_by_workspace_toggle",
]);
const overlaySources = new Map(
	[
		"configs/omarchy/haoshoku/bindings.lua",
		"configs/omarchy/haoshoku/launcher.lua",
		"configs/omarchy/haoshoku/workspaces.lua",
	].map((configFile) => [configFile, sourceFor(configFile)]),
);

function sourceFor(configFile) {
	const file = path.join(repoRoot, configFile);
	return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function luaChord(keyCombination) {
	const [modifiers, key] = keyCombination.split(", ");
	return `${modifiers.split(" ").join(" + ")} + ${key}`;
}

function sourceOperationIndex(source, chord, type) {
	return (
		parseBindOperations(source).find(
			(operation) =>
				operation.type === type && operation.chord === canonicalChord(chord),
		)?.index ?? -1
	);
}

function sourceBindingIndex(source, chord) {
	return sourceOperationIndex(source, chord, "bind");
}

function sourceUnbindIndex(source, chord) {
	return sourceOperationIndex(source, chord, "unbind");
}

function relocationBlock(source, chord) {
	const index = sourceBindingIndex(source, chord);
	return index < 0 ? "" : source.slice(index, index + 400);
}

const dispatcherSemantics = {
	menu: (block, swap) => block.includes(`{ menu = "${swap.moved_to_arg}" }`),
	exec: (block, swap) => block.includes(swap.moved_to_arg),
	fullscreen: (block) => block.includes("hl.dsp.window.fullscreen"),
	layoutmsg: (block, swap) =>
		block.includes(`hl.dsp.layout("${swap.moved_to_arg}")`),
	togglegroup: (block) => block.includes("hl.dsp.group.toggle()"),
	togglefloating: (block) =>
		block.includes('hl.dsp.window.float({ action = "toggle" })'),
	togglespecialworkspace: (block, swap) =>
		block.includes(`hl.dsp.workspace.toggle_special("${swap.moved_to_arg}")`),
	killactive: (block) => block.includes("hl.dsp.window.close()"),
};

describe("Omarchy keybinding swaps", () => {
	it("routes every registry entry to a shipped Lua overlay", () => {
		const allowed = new Set(overlaySources.keys());

		for (const swap of swaps) {
			expect(allowed.has(swap.config_file), swap.key_combination_taken).toBe(
				true,
			);
			expect(fs.existsSync(path.join(repoRoot, swap.config_file))).toBe(true);
		}
	});

	it("moves the stock root menu to the former Apps shortcut", () => {
		const menu = swaps.find(
			(swap) => swap.key_combination_taken === "SUPER, SPACE",
		);
		expect(menu).toMatchObject({
			moved_from_dispatcher: "menu",
			moved_from_arg: "root",
			moved_to: "SUPER ALT, SPACE",
			moved_to_dispatcher: "menu",
			moved_to_arg: "root",
			reason: "displaced_by_app_launcher",
		});
	});

	it("keeps every recorded unbind in its owner Lua source", () => {
		for (const swap of swaps) {
			const chord = swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)?.[1];
			expect(
				sourceUnbindIndex(sourceFor(swap.config_file), chord),
				swap.key_combination_taken,
			).toBeGreaterThan(-1);
		}
	});

	it("places each relocated replacement after its Lua unbind", () => {
		for (const swap of swaps.filter((swap) => swap.moved_to)) {
			const source = sourceFor(swap.config_file);
			const chord = swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)?.[1];
			const unbindIndex = sourceUnbindIndex(source, chord);
			const replacement = sourceBindingIndex(source, luaChord(swap.moved_to));
			expect(unbindIndex, swap.key_combination_taken).toBeGreaterThan(-1);
			expect(replacement, swap.moved_to).toBeGreaterThan(unbindIndex);
		}
	});

	it("retains the registry schema and the dispatcher semantics of every relocation", () => {
		expect(schemaVersion).toBe(2);
		for (const swap of swaps) {
			expect(allowedReasons.has(swap.reason), swap.key_combination_taken).toBe(
				true,
			);
			expect(swap.previous_binding).toEqual(expect.any(String));
			expect(swap.moved_from_dispatcher).toEqual(expect.any(String));
			expect(swap.moved_from_arg).toEqual(expect.any(String));

			if (!swap.moved_to) {
				expect(swap.moved_to_dispatcher).toBeUndefined();
				expect(swap.moved_to_arg).toBeUndefined();
				continue;
			}

			expect(swap.moved_to_dispatcher).toEqual(expect.any(String));
			expect(swap.moved_to_arg).toEqual(expect.any(String));
			const semantic = dispatcherSemantics[swap.moved_to_dispatcher];
			expect(semantic, swap.moved_to_dispatcher).toEqual(expect.any(Function));
			expect(
				semantic(
					relocationBlock(sourceFor(swap.config_file), luaChord(swap.moved_to)),
					swap,
				),
				swap.key_combination_taken,
			).toBe(true);
		}
	});

	it("keeps same-chord reclaimed and superseded bindings after their unbinds", () => {
		for (const swap of swaps.filter(
			(swap) =>
				swap.reason === "reclaimed_by_overlay" ||
				swap.reason === "superseded_by_workspace_toggle",
		)) {
			const chord = swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)?.[1];
			const ownerSource = sourceFor(swap.config_file);
			const ownerUnbind = sourceUnbindIndex(ownerSource, chord);
			const localReplacement = sourceBindingIndex(ownerSource, chord);
			const laterOwnerReplacement = localReplacement > ownerUnbind;
			const workspaceReplacement = [
				"configs/omarchy/haoshoku/workspaces.lua",
			].some(
				(configFile) =>
					sourceBindingIndex(overlaySources.get(configFile), chord) >= 0,
			);

			expect(ownerUnbind, swap.key_combination_taken).toBeGreaterThan(-1);
			expect(
				laterOwnerReplacement || workspaceReplacement,
				swap.key_combination_taken,
			).toBe(true);
		}
	});

	it("records same-key o.rebind overrides as reclaimed unbinds", () => {
		const bindings = sourceFor("configs/omarchy/haoshoku/bindings.lua");
		for (const chord of ["SUPER + SHIFT + D", "SUPER + SHIFT + W"]) {
			const swap = swaps.find(
				(entry) => entry.hl_unbind === `hl.unbind("${chord}")`,
			);
			expect(swap?.reason, chord).toBe("reclaimed_by_overlay");
			expect(bindings).toContain(`o.rebind("${chord}"`);
			expect(bindings).not.toContain(`hl.unbind("${chord}")`);
		}
	});

	it("records Omarchy 4.6 stock literals for the refreshed swaps", () => {
		const byChord = Object.fromEntries(
			swaps
				.filter(
					(swap) =>
						swap.config_file === "configs/omarchy/haoshoku/bindings.lua",
				)
				.map((swap) => [swap.hl_unbind, swap]),
		);
		const swap = (chord) => byChord[`hl.unbind("${chord}")`];

		expect(swap("SUPER + W")).toEqual({
			config_file: "configs/omarchy/haoshoku/bindings.lua",
			key_combination_taken: "SUPER, W",
			hl_unbind: 'hl.unbind("SUPER + W")',
			previous_binding: "bindd = SUPER, W, Close window, killactive",
			moved_from_dispatcher: "killactive",
			moved_from_arg: "",
			reason: "deleted_by_user",
		});
		expect(swap("SUPER + SHIFT + F")).toEqual(
			expect.objectContaining({
				previous_binding:
					'o.bind("SUPER + SHIFT + F", "File manager", { omarchy = "files" })',
				moved_from_dispatcher: "omarchy",
				moved_from_arg: "files",
				reason: "deleted_by_user",
			}),
		);
		expect(swap("SUPER + SHIFT + D")).toEqual(
			expect.objectContaining({
				previous_binding:
					'o.bind("SUPER + SHIFT + D", "Docker", { tui = "omarchy-launch-docker-tui" })',
				moved_from_dispatcher: "tui",
				moved_from_arg: "omarchy-launch-docker-tui",
			}),
		);
		expect(swap("SUPER + SHIFT + W")).toEqual(
			expect.objectContaining({
				previous_binding:
					'o.bind("SUPER + SHIFT + W", "Omawrite", { launch = "omawrite" })',
				moved_from_dispatcher: "launch",
				moved_from_arg: "omawrite",
			}),
		);
	});

	it("drops registry entries for stock-identical overrides and the retired SUPER + P slot", () => {
		const registered = new Set(
			swaps.map((swap) =>
				canonicalChord(swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)[1]),
			),
		);
		for (const chord of [
			"SUPER + RETURN",
			"SUPER + SHIFT + RETURN",
			"SUPER + SHIFT + B",
			"SUPER + SHIFT + ALT + B",
			"SUPER + ALT + SHIFT + F",
			"SUPER + SHIFT + ALT + M",
			"SUPER + P",
		]) {
			expect(registered.has(canonicalChord(chord)), chord).toBe(false);
		}
		expect(JSON.stringify(swaps)).not.toContain("nautilus");
	});

	it("keeps restored overlay chords out of bindings.lua and registers only the seven number keys", () => {
		const registered = swaps.map((swap) =>
			canonicalChord(swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)[1]),
		);
		const bindings = parseBindOperations(
			sourceFor("configs/omarchy/haoshoku/bindings.lua"),
		).map(({ chord }) => chord);

		for (const chord of [
			"SUPER + F",
			"SUPER + J",
			"SUPER + SHIFT + T",
			"SUPER + N",
			"SUPER + Y",
			"SUPER + R",
			"SUPER + CTRL + SHIFT + F",
			"SUPER + CTRL + SHIFT + J",
		]) {
			expect(bindings, chord).not.toContain(canonicalChord(chord));
		}
		expect(registered.filter((chord) => /code:/i.test(chord)).sort()).toEqual(
			Array.from({ length: 7 }, (_, index) =>
				canonicalChord(`SUPER + code:${index + 10}`),
			),
		);
	});

	it("records each number key with Omarchy's stock loop line", () => {
		const workspaces = sourceFor("configs/omarchy/haoshoku/workspaces.lua");
		for (let slot = 1; slot <= 7; slot++) {
			const chord = `SUPER + code:${slot + 9}`;
			expect(
				swaps.filter((entry) => entry.hl_unbind === `hl.unbind("${chord}")`),
				chord,
			).toEqual([
				{
					config_file: "configs/omarchy/haoshoku/workspaces.lua",
					key_combination_taken: `SUPER, code:${slot + 9}`,
					hl_unbind: `hl.unbind("${chord}")`,
					previous_binding:
						'o.bind("SUPER + " .. key, "Switch to workspace " .. workspace, o.workspaces.focus(workspace))',
					moved_from_dispatcher: "workspace",
					moved_from_arg: String(slot),
					reason: "reclaimed_by_overlay",
				},
			]);
			expect(workspaces, chord).toContain(`o.rebind("${chord}"`);
		}
	});

	it("records retired stock web app chords in bindings.lua and redacts New email", () => {
		const swap = (chord) =>
			swaps.find((entry) => entry.hl_unbind === `hl.unbind("${chord}")`);
		for (const chord of [
			"SUPER + SHIFT + X",
			"SUPER + SHIFT + ALT + A",
			"SUPER + SHIFT + ALT + E",
			"SUPER + SHIFT + ALT + X",
		]) {
			expect(swap(chord), chord).toMatchObject({
				config_file: "configs/omarchy/haoshoku/bindings.lua",
				reason: "deleted_by_user",
			});
		}
		expect(swap("SUPER + SHIFT + ALT + E")).toMatchObject({
			key_combination_taken: "ALT SHIFT SUPER, E",
			previous_binding:
				'o.bind("SUPER + SHIFT + ALT + E", "New email", { webapp = "<removed>" })',
			moved_from_dispatcher: "webapp",
			moved_from_arg: "<removed>",
			previous_binding_redacted: true,
		});
	});

	it("records every overlay reclaim in workspaces.lua with its Omarchy 4.6 stock literal", () => {
		const workspaces = sourceFor("configs/omarchy/haoshoku/workspaces.lua");
		const expected = {
			"SUPER + O":
				'o.bind("SUPER + O", "Pop window out (float & pin)", "omarchy-hyprland-window-pop")',
			"SUPER + M":
				'o.bind("SUPER + M", "Minimize window to the dock", "omarchy-hyprland-window-minimize")',
			"SUPER + G":
				'o.bind("SUPER + G", "Toggle window grouping", hl.dsp.group.toggle())',
			"SUPER + S":
				'o.bind("SUPER + S", "Toggle scratchpad", hl.dsp.workspace.toggle_special("scratchpad"))',
			"SUPER + ALT + S":
				'o.bind("SUPER + ALT + S", "Move window to scratchpad", hl.dsp.window.move({ workspace = "special:scratchpad", follow = false }))',
			"SUPER + SHIFT + S":
				'o.bind("SUPER + SHIFT + S", "Google Maps", { webapp = "https://maps.google.com/", focus = true })',
			"SUPER + L":
				'o.bind("SUPER + L", "Cycle workspace layout", "omarchy-hyprland-workspace-layout-toggle")',
			"SUPER + F":
				'o.bind("SUPER + F", "Full screen", hl.dsp.window.fullscreen({ mode = "fullscreen" }))',
			"SUPER + J":
				'o.bind("SUPER + J", "Toggle window split", hl.dsp.layout("togglesplit"))',
			"SUPER + SHIFT + T":
				'o.bind("SUPER + SHIFT + T", "Activity", { tui = "btop" })',
			"SUPER + I":
				'o.bind("SUPER + I", "Switch input language", "omarchy-input-method cycle")',
		};

		for (const [chord, previous] of Object.entries(expected)) {
			const swap = swaps.find(
				(entry) => entry.hl_unbind === `hl.unbind("${chord}")`,
			);
			expect(swap?.config_file, chord).toBe(
				"configs/omarchy/haoshoku/workspaces.lua",
			);
			expect(swap?.previous_binding, chord).toBe(previous);
			expect(workspaces, chord).toContain(`o.rebind("${chord}"`);
		}
	});
});

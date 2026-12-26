import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
	canonicalChord,
	parseBindOperations,
	stockBindChords,
} from "../src/common/omarchy_binds.js";

const repoRoot = path.resolve(import.meta.dir, "..");
const overlayDirectory = path.join(repoRoot, "configs", "omarchy", "haoshoku");
const overlayPaths = [
	path.join(overlayDirectory, "bindings.lua"),
	path.join(overlayDirectory, "workspaces.lua"),
	path.join(overlayDirectory, "launcher.lua"),
];
const swapsPath = path.join(
	repoRoot,
	"configs",
	"omarchy",
	"keybinding-swaps.json",
);
// OMARCHY_DEFAULT_HYPR_DIR points the stock audit at a read-only mirror of a
// live host's /usr/share/omarchy/default/hypr when this machine has none.
const omarchyDefaultHyprDirectory =
	process.env.OMARCHY_DEFAULT_HYPR_DIR ?? "/usr/share/omarchy/default/hypr";
const bindingsPath = path.join(overlayDirectory, "bindings.lua");
const workspacesPath = path.join(overlayDirectory, "workspaces.lua");
const readSource = (file) =>
	fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
// Omarchy's keyboard.key() returns a keycode for SLASH/PERIOD on layouts that
// type them with Shift (e.g. German), so audits must hold for both outcomes.
const keyboardLayouts = [
	{ name: "keysym (US)", keyMap: {} },
	{ name: "keycode (German)", keyMap: { SLASH: "code:61", PERIOD: "code:60" } },
];
const stockPasswordsBind =
	'o.bind("SUPER + SHIFT + " .. keyboard.key("SLASH"), "Passwords", { omarchy = "1password" })';
const stockIdenticalChords = [
	"SUPER + Q",
	"SUPER + RETURN",
	"SUPER + SHIFT + RETURN",
	"SUPER + SHIFT + B",
	"SUPER + SHIFT + ALT + B",
	"SUPER + ALT + SHIFT + F",
	"SUPER + SHIFT + ALT + M",
];

function readExistingOverlays(paths = overlayPaths) {
	return paths.flatMap((file) =>
		fs.existsSync(file)
			? [{ file, source: fs.readFileSync(file, "utf8") }]
			: [],
	);
}

function filesBelow(directory) {
	return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const entryPath = path.join(directory, entry.name);
		if (entry.isDirectory()) return filesBelow(entryPath);
		return entry.isFile() ? [entryPath] : [];
	});
}

function unbindCalls(source) {
	return parseBindOperations(source)
		.filter(({ type }) => type === "unbind")
		.map(({ chord }) => `hl.unbind("${chord}")`);
}

function canonicalUnbindCall(call) {
	const chord = call.match(/^hl\.unbind\("([^"]+)"\)$/)?.[1] ?? "";
	return `hl.unbind("${canonicalChord(chord)}")`;
}

function luaBindingOperations(source, owner) {
	return parseBindOperations(source).map(({ chord, type }) => ({
		chord,
		owner,
		type,
	}));
}

function workspaceReclaimState(
	bindingsSource,
	workspaceSource,
	effectiveOrder,
) {
	const bindingsOperations = luaBindingOperations(
		bindingsSource,
		"bindings.lua",
	);
	const workspaceOperations = luaBindingOperations(
		workspaceSource,
		"workspace overlay",
	);
	const bindingsUnbound = new Set(
		bindingsOperations
			.filter(({ type }) => type === "unbind")
			.map(({ chord }) => chord),
	);
	const bindingsBound = new Set(
		bindingsOperations
			.filter(({ type }) => type === "bind")
			.map(({ chord }) => chord),
	);
	const workspaceBound = new Set(
		workspaceOperations
			.filter(({ type }) => type === "bind")
			.map(({ chord }) => chord),
	);
	const reclaimed = [...workspaceBound]
		.filter((chord) => bindingsUnbound.has(chord))
		.toSorted();
	const active = new Map();
	for (const operations of effectiveOrder) {
		for (const operation of operations) {
			if (operation.type === "unbind") active.delete(operation.chord);
			else active.set(operation.chord, operation.owner);
		}
	}

	return {
		boundInBindings: reclaimed.filter((chord) => bindingsBound.has(chord)),
		notOwnedByWorkspaceAfterLoad: reclaimed.filter(
			(chord) => active.get(chord) !== "workspace overlay",
		),
		reclaimed,
	};
}

function deletedKeyViolations(overlays, swaps) {
	const operations = overlays.flatMap(({ owner, source }) =>
		luaBindingOperations(source, owner),
	);
	return swaps
		.filter(({ reason }) => reason === "deleted_by_user")
		.flatMap((swap) => {
			const chord = canonicalChord(
				swap.hl_unbind.match(/^hl\.unbind\("([^"]+)"\)$/)?.[1] ?? "",
			);
			const unboundIn = operations
				.filter(
					(operation) =>
						operation.type === "unbind" && operation.chord === chord,
				)
				.map(({ owner }) => owner);
			const reboundIn = operations
				.filter(
					(operation) => operation.type === "bind" && operation.chord === chord,
				)
				.map(({ owner }) => owner);
			return unboundIn.length > 0 && reboundIn.length === 0
				? []
				: [{ chord, reboundIn, unboundIn }];
		});
}

function count(source, pattern) {
	return source.match(pattern)?.length ?? 0;
}

function balancedLuaDelimiters(source) {
	const pairs = { ")": "(", "]": "[", "}": "{" };
	const opening = new Set(Object.values(pairs));
	const stack = [];
	let quote = null;
	let escaped = false;
	let lineComment = false;

	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		const next = source[index + 1];

		if (lineComment) {
			if (character === "\n") lineComment = false;
			continue;
		}
		if (quote) {
			if (escaped) escaped = false;
			else if (character === "\\") escaped = true;
			else if (character === quote) quote = null;
			continue;
		}
		if (character === "-" && next === "-") {
			lineComment = true;
			index += 1;
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			continue;
		}
		if (opening.has(character)) stack.push(character);
		else if (character in pairs && stack.pop() !== pairs[character]) {
			return `unmatched ${character}`;
		}
	}

	if (quote) return `unterminated ${quote} string`;
	if (stack.length > 0) return `unclosed ${stack.at(-1)}`;
	return null;
}

function checkLuaSyntax(file) {
	const luac = Bun.which("luac");
	if (luac) {
		const result = Bun.spawnSync([luac, "-p", file], {
			stdout: "pipe",
			stderr: "pipe",
		});
		return {
			tool: "luac -p",
			exitCode: result.exitCode,
			output: `${result.stdout.toString()}${result.stderr.toString()}`.trim(),
		};
	}

	const lua = Bun.which("lua5.4") ?? Bun.which("lua");
	if (lua) {
		const result = Bun.spawnSync(
			[lua, "-e", "assert(loadfile(arg[0])); os.exit(0)", file],
			{ stdout: "pipe", stderr: "pipe" },
		);
		return {
			tool: "lua loadfile",
			exitCode: result.exitCode,
			output: `${result.stdout.toString()}${result.stderr.toString()}`.trim(),
		};
	}

	const error = balancedLuaDelimiters(fs.readFileSync(file, "utf8"));
	return {
		tool: "balanced delimiter fallback",
		exitCode: error ? 1 : 0,
		output: error ?? "",
	};
}

describe("Omarchy v4 Lua overlay", () => {
	if (!fs.existsSync(omarchyDefaultHyprDirectory)) {
		console.info(
			`SKIP: ${omarchyDefaultHyprDirectory} is absent; live Omarchy unbind audit not run`,
		);
	}

	const liveIt = fs.existsSync(omarchyDefaultHyprDirectory) ? it : it.skip;

	liveIt.each(keyboardLayouts)(
		"matches every Lua unbind to a live Omarchy stock bind with $name keys",
		({ keyMap }) => {
			const stock = stockBindChords(omarchyDefaultHyprDirectory, { keyMap });
			const overlayUnbinds = fs
				.readdirSync(overlayDirectory, { withFileTypes: true })
				.filter((entry) => entry.isFile() && entry.name.endsWith(".lua"))
				.flatMap((entry) =>
					parseBindOperations(
						fs.readFileSync(path.join(overlayDirectory, entry.name), "utf8"),
						{ keyMap },
					)
						.filter(({ type }) => type === "unbind")
						.map(({ chord }) => ({ chord, file: entry.name })),
				);

			expect(overlayUnbinds.filter(({ chord }) => !stock.has(chord))).toEqual(
				[],
			);
		},
	);

	liveIt.each(keyboardLayouts)(
		"leaves no bindings.lua o.bind colliding with a live stock chord with $name keys",
		({ keyMap }) => {
			const stock = stockBindChords(omarchyDefaultHyprDirectory, { keyMap });
			const unbound = new Set();
			const collisions = [];
			for (const operation of parseBindOperations(
				fs.readFileSync(bindingsPath, "utf8"),
				{ keyMap },
			)) {
				if (operation.type === "unbind") unbound.add(operation.chord);
				else if (stock.has(operation.chord) && !unbound.has(operation.chord))
					collisions.push(operation.chord);
			}

			expect(collisions).toEqual([]);
		},
	);

	liveIt.each(keyboardLayouts)(
		"leaves no bind in bindings.lua + workspaces.lua colliding with stock or an earlier overlay bind with $name keys",
		({ keyMap }) => {
			const active = stockBindChords(omarchyDefaultHyprDirectory, { keyMap });
			const collisions = [];
			// hyprland.lua loads bindings.lua before workspaces.lua.
			for (const file of overlayPaths) {
				for (const operation of parseBindOperations(readSource(file), {
					keyMap,
				})) {
					if (operation.type === "unbind") active.delete(operation.chord);
					else if (active.has(operation.chord))
						collisions.push(`${path.basename(file)}: ${operation.chord}`);
					else active.add(operation.chord);
				}
			}

			expect(readSource(workspacesPath)).not.toBe("");
			expect(collisions).toEqual([]);
		},
	);

	it("never binds one chord twice across the overlays without an unbind between", () => {
		const bound = new Set();
		const duplicates = [];
		for (const file of overlayPaths) {
			for (const operation of parseBindOperations(readSource(file))) {
				if (operation.type === "unbind") bound.delete(operation.chord);
				else if (bound.has(operation.chord)) duplicates.push(operation.chord);
				else bound.add(operation.chord);
			}
		}

		expect(bound.size).toBeGreaterThan(20);
		expect(duplicates).toEqual([]);
	});

	it("retires voa-desk so SUPER + V stays Omarchy's Universal Paste", () => {
		const sources = [bindingsPath, workspacesPath].map(readSource);

		expect(sources[0]).toContain('require("default.hypr.keyboard")');
		expect(sources[0]).toContain('keyboard.key("SLASH")');
		for (const source of sources) {
			expect(source).not.toContain("voa_desk");
			expect(
				parseBindOperations(source).map(({ chord }) => chord),
			).not.toContain("SUPER + V");
		}
		expect(fs.existsSync(path.join(overlayDirectory, "voa_desk.lua"))).toBe(
			false,
		);
	});

	liveIt("keeps stock Files on SUPER + ALT + SHIFT + F", () => {
		const applications = fs.readFileSync(
			path.join(omarchyDefaultHyprDirectory, "bindings", "applications.lua"),
			"utf8",
		);

		expect(applications).toContain(
			'o.bind("SUPER + ALT + SHIFT + F", "File manager (cwd)", { omarchy = "files-cwd" })',
		);
	});

	it.each(
		keyboardLayouts,
	)("unbinds stock 1Password on the chord Omarchy resolves for $name keys", ({
		keyMap,
	}) => {
		const [stockChord] = parseBindOperations(stockPasswordsBind, {
			keyMap,
		}).map(({ chord }) => chord);
		const unbound = parseBindOperations(fs.readFileSync(bindingsPath, "utf8"), {
			keyMap,
		})
			.filter(({ type }) => type === "unbind")
			.map(({ chord }) => chord);

		expect(stockChord).toBe(`SUPER + SHIFT + ${keyMap.SLASH ?? "SLASH"}`);
		expect(unbound).toContain(stockChord);
	});

	it("catches a literal SLASH unbind that misses the keycode layout", () => {
		const keyMap = { SLASH: "code:61" };
		const [stockChord] = parseBindOperations(stockPasswordsBind, {
			keyMap,
		}).map(({ chord }) => chord);
		const literal = parseBindOperations(
			'hl.unbind("SUPER + SHIFT + SLASH")\n',
			{ keyMap },
		).map(({ chord }) => chord);

		expect(stockChord).toBe("SUPER + SHIFT + code:61");
		expect(literal).not.toContain(stockChord);
	});

	it("binds SUPER + E to Omarchy Files and leaves the cwd chord to stock", () => {
		const source = fs.readFileSync(bindingsPath, "utf8");
		const touched = parseBindOperations(source).map(({ chord }) => chord);

		expect(source).toContain(
			'o.bind("SUPER + E", "File manager", { omarchy = "files" })',
		);
		expect(touched).not.toContain(canonicalChord("SUPER + ALT + SHIFT + F"));
		expect(
			filesBelow(path.join(repoRoot, "configs", "omarchy"))
				.filter((file) => fs.readFileSync(file, "utf8").includes("nautilus"))
				.map((file) => path.relative(repoRoot, file)),
		).toEqual([]);
	});

	it("drops stock-identical overrides and the retired SUPER + P pseudo slot", () => {
		const operations = parseBindOperations(
			fs.readFileSync(bindingsPath, "utf8"),
		);
		const touched = (chord) =>
			operations
				.filter((operation) => operation.chord === canonicalChord(chord))
				.map(({ type }) => type);

		expect(
			Object.fromEntries(
				stockIdenticalChords.map((chord) => [chord, touched(chord)]),
			),
		).toEqual(
			Object.fromEntries(stockIdenticalChords.map((chord) => [chord, []])),
		);
		expect(touched("SUPER + P")).toEqual([]);
		expect(touched("SUPER + CTRL + SHIFT + P")).toEqual([]);
	});

	it("suppresses retired stock web app chords without a replacement", () => {
		const operations = readExistingOverlays().flatMap(({ source }) =>
			parseBindOperations(source),
		);
		for (const chord of [
			"SUPER + SHIFT + X",
			"SUPER + SHIFT + ALT + A",
			"SUPER + SHIFT + ALT + E",
			"SUPER + SHIFT + ALT + X",
		]) {
			expect(
				operations
					.filter((operation) => operation.chord === canonicalChord(chord))
					.map(({ type }) => type),
				chord,
			).toEqual(["unbind"]);
		}
		const workspaces = readSource(workspacesPath);
		expect(workspaces).not.toContain("special:x");
		expect(workspaces).not.toContain("brave-x.com__-Default");
	});

	it("keeps the four active streaming overlays and opaque video override in workspaces.lua", () => {
		const workspaces = readSource(workspacesPath);
		const operations = parseBindOperations(workspaces);
		const typesFor = (chord) =>
			operations
				.filter((operation) => operation.chord === canonicalChord(chord))
				.map(({ type }) => type);

		for (const chord of [
			"SUPER + R",
			"SUPER + CTRL + SHIFT + J",
			"SUPER + CTRL + SHIFT + F",
		]) {
			expect(typesFor(chord), chord).toEqual(["bind"]);
		}
		for (const chord of ["SUPER + J", "SUPER + F", "SUPER + SHIFT + T"]) {
			expect(typesFor(chord), chord).toEqual(["unbind", "bind"]);
		}
		for (const chord of ["SUPER + Y", "SUPER + N"]) {
			expect(typesFor(chord), chord).toEqual([]);
		}
		expect(workspaces).toContain(
			'o.bind("SUPER + R", "Re:ANIME overlay", M.overlay("reanime"))',
		);
		expect(workspaces).toContain(
			'o.rebind("SUPER + F", "FanCode overlay", M.overlay("fancode"))',
		);
		for (const retired of [
			"special:youtube",
			"special:netflix",
			"special:crunchyroll",
			"special:x",
			"brave-youtube.com__-Default",
			"brave-www.netflix.com__-Default",
			"brave-www.crunchyroll.com__-Default",
			"brave-x.com__-Default",
		]) {
			expect(workspaces, retired).not.toContain(retired);
		}
		const glassIndex = workspaces.indexOf(
			'o.window("^brave-.*__-Default$", { opacity = "0.88 override 0.84 override" })',
		);
		const opaqueIndex = workspaces.indexOf(
			'o.window("^(brave-www\\\\.jiohotstar\\\\.com__-Default|brave-reanime\\\\.to__home-Default|brave-www\\\\.fancode\\\\.com__-Default|brave-www\\\\.twitch\\\\.tv__-Default)$", { opacity = "1 override 1 override" })',
		);
		expect(glassIndex).toBeGreaterThan(-1);
		expect(opaqueIndex).toBeGreaterThan(glassIndex);
	});

	it("uses o.rebind and declarative actions for same-key stock overrides", () => {
		const source = fs.readFileSync(bindingsPath, "utf8");

		expect(source).toContain(
			'o.rebind("SUPER + SHIFT + D", "Docker", { tui = "lazydocker" })',
		);
		expect(source).toContain(
			'o.rebind("SUPER + SHIFT + W", "Typora", { launch = "typora --enable-wayland-ime" })',
		);
		expect(source).toContain(
			'o.bind("SUPER + Z", "Zed", { launch = "zeditor --new" })',
		);
	});

	it("loads bindings before every workspace-overlay reclaim", () => {
		const bindingsSource = fs.readFileSync(overlayPaths[0], "utf8");

		for (const workspacePath of overlayPaths.filter((file) =>
			path.basename(file).startsWith("workspace"),
		)) {
			const workspaceSource = readSource(workspacePath);
			const bindingsOperations = luaBindingOperations(
				bindingsSource,
				"bindings.lua",
			);
			const workspaceOperations = luaBindingOperations(
				workspaceSource,
				"workspace overlay",
			);
			const state = workspaceReclaimState(bindingsSource, workspaceSource, [
				bindingsOperations,
				workspaceOperations,
			]);
			const reversedLoadState = workspaceReclaimState(
				bindingsSource,
				workspaceSource,
				[workspaceOperations, bindingsOperations],
			);

			expect(state.reclaimed, path.basename(workspacePath)).toContain(
				"SUPER + SHIFT + G",
			);
			expect(state.boundInBindings, path.basename(workspacePath)).toEqual([]);
			expect(
				state.notOwnedByWorkspaceAfterLoad,
				path.basename(workspacePath),
			).toEqual([]);
			expect(
				reversedLoadState.notOwnedByWorkspaceAfterLoad,
				`${path.basename(workspacePath)} reversed-order mutation`,
			).toEqual(state.reclaimed);
		}
	});

	it("keeps every deleted_by_user chord suppressed across all Lua overlays", () => {
		const overlays = readExistingOverlays().map(({ file, source }) => ({
			owner: path.basename(file),
			source,
		}));
		const swaps = JSON.parse(fs.readFileSync(swapsPath, "utf8")).swaps;
		const resurrectedSource = `${overlays[1].source}\no.bind("SUPER + SHIFT + A", "Regression mutation", "false")\n`;

		expect(deletedKeyViolations(overlays, swaps)).toEqual([]);
		expect(
			deletedKeyViolations(
				[
					overlays[0],
					{ ...overlays[1], source: resurrectedSource },
					...overlays.slice(2),
				],
				swaps,
			),
		).toContainEqual({
			chord: "SUPER + SHIFT + A",
			reboundIn: ["workspaces.lua"],
			unboundIn: ["bindings.lua"],
		});
	});

	it("reclaims the stock Google Maps chord for stashing with o.rebind", () => {
		const swap = JSON.parse(fs.readFileSync(swapsPath, "utf8")).swaps.find(
			(entry) => entry.hl_unbind === 'hl.unbind("SUPER + SHIFT + S")',
		);

		expect(readSource(workspacesPath)).toContain(
			'o.rebind("SUPER + SHIFT + S", "Stash focused window", hl.dsp.window.move({ workspace = "special:stash", follow = false }))',
		);
		expect(swap).toEqual({
			config_file: "configs/omarchy/haoshoku/workspaces.lua",
			key_combination_taken: "SUPER SHIFT, S",
			hl_unbind: 'hl.unbind("SUPER + SHIFT + S")',
			previous_binding:
				'o.bind("SUPER + SHIFT + S", "Google Maps", { webapp = "https://maps.google.com/", focus = true })',
			moved_from_dispatcher: "webapp",
			moved_from_arg: "https://maps.google.com/",
			reason: "superseded_by_workspace_toggle",
		});
	});

	it("links every distinct Lua unbind to exactly one registry entry in both directions", () => {
		const missingLuaFiles = overlayPaths
			.filter((file) => !fs.existsSync(file))
			.map((file) => path.relative(repoRoot, file));
		const luaUnbinds = [
			...new Set(
				readExistingOverlays(overlayPaths).flatMap(({ source }) =>
					unbindCalls(source).map(canonicalUnbindCall),
				),
			),
		].sort();
		const swaps = JSON.parse(fs.readFileSync(swapsPath, "utf8")).swaps;
		const registryCounts = new Map();
		const missingRegistryFields = [];
		const missingConfigFiles = [];

		for (const [index, swap] of swaps.entries()) {
			if (
				typeof swap.config_file !== "string" ||
				!fs.existsSync(path.join(repoRoot, swap.config_file))
			)
				missingConfigFiles.push({ index, configFile: swap.config_file });
			if (typeof swap.hl_unbind !== "string") {
				missingRegistryFields.push(index);
				continue;
			}
			const canonicalCall = canonicalUnbindCall(swap.hl_unbind);
			registryCounts.set(
				canonicalCall,
				(registryCounts.get(canonicalCall) ?? 0) + 1,
			);
		}

		expect({
			missingConfigFiles,
			missingLuaFiles,
			missingRegistryFields,
			luaWithoutExactlyOneRegistryEntry: luaUnbinds.filter(
				(call) => registryCounts.get(call) !== 1,
			),
			staleRegistryEntries: [...registryCounts].flatMap(
				([call, occurrences]) =>
					!luaUnbinds.includes(call) || occurrences !== 1
						? [{ call, occurrences }]
						: [],
			),
		}).toEqual({
			missingConfigFiles: [],
			missingLuaFiles: [],
			missingRegistryFields: [],
			luaWithoutExactlyOneRegistryEntry: [],
			staleRegistryEntries: [],
		});
	});

	it("parses every overlay with the strongest available Lua syntax checker", () => {
		const results = overlayPaths.map((file) => {
			if (!fs.existsSync(file)) {
				return {
					file: path.relative(repoRoot, file),
					tool: "unavailable",
					exitCode: 1,
					output: "file does not exist",
				};
			}
			return {
				file: path.relative(repoRoot, file),
				...checkLuaSyntax(file),
			};
		});

		expect(results).toEqual(
			overlayPaths.map((file) => ({
				file: path.relative(repoRoot, file),
				tool: Bun.which("luac")
					? "luac -p"
					: (Bun.which("lua5.4") ?? Bun.which("lua"))
						? "lua loadfile"
						: "balanced delimiter fallback",
				exitCode: 0,
				output: "",
			})),
		);
	});

	it("contains no legacy Omarchy theme-state path under configs", () => {
		const stalePath = Buffer.from("~/.config/omarchy/current");
		const staleFiles = filesBelow(path.join(repoRoot, "configs"))
			.filter((file) => fs.readFileSync(file).includes(stalePath))
			.map((file) => path.relative(repoRoot, file));

		expect(staleFiles).toEqual([]);
	});

	it("leaves GDK scaling to the monitor profile in both workspace overlays", () => {
		const offenders = overlayPaths
			.slice(1)
			.flatMap((file) =>
				fs.readFileSync(file, "utf8").includes("GDK_SCALE")
					? [path.relative(repoRoot, file)]
					: [],
			);

		expect(
			offenders,
			"GDK_SCALE is owned by Omarchy's native monitor settings and must not be reintroduced by a future overlay port",
		).toEqual([]);
	});

	it("accounts for every top-level bind, rule and login command in the overlays", () => {
		const inventory = Object.fromEntries(
			readExistingOverlays().map(({ file, source }) => [
				path.basename(file),
				{
					unbind: count(source, /^hl\.unbind\(/gm),
					bind: count(source, /^o\.bind\(/gm),
					rebind: count(source, /^o\.rebind\(/gm),
					window: count(source, /^o\.window\(/gm),
					workspace: count(source, /^hl\.workspace_rule\(/gm),
					execOnStart: count(source, /^o\.exec_on_start\(/gm),
					env: count(source, /^hl\.env\(/gm),
				},
			]),
		);

		expect(inventory).toEqual({
			"bindings.lua": {
				unbind: 20,
				bind: 5,
				rebind: 2,
				window: 0,
				workspace: 0,
				execOnStart: 0,
				env: 0,
			},
			"launcher.lua": {
				unbind: 0,
				bind: 0,
				rebind: 2,
				window: 0,
				workspace: 0,
				execOnStart: 0,
				env: 0,
			},
			"workspaces.lua": {
				unbind: 0,
				bind: 13,
				rebind: 18,
				window: 20,
				workspace: 4,
				execOnStart: 3,
				env: 0,
			},
		});
	});

	it("uses Vesktop consistently for installation, Discord links, and placement", () => {
		const packages = fs
			.readFileSync(path.join(repoRoot, "common/paru_applist.txt"), "utf8")
			.split("\n");
		expect(packages).toContain("vesktop");
		expect(packages).not.toContain("discord");
		const mimeapps = fs.readFileSync(
			path.join(repoRoot, "configs/mimeapps/mimeapps.list"),
			"utf8",
		);
		expect(mimeapps).toContain("x-scheme-handler/discord=vesktop.desktop");
		expect(readSource(workspacesPath)).toContain('vesktop = { "vesktop" }');
	});
});

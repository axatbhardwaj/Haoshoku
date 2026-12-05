import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureOmarchyWorkspaces } from "../src/helpers/configure_omarchy_workspaces.js";

const sourceDirectory = path.join(
	import.meta.dir,
	"..",
	"configs",
	"omarchy",
	"haoshoku",
);

describe("configureOmarchyWorkspaces", () => {
	let home;
	const v4 = {
		env: {},
		captureCommandImpl: async (command) =>
			command === "hyprctl configerrors"
				? { exitCode: 0, stdout: "\n", stderr: "" }
				: { exitCode: 0, stdout: "Omarchy 4.6.0-1\n" },
		whichImpl: (binary) => `/usr/bin/${binary}`,
	};
	function snapshotHome() {
		const entries = {};
		const walk = (directory) => {
			for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
				const entryPath = path.join(directory, entry.name);
				if (entry.isDirectory()) {
					entries[`${path.relative(home, entryPath)}/`] = "";
					walk(entryPath);
				} else
					entries[path.relative(home, entryPath)] = fs.readFileSync(
						entryPath,
						"utf8",
					);
			}
		};
		walk(home);
		return entries;
	}
	// Every run sees an isolated runtime directory, so a live Hyprland on the
	// test host can never be mistaken for the fixture's session.
	const configureV4 = (options = {}) =>
		configureOmarchyWorkspaces({
			home,
			...v4,
			...options,
			env: { XDG_RUNTIME_DIR: path.join(home, "run"), ...options.env },
		});
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-workspaces-"));
		fs.mkdirSync(path.join(home, ".config", "hypr"), { recursive: true });
	});
	afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

	it("refuses iobox before any overlay lookup or write", async () => {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			'{"deviceType":"iobox"}\n',
		);
		fs.writeFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const before = fs.readFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			"utf8",
		);
		const lookups = [];
		const fsImpl = new Proxy(fs, {
			get(target, key) {
				if (key !== "readFileSync") return target[key];
				return (file, ...args) => {
					lookups.push(String(file));
					return target.readFileSync(file, ...args);
				};
			},
		});
		const result = await configureV4({ fsImpl }).catch((error) => ({
			status: "error",
			message: error.message,
		}));
		expect(result.status).toBe("refused");
		expect(result.message).toContain("not supported on iobox");
		expect(lookups.some((file) => file.includes("-iobox"))).toBe(false);
		expect(fs.existsSync(path.join(home, ".config", "hypr", "haoshoku"))).toBe(
			false,
		);
		expect(
			fs.readFileSync(
				path.join(home, ".config", "hypr", "hyprland.lua"),
				"utf8",
			),
		).toBe(before);
	});

	it.each([
		["io", "pc"],
		["unknown-desktop", "pc"],
		["iobook", "laptop"],
	])("deploys the one geometric workspaces.lua on %s (%s)", async (hostname, deviceType) => {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			JSON.stringify({ deviceType }),
		);
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		await configureV4({ hostname });
		expect(
			fs.readFileSync(path.join(home, ".config/hypr/haoshoku/workspaces.lua")),
		).toEqual(fs.readFileSync(path.join(sourceDirectory, "workspaces.lua")));
	});

	it("deploys bindings, workspaces and the gaming helper only", async () => {
		fs.writeFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			'require("hypr.defaults")\n',
		);

		const result = await configureV4();

		const hyprDirectory = path.join(home, ".config", "hypr");
		for (const name of ["bindings.lua", "workspaces.lua"])
			expect(
				fs.readFileSync(path.join(hyprDirectory, "haoshoku", name)),
			).toEqual(fs.readFileSync(path.join(sourceDirectory, name)));
		const main = fs.readFileSync(
			path.join(hyprDirectory, "hyprland.lua"),
			"utf8",
		);
		expect(main).toContain('require("hypr.haoshoku.bindings")');
		expect(main).toContain('require("hypr.haoshoku.workspaces")');
		expect(
			fs.statSync(path.join(home, ".local/bin/haoshoku-gaming-workspace"))
				.mode & 0o111,
		).toBe(0o111);
		expect(
			Object.keys(snapshotHome()).filter((entry) =>
				/workspace_targets|primary_app|primary-app|workspace-monitors|special-workspace|workspace-target|voa_desk/.test(
					entry,
				),
			),
		).toEqual([]);
		expect(result).toEqual(
			expect.objectContaining({ pruned: [], pruneDeferred: null }),
		);
	});

	it("refuses without writing when the v4 hyprland.lua entrypoint is absent", async () => {
		const result = await configureV4();

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				message: expect.stringContaining("hyprland.lua"),
			}),
		);
		expect(
			fs.existsSync(path.join(home, ".config", "hypr", "hyprland.lua")),
		).toBe(false);
		expect(fs.existsSync(path.join(home, ".config", "hypr", "haoshoku"))).toBe(
			false,
		);
		expect(fs.existsSync(path.join(home, ".local", "bin"))).toBe(false);
	});

	it("refuses Omarchy 3 before writing any workspace artifact", async () => {
		const main = path.join(home, ".config", "hypr", "hyprland.lua");
		fs.writeFileSync(main, "return {}\n");
		const result = await configureOmarchyWorkspaces({
			home,
			captureCommandImpl: async () => ({
				exitCode: 0,
				stdout: "Omarchy 3.8.5\n",
			}),
		});

		expect(result).toEqual(
			expect.objectContaining({ status: "refused", sourceChanged: false }),
		);
		expect(fs.readFileSync(main, "utf8")).toBe("return {}\n");
		expect(fs.existsSync(path.join(home, ".config", "hypr", "haoshoku"))).toBe(
			false,
		);
	});

	it("refuses Omarchy 4.5 naming 4.6 before any workspace write", async () => {
		fs.writeFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			"return {}\n",
		);
		const before = snapshotHome();
		const result = await configureV4({
			captureCommandImpl: async () => ({
				exitCode: 0,
				stdout: "Omarchy 4.5.2\n",
			}),
		});

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				message: expect.stringContaining("Omarchy 4.6 or newer"),
			}),
		);
		expect(snapshotHome()).toEqual(before);
	});

	it.each([
		"folio",
		"omarchy-launch-files-cwd",
	])("refuses Omarchy 4.6 without %s and mutates nothing", async (missing) => {
		fs.writeFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const before = snapshotHome();
		const commands = [];
		const result = await configureV4({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "live" },
			whichImpl: (binary) => (binary === missing ? null : `/usr/bin/${binary}`),
			runCommandImpl: async (command) => commands.push(command),
		});

		expect(result).toEqual(
			expect.objectContaining({
				status: "refused",
				message: expect.stringContaining(missing),
				bindingsChanged: false,
				overlayChanged: false,
				sourceChanged: false,
				reloaded: false,
			}),
		);
		expect(commands).toEqual([]);
		expect(snapshotHome()).toEqual(before);
	});

	it("uses atomic overlay writes and leaves hyprland.lua untouched when workspace deployment fails", async () => {
		const hyprDirectory = path.join(home, ".config", "hypr");
		const workspaceDestination = path.join(
			hyprDirectory,
			"haoshoku",
			"workspaces.lua",
		);
		const liveDestinations = new Set([
			path.join(hyprDirectory, "haoshoku", "bindings.lua"),
			workspaceDestination,
			path.join(hyprDirectory, "hyprland.lua"),
			path.join(home, ".local", "bin", "haoshoku-gaming-workspace"),
		]);
		const writes = [];
		const atomicFs = {
			...fs,
			writeFileSync(file, ...args) {
				writes.push(file);
				if (liveDestinations.has(file))
					throw new Error(`non-atomic write to ${file}`);
				return fs.writeFileSync(file, ...args);
			},
		};

		fs.writeFileSync(path.join(hyprDirectory, "hyprland.lua"), "return {}\n");
		await configureV4({ fsImpl: atomicFs });
		expect(writes).not.toEqual(expect.arrayContaining([...liveDestinations]));

		const main = path.join(hyprDirectory, "hyprland.lua");
		fs.writeFileSync(main, "return { untouched = true }\n");
		fs.writeFileSync(workspaceDestination, "stale workspace module\n");
		const failingFs = {
			...fs,
			renameSync(from, to) {
				if (to === workspaceDestination)
					throw new Error("workspace rename failed");
				return fs.renameSync(from, to);
			},
		};

		await expect(configureV4({ fsImpl: failingFs })).rejects.toThrow(
			"workspace rename failed",
		);
		expect(fs.readFileSync(main, "utf8")).toBe("return { untouched = true }\n");
	});

	it("deduplicates requires without rewriting a converged Lua deployment and uses collision-safe atomic backups", async () => {
		const hyprDirectory = path.join(home, ".config", "hypr");
		const overlayDirectory = path.join(hyprDirectory, "haoshoku");
		const destinations = [
			path.join(overlayDirectory, "bindings.lua"),
			path.join(overlayDirectory, "workspaces.lua"),
			path.join(home, ".local", "bin", "haoshoku-gaming-workspace"),
			path.join(hyprDirectory, "hyprland.lua"),
		];
		for (const destination of destinations.slice(0, -1)) {
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.writeFileSync(destination, `old ${path.basename(destination)}\n`);
			fs.writeFileSync(`${destination}.bak.42`, "previous collision\n");
		}
		fs.writeFileSync(
			destinations.at(-1),
			'return { foreign = true }\nrequire("hypr.haoshoku.bindings")\nrequire("hypr.haoshoku.bindings")\nrequire("hypr.haoshoku.workspaces")',
		);
		fs.writeFileSync(`${destinations.at(-1)}.bak.42`, "previous collision\n");

		const writes = [];
		const renames = [];
		const recordingFs = {
			...fs,
			writeFileSync(file, ...args) {
				writes.push(file);
				return fs.writeFileSync(file, ...args);
			},
			renameSync(from, to) {
				renames.push({ from, to });
				return fs.renameSync(from, to);
			},
		};

		await configureV4({
			fsImpl: recordingFs,
			now: () => 42,
		});

		for (const destination of destinations) {
			expect(fs.existsSync(`${destination}.bak.42`)).toBe(true);
			expect(fs.existsSync(`${destination}.bak.42.1`)).toBe(true);
		}
		const main = fs.readFileSync(destinations.at(-1), "utf8");
		expect(main).toContain("return { foreign = true }");
		expect(main.match(/require\("hypr\.haoshoku\.bindings"\)/g)).toHaveLength(
			1,
		);
		expect(main.match(/require\("hypr\.haoshoku\.workspaces"\)/g)).toHaveLength(
			1,
		);
		const requireLines = main
			.split(/\r?\n/)
			.filter((line) => line.startsWith('require("hypr.haoshoku.'));
		expect(requireLines).toHaveLength(2);
		expect(requireLines).toEqual([
			'require("hypr.haoshoku.bindings")',
			'require("hypr.haoshoku.workspaces")',
		]);
		expect(writes).not.toEqual(
			expect.arrayContaining(renames.map(({ to }) => to)),
		);

		writes.length = 0;
		renames.length = 0;
		await configureV4({
			fsImpl: recordingFs,
			now: () => 42,
		});
		expect(writes).toEqual([]);
		expect(renames).toEqual([]);
	});

	it("rewrites reversed unique requires so bindings load before workspaces", async () => {
		const main = path.join(home, ".config", "hypr", "hyprland.lua");
		fs.writeFileSync(
			main,
			'require("hypr.defaults")\nrequire("hypr.haoshoku.workspaces")\nrequire("hypr.haoshoku.bindings")\n',
		);

		await configureV4();

		const requireLines = fs
			.readFileSync(main, "utf8")
			.split(/\r?\n/)
			.filter((line) => line.startsWith('require("hypr.haoshoku.'));
		expect(requireLines).toEqual([
			'require("hypr.haoshoku.bindings")',
			'require("hypr.haoshoku.workspaces")',
		]);
	});

	// Pre-4.6 Haoshoku artifacts, each with a local edit a backup must keep.
	const legacy = {
		".config/hypr/haoshoku/workspace_targets.lua": "-- targets\n",
		".config/hypr/haoshoku/primary_app.lua": "-- primary\n",
		".config/hypr/haoshoku/voa_desk.lua": "-- voa desk, unmerged\n",
		".config/haoshoku/workspace-monitors": "1\tDP-1\t1\n",
		".local/bin/haoshoku-special-workspace":
			"#!/usr/bin/env bash\n# local voa-desk verb\n",
		".local/bin/haoshoku-workspace-target": "#!/usr/bin/env bash\n",
		".local/bin/haoshoku-primary-app": "#!/usr/bin/env bash\n",
	};

	function seedLegacy({
		browser = '#!/usr/bin/env bash\nexec brave-origin "$@"\n',
	} = {}) {
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		for (const [file, content] of Object.entries(legacy)) {
			fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
			fs.writeFileSync(path.join(home, file), content, { mode: 0o755 });
		}
		fs.writeFileSync(path.join(home, ".local/bin/haoshoku-browser"), browser);
	}

	function legacyPresent() {
		return Object.keys(legacy).filter((file) =>
			fs.existsSync(path.join(home, file)),
		);
	}

	function backups() {
		const directory = path.join(home, ".config/haoshoku/backups");
		if (!fs.existsSync(directory)) return {};
		return Object.fromEntries(
			fs
				.readdirSync(directory)
				.toSorted()
				.map((name) => [
					name,
					fs.readFileSync(path.join(directory, name), "utf8"),
				]),
		);
	}

	const live = (configErrors = "\n", exitCode = 0) => {
		const calls = [];
		return {
			calls,
			options: {
				env: { HYPRLAND_INSTANCE_SIGNATURE: "active" },
				runCommandImpl: async (command) => {
					calls.push(command);
					return true;
				},
				captureCommandImpl: async (command) => {
					if (command !== "hyprctl configerrors")
						return { exitCode: 0, stdout: "Omarchy 4.6.0-1\n" };
					calls.push(command);
					return { exitCode, stdout: configErrors, stderr: "" };
				},
			},
		};
	};

	it("backs up then prunes every retired artifact once callers and Hyprland allow it", async () => {
		seedLegacy();
		fs.mkdirSync(path.join(home, ".config/haoshoku/backups"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(home, ".config/haoshoku/backups/voa_desk.lua.42"),
			"older backup\n",
		);

		const result = await configureV4({ now: () => 42 });

		expect(legacyPresent()).toEqual([]);
		expect(backups()).toEqual({
			"haoshoku-primary-app.42": legacy[".local/bin/haoshoku-primary-app"],
			"haoshoku-special-workspace.42":
				legacy[".local/bin/haoshoku-special-workspace"],
			"haoshoku-workspace-target.42":
				legacy[".local/bin/haoshoku-workspace-target"],
			"primary_app.lua.42": legacy[".config/hypr/haoshoku/primary_app.lua"],
			"voa_desk.lua.42": "older backup\n",
			"voa_desk.lua.42.1": legacy[".config/hypr/haoshoku/voa_desk.lua"],
			"workspace-monitors.42": legacy[".config/haoshoku/workspace-monitors"],
			"workspace_targets.lua.42":
				legacy[".config/hypr/haoshoku/workspace_targets.lua"],
		});
		expect(
			result.pruned.map((file) => path.relative(home, file)).toSorted(),
		).toEqual(Object.keys(legacy).toSorted());
		expect(result.pruneDeferred).toBeNull();

		const rerun = await configureV4({ now: () => 43 });
		expect(rerun.pruned).toEqual([]);
		expect(Object.keys(backups())).toHaveLength(8);
	});

	it.each([
		[
			"a deployed haoshoku-browser still calls the retired helper (workspace-first)",
			() =>
				seedLegacy({
					browser:
						'#!/usr/bin/env bash\nexec haoshoku-special-workspace browser flux "$@"\n',
				}),
			"haoshoku-browser",
		],
		[
			"a desktop entry still execs the retired helper",
			() => {
				seedLegacy();
				const applications = path.join(home, ".local/share/applications");
				fs.mkdirSync(applications, { recursive: true });
				fs.writeFileSync(
					path.join(applications, "twitch.desktop"),
					"[Desktop Entry]\nExec=haoshoku-special-workspace twitch\n",
				);
			},
			"twitch.desktop",
		],
		[
			"local Lua still requires a retired module",
			() => {
				seedLegacy();
				fs.appendFileSync(
					path.join(home, ".config/hypr/hyprland.lua"),
					'require("hypr.haoshoku.voa_desk")\n',
				);
			},
			"hyprland.lua",
		],
		[
			"Hyprland runs but this shell has no instance signature (SSH)",
			() => {
				seedLegacy();
				fs.mkdirSync(path.join(home, "run/hypr/abc_123"), { recursive: true });
			},
			"HYPRLAND_INSTANCE_SIGNATURE",
		],
		[
			"a symlinked Lua file requires a retired module",
			() => {
				seedLegacy();
				const real = path.join(home, "dotfiles/custom.lua");
				fs.mkdirSync(path.dirname(real), { recursive: true });
				fs.writeFileSync(real, 'require("hypr.haoshoku.voa_desk")\n');
				fs.symlinkSync(real, path.join(home, ".config/hypr/custom.lua"));
			},
			"custom.lua",
		],
		[
			"a symlinked directory holds a caller",
			() => {
				seedLegacy();
				const real = path.join(home, "dotfiles/modules");
				fs.mkdirSync(real, { recursive: true });
				fs.writeFileSync(
					path.join(real, "extra.lua"),
					"require 'hypr.haoshoku.workspace_targets'\n",
				);
				fs.symlinkSync(real, path.join(home, ".config/hypr/modules"));
			},
			"extra.lua",
		],
		[
			"Lua requires a retired module through a long-bracket string",
			() => {
				seedLegacy();
				fs.appendFileSync(
					path.join(home, ".config/hypr/hyprland.lua"),
					"require [[hypr.haoshoku.voa_desk]]\n",
				);
			},
			"hyprland.lua",
		],
		[
			"Lua requires a retired module through a leveled long bracket",
			() => {
				seedLegacy();
				fs.writeFileSync(
					path.join(home, ".config/hypr/leveled.lua"),
					"require([==[hypr.haoshoku.primary_app]==])\n",
				);
			},
			"leveled.lua",
		],
		[
			"a Lua symlink cannot be read",
			() => {
				seedLegacy();
				fs.symlinkSync(
					path.join(home, "missing/target.lua"),
					path.join(home, ".config/hypr/broken.lua"),
				);
			},
			"broken.lua",
		],
		[
			"a long bracket opens with a newline Lua strips",
			() => {
				seedLegacy();
				fs.writeFileSync(
					path.join(home, ".config/hypr/newline.lua"),
					"require [[\nhypr.haoshoku.voa_desk]]\n",
				);
			},
			"newline.lua",
		],
		[
			"a leveled long bracket opens with CRLF",
			() => {
				seedLegacy();
				fs.writeFileSync(
					path.join(home, ".config/hypr/crlf.lua"),
					"require([==[\r\nhypr.haoshoku.primary_app]==])\n",
				);
			},
			"crlf.lua",
		],
	])("keeps every retired artifact when %s", async (_, arrange, reason) => {
		arrange();
		const warnings = [];
		const calls = [];

		const result = await configureV4({
			runCommandImpl: async (command) => calls.push(command),
			logImpl: {
				info() {},
				success() {},
				warning: (message) => warnings.push(message),
			},
		});

		expect(legacyPresent()).toEqual(Object.keys(legacy));
		expect(backups()).toEqual({});
		expect(result.pruned).toEqual([]);
		expect(result.pruneDeferred).toContain(reason);
		expect(warnings.join("\n")).toContain(reason);
		expect(calls).toEqual([]);
	});

	it("scans a .lua alias even when its extensionless target is listed first", async () => {
		seedLegacy();
		const hypr = path.join(home, ".config/hypr");
		fs.writeFileSync(
			path.join(hypr, "zz-caller"),
			'require("hypr.haoshoku.voa_desk")\n',
		);
		fs.symlinkSync(path.join(hypr, "zz-caller"), path.join(hypr, "custom.lua"));
		// Directory order is unspecified; list the extensionless target first.
		const fsImpl = {
			...fs,
			readdirSync: (directory, ...rest) =>
				fs
					.readdirSync(directory, ...rest)
					.toSorted()
					.toReversed(),
		};

		const result = await configureV4({ fsImpl });

		expect(result.pruneDeferred).toContain("custom.lua");
		expect(legacyPresent()).toEqual(Object.keys(legacy));
	});

	it("follows a symlink cycle under ~/.config/hypr without looping or blocking", async () => {
		seedLegacy();
		fs.symlinkSync(
			path.join(home, ".config/hypr"),
			path.join(home, ".config/hypr/loop"),
		);

		const result = await configureV4();

		expect(result.pruneDeferred).toBeNull();
		expect(legacyPresent()).toEqual([]);
	});

	it("points a blocking hyprmoncfg override at the native-monitor runbook", async () => {
		seedLegacy();
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprmoncfg-monitors.lua"),
			"o.workspaces.enabled = false\n",
		);
		const warnings = [];

		await configureV4({
			...live().options,
			logImpl: {
				info() {},
				success() {},
				warning: (message) => warnings.push(message),
			},
		});

		const text = warnings.join("\n");
		expect(text).toContain("README/omarchy-workspaces.md");
		expect(text).not.toContain("through hyprmoncfg");
	});

	it("ignores retired names outside desktop Exec lines", async () => {
		seedLegacy();
		const applications = path.join(home, ".local/share/applications");
		fs.mkdirSync(applications, { recursive: true });
		fs.writeFileSync(
			path.join(applications, "notes.desktop"),
			"[Desktop Entry]\nComment=formerly haoshoku-special-workspace\nExec=notes\n",
		);

		const result = await configureV4();

		expect(result.pruneDeferred).toBeNull();
		expect(legacyPresent()).toEqual([]);
	});

	it("reloads, then prunes only after an empty configerrors report", async () => {
		seedLegacy();
		const session = live(" \n\t\n");

		const result = await configureV4(session.options);

		expect(session.calls).toEqual(["hyprctl reload", "hyprctl configerrors"]);
		expect(result).toEqual(
			expect.objectContaining({ reloaded: true, pruneDeferred: null }),
		);
		expect(legacyPresent()).toEqual([]);
	});

	it.each([
		["reports errors", live("hyprland.lua:3: attempt to call a nil value\n")],
		["exits non-zero", live("", 1)],
	])("keeps retired artifacts when hyprctl configerrors %s", async (_, session) => {
		seedLegacy();

		const result = await configureV4(session.options);

		expect(session.calls).toEqual(["hyprctl reload", "hyprctl configerrors"]);
		expect(result.reloaded).toBe(true);
		expect(result.pruneDeferred).toContain("configerrors");
		expect(legacyPresent()).toEqual(Object.keys(legacy));
	});

	it("keeps retired artifacts and skips configerrors after a failed reload", async () => {
		seedLegacy();
		const session = live();
		session.options.runCommandImpl = async (command) => {
			session.calls.push(command);
			return false;
		};

		const result = await configureV4(session.options);

		expect(session.calls).toEqual(["hyprctl reload"]);
		expect(result.reloaded).toBe(false);
		expect(result.pruneDeferred).toContain("reload");
		expect(legacyPresent()).toEqual(Object.keys(legacy));
	});

	it.each([
		"monitors.lua",
		"hyprmoncfg-monitors.lua",
	])("defers reload and pruning for the generated override in %s", async (generatedFile) => {
		seedLegacy();
		const generatedPath = path.join(home, ".config/hypr", generatedFile);
		const override =
			"-- Generated by hyprmoncfg\no.workspaces.enabled = false\no.workspaces.reconcile = function() end\nfunction o.workspaces.focus(workspace) end\n";
		fs.writeFileSync(generatedPath, override);
		const session = live();

		const result = await configureV4(session.options);

		expect(session.calls).toEqual([]);
		expect(result).toEqual(
			expect.objectContaining({ reloaded: false, pruned: [] }),
		);
		expect(result.pruneDeferred).toContain("hyprmoncfg");
		expect(fs.readFileSync(generatedPath, "utf8")).toBe(override);
		expect(legacyPresent()).toEqual(Object.keys(legacy));

		// Native regeneration clears the boundary; reload and cleanup resume.
		fs.writeFileSync(generatedPath, "-- Workspace planning Off\n");
		const resumed = await configureV4(session.options);
		expect(resumed).toEqual(
			expect.objectContaining({ reloaded: true, pruneDeferred: null }),
		);
		expect(session.calls).toEqual(["hyprctl reload", "hyprctl configerrors"]);
		expect(legacyPresent()).toEqual([]);
	});
});

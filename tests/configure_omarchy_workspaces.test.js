import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureOmarchyWorkspaces } from "../src/helpers/configure_omarchy_workspaces.js";

describe("configureOmarchyWorkspaces", () => {
	let home;
	const v4 = {
		env: {},
		captureCommandImpl: async () => ({
			exitCode: 0,
			stdout: "Omarchy 4.6.0-1\n",
		}),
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
	const configureV4 = (options = {}) =>
		configureOmarchyWorkspaces({ home, ...v4, ...options });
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
		"pc",
		"laptop",
	])("deploys Netflix for %s without touching browser data on rerun", async (deviceType) => {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			JSON.stringify({ deviceType }),
		);
		const hypr = path.join(home, ".config/hypr");
		fs.writeFileSync(
			path.join(hypr, "hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const profiles = ["flux", "defi", "netflix"].map((profile) =>
			path.join(home, ".config/brave-haoshoku", profile, "Default/Preferences"),
		);
		for (const file of profiles) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, '{"test":"preserve browser data"}');
		}
		const writes = [];
		const fsImpl = {
			...fs,
			writeFileSync(file, ...args) {
				writes.push(file);
				return fs.writeFileSync(file, ...args);
			},
		};
		await configureV4({ fsImpl });
		const deployed = ["bindings", "workspaces"]
			.map((name) =>
				fs.readFileSync(path.join(hypr, "haoshoku", `${name}.lua`), "utf8"),
			)
			.join("\n");
		expect(deployed.match(/o\.bind\("SUPER \+ N",[^\n]+/g)).toEqual([
			'o.bind("SUPER + N", "Show/focus/hide Netflix workspace", "haoshoku-special-workspace netflix")',
		]);
		expect(deployed).toContain(
			'o.window("^brave-www\\\\.netflix\\\\.com__-Default$", { workspace = "special:netflix silent" })',
		);
		expect(
			fs.readFileSync(
				path.join(home, ".local/bin/haoshoku-special-workspace"),
				"utf8",
			),
		).toContain("--app=https://www.netflix.com/");
		writes.length = 0;
		await configureV4({ fsImpl });
		expect(writes).toEqual([]);
		for (const file of profiles) {
			expect(fs.readFileSync(file, "utf8")).toBe(
				'{"test":"preserve browser data"}',
			);
		}
	});

	it("deploys Lua overlays to the v4 module paths and requires both", async () => {
		fs.writeFileSync(
			path.join(home, ".config", "hypr", "hyprland.lua"),
			'require("hypr.defaults")\n',
		);

		await configureV4({ env: {} });

		const hyprDirectory = path.join(home, ".config", "hypr");
		expect(
			fs.readFileSync(path.join(hyprDirectory, "haoshoku", "bindings.lua")),
		).toEqual(
			fs.readFileSync(
				path.join(
					import.meta.dir,
					"..",
					"configs",
					"omarchy",
					"haoshoku",
					"bindings.lua",
				),
			),
		);
		expect(
			fs.readFileSync(path.join(hyprDirectory, "haoshoku", "workspaces.lua")),
		).toEqual(
			fs.readFileSync(
				path.join(
					import.meta.dir,
					"..",
					"configs",
					"omarchy",
					"haoshoku",
					"workspaces-pc.lua",
				),
			),
		);
		const main = fs.readFileSync(
			path.join(hyprDirectory, "hyprland.lua"),
			"utf8",
		);
		expect(main).toContain('require("hypr.haoshoku.bindings")');
		expect(main).toContain('require("hypr.haoshoku.workspaces")');
		expect(
			fs.statSync(
				path.join(home, ".local", "bin", "haoshoku-special-workspace"),
			).mode & 0o111,
		).toBe(0o111);
		expect(
			fs.statSync(path.join(home, ".local", "bin", "haoshoku-primary-app"))
				.mode & 0o111,
		).toBe(0o111);
		expect(
			fs.readFileSync(
				path.join(home, ".config", "haoshoku", "primary-app"),
				"utf8",
			),
		).toBe("t3code\ncom.t3tools.T3Code\n");
		expect(
			fs.existsSync(path.join(hyprDirectory, "haoshoku", "primary_app.lua")),
		).toBe(true);
		fs.writeFileSync(
			path.join(home, ".config", "haoshoku", "primary-app"),
			"t3code\n",
		);
		await configureV4({ env: {} });
		expect(
			fs.readFileSync(
				path.join(home, ".config", "haoshoku", "primary-app"),
				"utf8",
			),
		).toBe("t3code\n");
		fs.writeFileSync(
			path.join(home, ".config", "haoshoku", "primary-app"),
			"stably-orca\n",
		);
		await configureV4({ env: {} });
		expect(
			fs.readFileSync(
				path.join(home, ".config", "haoshoku", "primary-app"),
				"utf8",
			),
		).toBe("t3code\ncom.t3tools.T3Code\n");
	});

	it.each([
		["t3code-nightly\ncom.t3tools.T3Code\n", "t3code\ncom.t3tools.T3Code\n"],
		["t3code-nightly\nmy-custom-class\n", "t3code-nightly\nmy-custom-class\n"],
		["my-editor\ncustom.Editor\n", "my-editor\ncustom.Editor\n"],
	])("migrates only the exact managed primary app: %s", async (before, after) => {
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const setting = path.join(home, ".config/haoshoku/primary-app");
		fs.mkdirSync(path.dirname(setting), { recursive: true });
		fs.writeFileSync(setting, before);
		await configureV4();
		expect(fs.readFileSync(setting, "utf8")).toBe(after);
		const mtime = fs.statSync(setting).mtimeMs;
		await configureV4();
		expect(fs.readFileSync(setting, "utf8")).toBe(after);
		expect(fs.statSync(setting).mtimeMs).toBe(mtime);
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
			path.join(home, ".local", "bin", "haoshoku-special-workspace"),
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
			path.join(home, ".local", "bin", "haoshoku-special-workspace"),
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

	it("reloads and replays the exec-once workspace launcher in an active session with shell escaping", async () => {
		const quotedHome = `${home}'active`;
		fs.renameSync(home, quotedHome);
		home = quotedHome;
		const main = path.join(home, ".config", "hypr", "hyprland.lua");
		fs.writeFileSync(main, "return {}\n");
		const calls = [];

		const result = await configureV4({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "active" },
			runCommandImpl: async (command) => {
				calls.push(command);
				return true;
			},
		});

		const script = path.join(
			home,
			".local",
			"bin",
			"haoshoku-special-workspace",
		);
		expect(calls).toEqual([
			"hyprctl reload",
			`'${script.replaceAll("'", "'\\''")}' numbered-login 7 ghostty`,
			`'${path.join(home, ".local", "bin", "haoshoku-primary-app").replaceAll("'", "'\\''")}' login`,
		]);
		expect(result).toEqual(
			expect.objectContaining({ reloaded: true, replayed: true }),
		);
	});
	it.each([
		"monitors.lua",
		"hyprmoncfg-monitors.lua",
	])("defers runtime replay for the generated override in %s", async (generatedFile) => {
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const generatedPath = path.join(home, ".config/hypr", generatedFile);
		const stubFile =
			generatedFile === "monitors.lua"
				? "hyprmoncfg-monitors.lua"
				: "monitors.lua";
		fs.writeFileSync(
			path.join(home, ".config/hypr", stubFile),
			"-- Display config managed by hyprmoncfg\n",
		);
		fs.appendFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			`dofile(os.getenv("HOME") .. "/.config/hypr/${generatedFile}")\n`,
		);
		const override =
			"-- Generated by hyprmoncfg\no.workspaces.enabled = false\no.workspaces.reconcile = function() end\nfunction o.workspaces.focus(workspace) end\n";
		fs.writeFileSync(generatedPath, override);
		const calls = [];
		const result = await configureV4({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "active" },
			runCommandImpl: async (command) => {
				calls.push(command);
				return true;
			},
		});
		expect(calls).toEqual([]);
		expect(result).toEqual(
			expect.objectContaining({ reloaded: false, replayed: false }),
		);
		expect(fs.readFileSync(generatedPath, "utf8")).toBe(override);
		// Native regeneration clears the boundary; the normal reload/replay resumes.
		fs.writeFileSync(generatedPath, "-- Workspace planning Off\n");
		const resumed = await configureV4({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "active" },
			runCommandImpl: async (command) => {
				calls.push(command);
				return true;
			},
		});
		expect(resumed).toEqual(
			expect.objectContaining({ reloaded: true, replayed: true }),
		);
		expect(calls).toHaveLength(3);
	});

	it("does not replay login helpers after a failed reload", async () => {
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		const calls = [];
		const result = await configureV4({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "active" },
			runCommandImpl: async (command) => {
				calls.push(command);
				return false;
			},
		});
		expect(calls).toEqual(["hyprctl reload"]);
		expect(result.replayed).toBe(false);
	});

	it.each([
		["io", "pc", "io"],
		["unknown-desktop", "pc", "pc"],
		["iobook", "laptop", "laptop"],
		["io", "laptop", "laptop"],
	])("limits only explicit io/pc routing: %s %s", async (hostname, deviceType, profile) => {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			JSON.stringify({ deviceType }),
		);
		fs.writeFileSync(
			path.join(home, ".config/hypr/hyprland.lua"),
			'require("hypr.defaults")\n',
		);
		await configureV4({ hostname });
		const source = fs.readFileSync(
			path.join(home, ".config/hypr/haoshoku/workspaces.lua"),
			"utf8",
		);
		const roles = fs.readFileSync(
			path.join(home, ".config/haoshoku/workspace-monitors"),
			"utf8",
		);
		expect(source).toBe(
			fs.readFileSync(
				path.resolve(
					import.meta.dir,
					`../configs/omarchy/haoshoku/workspaces-${profile}.lua`,
				),
				"utf8",
			),
		);
		if (profile === "io") {
			expect(source).toContain('hl.unbind("SUPER + code:15")');
			expect(roles).toContain("7\tDP-2\t2");
		} else {
			expect(source).not.toContain("portrait");
			expect(source).not.toContain("code:15");
			expect(roles).toContain("10\t@single\t10");
		}
	});
});

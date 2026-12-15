import { afterEach, beforeEach, expect, it } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { configureArdiaTheme } from "../src/helpers/configure_ardia_theme.js";
import { runCachyOSSetup } from "../src/os_scripts/cachyos.js";

const template = path.resolve(
	import.meta.dir,
	"../configs/ardia/themes/aurora.json",
);
const read = (file) => fs.readFileSync(file, "utf8");
let home, configPath, themePath, warnings;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(tmpdir(), "haoshoku-ardia-"));
	const dir = path.join(home, ".config/ardia/config");
	configPath = path.join(dir, "config.json");
	themePath = path.join(dir, "themes/aurora.json");
	warnings = [];
});

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function deploy(options = {}) {
	return configureArdiaTheme({
		home,
		env: {},
		logImpl: { warning: (message) => warnings.push(message) },
		...options,
	});
}

function seed(file, contents) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, contents, { mode: 0o600 });
}

it("ships the six Aurora dark roles supported by Ardia", () => {
	expect(JSON.parse(read(template))).toEqual({
		$schema: "../theme.schema.json",
		dark: {
			accent: "#62e2a4",
			panel: "#070c0a",
			textPrimary: "#fdfffd",
			textSecondary: "#6f9a82",
			ntpBarSolid: "#0a100d",
			commandBarHover: "#12221a",
		},
	});
});

it("installs the theme and a new two-space config, then skips both writes", () => {
	expect(deploy()).toEqual({ ok: true, configPath, themePath, changed: true });
	expect(read(themePath)).toBe(read(template));
	expect(read(configPath)).toBe('{\n  "theme": "aurora"\n}\n');
	const inodes = () => [configPath, themePath].map((p) => fs.statSync(p).ino);
	const before = inodes();
	expect(deploy().changed).toBe(false);
	expect(inodes()).toEqual(before);
});

it("changes only theme in an existing private config", () => {
	const config = {
		$schema: "./config.schema.json",
		settings: { tabLayout: "top", shortcuts: { newTab: "ctrl+t" } },
		shortcuts: { newWindow: "ctrl+n" },
		omniboxProviders: [{ keyword: "go", url: "https://example.org/{query}" }],
		other: [false, null, 2],
		theme: "nord",
	};
	seed(configPath, JSON.stringify(config));
	expect(deploy().changed).toBe(true);
	expect(JSON.parse(read(configPath))).toEqual({ ...config, theme: "aurora" });
	expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
});

it("repairs a stale theme without reformatting an already selected config", () => {
	const config = '{"theme":"aurora"}';
	seed(configPath, config);
	seed(themePath, "{}");
	expect(deploy().changed).toBe(true);
	expect(read(themePath)).toBe(read(template));
	expect(read(configPath)).toBe(config);
});

it("uses absolute XDG_CONFIG_HOME and ignores relative paths", () => {
	const root = path.join(home, "custom");
	const result = deploy({ env: { XDG_CONFIG_HOME: root } });
	expect(result.configPath).toBe(path.join(root, "ardia/config/config.json"));
	expect(read(result.themePath)).toBe(read(template));
	expect(fs.existsSync(configPath)).toBe(false);
	expect(deploy({ env: { XDG_CONFIG_HOME: "relative" } }).configPath).toBe(
		configPath,
	);
	expect(JSON.parse(read(configPath))).toEqual({ theme: "aurora" });
});

for (const value of ["{broken", "", "[]", '"text"', "null", "false", "42"]) {
	it(`leaves invalid config ${JSON.stringify(value)} and the theme untouched`, () => {
		seed(configPath, value);
		expect(deploy()).toEqual({ ok: false, reason: "invalid-config-json" });
		expect(read(configPath)).toBe(value);
		expect(fs.existsSync(themePath)).toBe(false);
		expect(warnings[0]).toContain("config.json");
	});
}

for (const file of ["theme", "config"]) {
	it(`leaves a symlinked ${file} and its target intact`, () => {
		const link = file === "theme" ? themePath : configPath;
		const target = path.join(home, "dotfile");
		seed(target, "{}");
		fs.mkdirSync(path.dirname(link), { recursive: true });
		fs.symlinkSync(target, link);
		expect(deploy().ok).toBe(false);
		expect(fs.readlinkSync(link)).toBe(target);
		expect(read(target)).toBe("{}");
		expect(warnings[0]).toContain(link);
	});
}

it("refuses a config directory symlink without writing through it", () => {
	const dir = path.dirname(configPath);
	const external = path.join(home, "external");
	const target = path.join(external, "config.json");
	seed(target, '{"theme":"nord"}');
	fs.mkdirSync(path.dirname(dir), { recursive: true });
	fs.symlinkSync(external, dir);

	expect(deploy()).toEqual({ ok: false, reason: "unsafe-target" });
	expect(read(target)).toBe('{"theme":"nord"}');
	expect(fs.readdirSync(external)).toEqual(["config.json"]);
	expect(warnings[0]).toContain(dir);
});

it("refuses a dangling themes symlink before creating directories", () => {
	const themes = path.dirname(themePath);
	const missing = path.join(home, "missing");
	fs.mkdirSync(path.dirname(themes), { recursive: true });
	fs.symlinkSync(missing, themes);

	expect(deploy()).toEqual({ ok: false, reason: "unsafe-target" });
	expect(fs.readlinkSync(themes)).toBe(missing);
	expect(fs.existsSync(missing)).toBe(false);
	expect(fs.existsSync(configPath)).toBe(false);
	expect(warnings[0]).toContain(themes);
});

it("leaves a regular file at the Ardia directory path untouched", () => {
	const ardia = path.join(home, ".config/ardia");
	seed(ardia, "keep");
	expect(deploy()).toEqual({ ok: false, reason: "unsafe-target" });
	expect(read(ardia)).toBe("keep");
	expect(warnings[0]).toContain(ardia);
});

it("reports the original write error even when cleanup fails", () => {
	const fsImpl = {
		...fs,
		renameSync() {
			throw new Error("rename failed");
		},
		rmSync() {
			throw new Error("cleanup failed");
		},
	};
	expect(() => deploy({ fsImpl })).toThrow("rename failed");
});

it("keeps the original config and cleans up on failed atomic replacement", () => {
	seed(configPath, "{}");
	const fsImpl = {
		...fs,
		renameSync(from, to) {
			if (to === configPath) throw new Error("rename failed");
			fs.renameSync(from, to);
		},
	};
	expect(() => deploy({ fsImpl })).toThrow("rename failed");
	expect(read(configPath)).toBe("{}");
	expect(fs.readdirSync(path.dirname(configPath)).sort()).toEqual([
		"config.json",
		"themes",
	]);
});

it("selects Aurora only on Omarchy desktops and continues after file errors", async () => {
	const noop = async () => true;
	const calls = [];
	function setup(isOmarchy, deviceType, configureArdiaThemeImpl = deploy) {
		return runCachyOSSetup({
			promptDeviceTypeImpl: noop,
			readDeviceTypeImpl: () => deviceType,
			startSudoSessionImpl: async () => noop,
			commandExistsImpl: async () => isOmarchy,
			prepareArchPackageManagerImpl: noop,
			ensureRustToolchainImpl: noop,
			ensureAurHelperImpl: noop,
			installDevToolsImpl: noop,
			installSystemPackagesImpl: noop,
			installFlatpakAppsImpl: noop,
			configureUserAppsImpl: noop,
			configureFleetSshImpl: noop,
			configureTailscaleT3Impl: noop,
			configureBraveManagedPoliciesImpl: noop,
			configureBraveOriginFlagsImpl: noop,
			configureArdiaThemeImpl,
			configureOmarchyWorkspacesImpl: () => calls.push("workspaces"),
			configureOmarchyPluginsImpl: noop,
			configureOmarchyDictationImpl: noop,
			configureKdeConnectCommandsImpl: noop,
			configureOmarchyBarImpl: noop,
			configureOmazedImpl: noop,
			configureOmarchyAppearanceImpl: noop,
		});
	}
	await setup(false, "pc");
	await setup(true, "iobox");
	await setup(true, "iosatellite");
	expect(fs.existsSync(configPath)).toBe(false);
	expect(await setup(true, "pc")).toBe(true);
	expect(JSON.parse(read(configPath)).theme).toBe("aurora");
	expect(read(themePath)).toBe(read(template));

	const fail = async () => {
		calls.push("ardia");
		throw new Error("theme write failed");
	};
	expect(await setup(true, "pc", fail)).toBe(true);
	expect(calls).toEqual(["workspaces", "ardia", "workspaces"]);
});

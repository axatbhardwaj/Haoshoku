import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureOmarchyLauncher } from "../src/helpers/configure_omarchy_launcher.js";
import { runCachyOSSetup } from "../src/os_scripts/cachyos.js";

const noop = async () => {};
function setupOptions() {
	return {
		prepareArchPackageManagerImpl: async () => true,
		ensureRustToolchainImpl: noop,
		ensureAurHelperImpl: async () => "paru",
		installDevToolsImpl: noop,
		installSystemPackagesImpl: noop,
		installFlatpakAppsImpl: noop,
		configureUserAppsImpl: noop,
		configureTailscaleT3Impl: async () => true,
		configureFleetSshImpl: async () => true,
		promptDeviceTypeImpl: noop,
		configureBraveManagedPoliciesImpl: noop,
		configureBraveOriginFlagsImpl: noop,
		configureOmarchyWorkspacesImpl: noop,
		configureOmarchyPluginsImpl: noop,
		configureOmarchyDictationImpl: noop,
		configureKdeConnectCommandsImpl: noop,
		configureOmarchyBarImpl: noop,
		configureOmazedImpl: noop,
		configureOmarchyAppearanceImpl: noop,
		startSudoSessionImpl: async () => () => {},
	};
}

describe("Omarchy launcher routing", () => {
	it.each([
		{ device: "pc", omarchy: true, expected: ["pc"] },
		{ device: "laptop", omarchy: true, expected: ["laptop"] },
		{ device: "iobox", omarchy: true, expected: [] },
		{ device: "iosatellite", omarchy: true, expected: [] },
		{ device: "pc", omarchy: false, expected: [] },
	])("sets up the launcher for $device with Omarchy $omarchy", async ({
		device,
		omarchy,
		expected,
	}) => {
		const installs = [];
		expect(
			await runCachyOSSetup({
				...setupOptions(),
				commandExistsImpl: async (name) => name === "omarchy" && omarchy,
				readDeviceTypeImpl: () => device,
				configureOmarchyLauncherImpl: async ({ deviceType }) =>
					installs.push(deviceType),
			}),
		).toBe(true);
		expect(installs).toEqual(expected);
	});
});

const stockUtilities = process.env.OMARCHY_DEFAULT_HYPR_DIR
	? path.join(process.env.OMARCHY_DEFAULT_HYPR_DIR, "bindings", "utilities.lua")
	: "/usr/share/omarchy/default/hypr/bindings/utilities.lua";
const lua = Bun.which("lua");
const itWithStock = lua && fs.existsSync(stockUtilities) ? it : it.skip;

itWithStock(
	"keeps stock shortcuts until Vicinae is available, then rebinds both",
	() => {
		const overlay = path.resolve("configs/omarchy/haoshoku/launcher.lua");
		const stock = fs
			.readFileSync(stockUtilities, "utf8")
			.split("\n")
			.filter((line) => /^o\.bind\("SUPER (?:\+ ALT )?\+ SPACE"/.test(line))
			.join("\n");
		const fixture = `
		local active = {}
		local available = false
		hl = { unbind = function(chord) active[chord] = nil end }
		o = {
			cmd_present = function() return available end,
			bind = function(chord, title)
				assert(not active[chord], "duplicate bind " .. chord)
				active[chord] = title
			end,
			rebind = function(chord, title, action)
				hl.unbind(chord)
				o.bind(chord, title, action)
			end,
		}
		local main, alt = "SUPER + SPACE", "SUPER + ALT + SPACE"
		assert(load(arg[1]))()
		local file = loadfile(arg[2])
		if file then file() end
		assert(active[main] == "Omarchy menu", tostring(active[main]))
		assert(active[alt] == "Apps", tostring(active[alt]))
		available = true
		if file then file() end
		assert(active[main] == "Vicinae", "Super+Space opens " .. tostring(active[main]))
		assert(active[alt] == "Omarchy menu", "Alt+Super+Space opens " .. tostring(active[alt]))
	`;
		const result = Bun.spawnSync([lua, "-e", fixture, "-", stock, overlay], {
			stdin: new Uint8Array(),
		});
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
	},
);

const temporaryHomes = [];
const root = path.resolve(import.meta.dir, "..");
const stockMain = 'dofile("/usr/share/omarchy/default/hypr/bootstrap.lua")\n';
const fakeImage = "test AppImage";
const fakeDigest = createHash("sha256").update(fakeImage).digest("hex");
const status = (exitCode = 0, stdout = "") => ({
	exitCode,
	stdout,
	stderr: "",
});

function writeFixture(file, contents, mode) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, contents, { mode });
}

function installFixture({
	version = "4.6.1",
	failOnEnable = false,
	assertExtension = true,
} = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-vicinae-"));
	temporaryHomes.push(home);
	const projectRoot = path.join(home, "repo");
	const configs = path.join(projectRoot, "configs");
	const config = path.join(home, "user config");
	const data = path.join(home, "user data");
	const main = path.join(home, ".config", "hypr", "hyprland.lua");
	const settings = path.join(config, "vicinae", "settings.json");
	const extension = path.join(data, "vicinae", "extensions", "haoshoku-ardia");
	const log = [];
	const records = [];
	for (const source of [
		"vicinae",
		"omarchy/haoshoku",
		"omarchy/hooks",
		"omarchy/themed",
	]) {
		fs.cpSync(path.join(root, "configs", source), path.join(configs, source), {
			recursive: true,
		});
	}
	const fixtureBundle = path.join(configs, "vicinae", "ardia");
	// This fixture remains independent of the production Ardia bundle.
	fs.rmSync(fixtureBundle, { force: true, recursive: true });
	writeFixture(
		path.join(fixtureBundle, "package.json"),
		'{"name":"haoshoku-ardia","commands":[{"name":"tabs"}]}',
	);
	writeFixture(path.join(fixtureBundle, "tabs.js"), "export default 1");
	writeFixture(
		path.join(fixtureBundle, "assets", "metadata.json"),
		'{"icon":"tabs"}',
	);
	writeFixture(main, stockMain, 0o640);

	const runCommandImpl = async (argv, { cwd, env }) => {
		records.push(argv);
		if (argv[0] === "omarchy") return status(0, version);
		if (argv[0] === "curl") {
			fs.writeFileSync(argv[argv.indexOf("--output") + 1], fakeImage);
			return status();
		}
		if (argv[1] === "--appimage-extract") {
			writeFixture(
				path.join(cwd, "squashfs-root", "usr", "bin", "vicinae"),
				"fixture CLI",
				0o755,
			);
			return status();
		}
		if (argv[1] === "version") return status(0, "Vicinae 0.31.2");
		if (argv[0] === "bash") return status();
		if (argv[0] === "timeout") return status(argv[1] === "2" ? 1 : 0);
		if (argv[0] === "systemctl") {
			if (argv[2] === "show-environment") {
				return status(
					0,
					JSON.stringify({
						HOME: home,
						XDG_CONFIG_HOME: config,
						XDG_DATA_HOME: data,
						WAYLAND_DISPLAY: "wayland-test",
					}),
				);
			}
			if (argv[2] === "enable") {
				expect(env.HOME).toBe(home);
				const preferences = JSON.parse(fs.readFileSync(settings));
				expect(preferences.telemetry.system_info).toBe(false);
				expect(preferences.input_server.enabled).toBe(false);
				expect(preferences.providers.clipboard.preferences.monitoring).toBe(
					false,
				);
				expect(preferences.providers.files.preferences).toEqual({
					autoIndexing: false,
					indexingPaths: [],
				});
				expect(preferences.global_shortcuts.toggle).toBe("");
				expect(preferences.favicon_service).toBe("none");

				expect(preferences.launcher_window.layer_shell.layer).toBe("overlay");
				if (assertExtension) {
					expect(
						fs.readFileSync(path.join(extension, "tabs.js"), "utf8"),
					).toContain("export");
					expect(
						fs.readFileSync(
							path.join(extension, "assets", "metadata.json"),
							"utf8",
						),
					).toContain("tabs");
				}
				return status(failOnEnable ? 1 : 0);
			}
			return status(
				argv[2] === "is-active" && argv[3] === "vicinae.service" ? 3 : 0,
			);
		}
		throw new Error(`Unexpected fixture command: ${argv.join(" ")}`);
	};

	const run = (options = {}) =>
		configureOmarchyLauncher({
			home,
			machine: "test-desktop",
			architecture: "x64",
			deviceType: "pc",
			projectRoot,
			env: { XDG_CONFIG_HOME: config, XDG_DATA_HOME: data },
			runCommandImpl,
			logImpl: { warning: (message) => log.push(message), success: noop },
			assetDigest: fakeDigest,
			...options,
		});
	return { config, data, home, main, settings, log, records, run };
}

afterEach(() => {
	for (const home of temporaryHomes.splice(0)) {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

describe("Vicinae launcher installer", () => {
	it("stages the checked-in Ardia bundle as shipped", async () => {
		const fixture = installFixture({ assertExtension: false });
		expect(await fixture.run({ projectRoot: root })).toEqual({
			status: "applied",
		});
		const source = path.join(root, "configs", "vicinae", "ardia");
		const target = path.join(
			fixture.data,
			"vicinae",
			"extensions",
			"haoshoku-ardia",
		);
		const files = fs.readdirSync(source).sort();
		expect(fs.readdirSync(target).sort()).toEqual(files);
		for (const file of files) {
			expect(fs.readFileSync(path.join(target, file))).toEqual(
				fs.readFileSync(path.join(source, file)),
			);
		}
	});

	it("installs before rebinding and preserves user edits on rerun", async () => {
		const fixture = installFixture();
		expect(await fixture.run()).toEqual({ status: "applied" });
		const cli = path.join(fixture.home, ".local", "bin", "vicinae");
		expect(fs.readlinkSync(cli)).toEndWith("/0.31.2/usr/bin/vicinae");
		expect(
			fs.readFileSync(
				path.join(fixture.config, "systemd", "user", "vicinae.service"),
				"utf8",
			),
		).toContain('ExecStart="%h/.local/bin/vicinae" server\n');
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(
			`${stockMain}require("hypr.haoshoku.launcher")\n`,
		);
		expect(fs.readFileSync(`${fixture.main}.bak`, "utf8")).toBe(stockMain);
		expect(fs.statSync(fixture.main).mode & 0o777).toBe(0o640);

		const shortcut = path.join(
			fixture.data,
			"applications",
			"haoshoku-vicinae-haoshoku.desktop",
		);
		expect(fs.readFileSync(shortcut, "utf8")).toContain(
			"Exec=xdg-open https://github.com/axatbhardwaj/Haoshoku",
		);
		expect(
			fs.readFileSync(
				path.join(
					fixture.data,
					"applications",
					"haoshoku-vicinae-linear.desktop",
				),
				"utf8",
			),
		).toContain("Exec=xdg-open https://linear.app/\n");
		expect(
			fs.readFileSync(
				path.join(
					fixture.data,
					"applications",
					"haoshoku-vicinae-ssh-iobox.desktop",
				),
				"utf8",
			),
		).toContain("Exec=xdg-terminal-exec ssh iobox");
		fs.appendFileSync(shortcut, "Comment=Personal setting\n");
		const settings = JSON.parse(fs.readFileSync(fixture.settings));
		expect(settings.font.normal.family).toBe("JetBrainsMono Nerd Font");
		settings.font.normal.family = "User font";
		fs.writeFileSync(fixture.settings, JSON.stringify(settings));
		fixture.records.length = 0;

		expect(await fixture.run()).toEqual({ status: "applied" });
		expect(fixture.records.some(([tool]) => tool === "curl")).toBe(false);
		expect(
			JSON.parse(fs.readFileSync(fixture.settings)).font.normal.family,
		).toBe("User font");
		expect(fs.readFileSync(shortcut, "utf8")).toEndWith(
			"Comment=Personal setting\n",
		);
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(
			`${stockMain}require("hypr.haoshoku.launcher")\n`,
		);
	});

	it("leaves stock binds and avoids executing a checksum mismatch", async () => {
		const fixture = installFixture();
		expect(await fixture.run({ assetDigest: "0".repeat(64) })).toMatchObject({
			status: "refused",
		});
		expect(fixture.log.join("\n")).toContain("checksum mismatch");
		expect(
			fixture.records.some(([, option]) => option === "--appimage-extract"),
		).toBe(false);
		expect(fs.existsSync(fixture.settings)).toBe(false);
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(stockMain);
	});

	it("keeps stock shortcuts when the Ardia bundle is missing", async () => {
		const fixture = installFixture({ assertExtension: false });
		fs.rmSync(path.join(fixture.home, "repo", "configs", "vicinae", "ardia"), {
			recursive: true,
		});
		expect(await fixture.run()).toMatchObject({ status: "refused" });
		expect(fixture.log.join("\n")).toContain("Ardia extension");
		expect(fixture.records.some(([tool]) => tool === "curl")).toBe(false);
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(stockMain);
	});

	it("refuses a missing command entry point before checking the service", async () => {
		const fixture = installFixture();
		const manifest = path.join(
			fixture.home,
			"repo",
			"configs",
			"vicinae",
			"ardia",
			"package.json",
		);
		fs.writeFileSync(
			manifest,
			JSON.stringify({ commands: [{ name: "tabs" }, { name: "bookmarks" }] }),
		);
		expect(await fixture.run()).toMatchObject({ status: "refused" });
		expect(fixture.log.join("\n")).toContain("bookmarks.js");
		expect(fixture.records).toEqual([["omarchy", "version"]]);
		expect(fs.existsSync(fixture.settings)).toBe(false);
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(stockMain);
	});

	it("keeps stock shortcuts when the service fails to start", async () => {
		const fixture = installFixture({ failOnEnable: true });
		expect(await fixture.run()).toMatchObject({ status: "refused" });
		expect(fs.readFileSync(fixture.main, "utf8")).toBe(stockMain);
	});

	it("leaves incompatible existing settings untouched before service startup", async () => {
		const fixture = installFixture();
		const personal = '{"telemetry":{"system_info":true},"somethingElse":true}';
		writeFixture(fixture.settings, personal);
		expect(await fixture.run()).toMatchObject({ status: "refused" });
		expect(fs.readFileSync(fixture.settings, "utf8")).toBe(personal);
		expect(
			fixture.records.some(
				([tool, , verb]) => tool === "curl" || verb === "enable",
			),
		).toBe(false);
	});

	it("skips a fleet worker even if its device type says desktop", async () => {
		const fixture = installFixture();
		expect(await fixture.run({ machine: "iobox" })).toEqual({
			status: "skipped",
		});
		expect(fixture.records).toEqual([]);
	});

	it("refuses Omarchy versions before 4.6 without checking the service", async () => {
		const fixture = installFixture({ version: "4.5.9" });
		expect(await fixture.run()).toMatchObject({ status: "refused" });
		expect(fixture.records).toEqual([["omarchy", "version"]]);
	});
});

it("falls back to the Omarchy root menu only if the Vicinae toggle fails", () => {
	const fixture = installFixture();
	const bin = path.join(fixture.home, ".local", "bin");
	const trace = path.join(fixture.home, "commands");
	writeFixture(
		path.join(bin, "vicinae"),
		'#!/bin/sh\necho "$*" >>"$TRACE"\nexit "$TOGGLE_RESULT"\n',
		0o755,
	);
	writeFixture(
		path.join(bin, "omarchy-menu"),
		'#!/bin/sh\necho "omarchy-menu $*" >>"$TRACE"\n',
		0o755,
	);
	const toggle = path.join(
		root,
		"configs",
		"vicinae",
		"haoshoku-vicinae-toggle",
	);
	for (const [result, expected] of [
		["0", "toggle\n"],
		["1", "toggle\nomarchy-menu toggle root\n"],
	]) {
		fs.writeFileSync(trace, "");
		const env = {
			...process.env,
			HOME: fixture.home,
			PATH: `${bin}:${process.env.PATH}`,
			TRACE: trace,
			TOGGLE_RESULT: result,
		};
		expect(Bun.spawnSync(["bash", toggle], { env }).exitCode).toBe(0);
		expect(fs.readFileSync(trace, "utf8")).toBe(expected);
	}
});

it("syncs rendered theme updates and preserves the last good palette", () => {
	const { home, data } = installFixture();
	const active = path.join(
		home,
		".local",
		"state",
		"omarchy",
		"current",
		"theme",
		"haoshoku-vicinae.toml",
	);
	const hook = path.join(
		root,
		"configs",
		"omarchy",
		"hooks",
		"theme-set.d",
		"haoshoku-vicinae-theme",
	);
	const destination = path.join(
		data,
		"vicinae",
		"themes",
		"haoshoku-omarchy.toml",
	);
	const env = { ...process.env, HOME: home, XDG_DATA_HOME: data };
	const render = (accent) =>
		`# Generated by Haoshoku from the active Omarchy palette.\n[colors.core]\naccent = "${accent}"\n`;

	for (const accent of ["#85d9ac", "#c5ffee", "#85d9ac"]) {
		writeFixture(active, render(accent));
		expect(Bun.spawnSync(["bash", hook, "theme-name"], { env }).exitCode).toBe(
			0,
		);
		expect(fs.readFileSync(destination, "utf8")).toBe(render(accent));
	}
	writeFixture(active, render("{{ missing }}"));
	expect(Bun.spawnSync(["bash", hook, "theme-name"], { env }).exitCode).toBe(1);
	expect(fs.readFileSync(destination, "utf8")).toBe(render("#85d9ac"));
});

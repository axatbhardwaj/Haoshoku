import { afterEach, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "../src/common/utils.js";
import { runCachyOSSetup } from "../src/os_scripts/cachyos.js";
import { configureOmarchyDictation } from "../src/helpers/configure_omarchy_dictation.js";

const homes = [];
afterEach(() => {
	for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true });
});

function fixture({
	installed = false,
	hostname = "io",
	deviceType = "pc",
	fail,
	plugins,
	serviceState = "loaded",
	serviceExitCode = 0,
} = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "dictation-"));
	homes.push(home);
	const hypr = path.join(home, ".config/hypr");
	fs.mkdirSync(hypr, { recursive: true });
	fs.writeFileSync(
		path.join(hypr, "hyprland.lua"),
		'require("hypr.bindings")\n',
	);
	fs.writeFileSync(
		path.join(hypr, "bindings.lua"),
		"-- personal F9 and unrelated bindings stay intact\n",
	);
	const commands = [];
	const run = async (command) => {
		commands.push(command);
		return command !== fail;
	};
	return {
		home,
		commands,
		options: {
			home,
			hostname,
			deviceType,
			env: {},
			commandExistsImpl: async (command) =>
				command !== "superwhisper" || installed,
			runCommandImpl: run,
			captureCommandImpl: async (command) => {
				commands.push(command);
				if (command === "omarchy version")
					return { exitCode: 0, stdout: "Omarchy 4.5.0\n" };
				if (command.startsWith("systemctl"))
					return { exitCode: serviceExitCode, stdout: `${serviceState}\n` };
				if (command === "omarchy plugin list --json")
					return {
						exitCode: 0,
						stdout:
							plugins ??
							JSON.stringify([
								{ id: "omarchy.menu", enabled: true },
								{ id: "io.github.nodrej.speech-orb", enabled: true },
							]),
					};
				return { exitCode: 0, stdout: "" };
			},
		},
	};
}

it("retires the old daemon and orb before installing the official background backend", async () => {
	const { options, commands } = fixture();
	await configureOmarchyDictation(options);
	const disable = commands.indexOf(
		"systemctl --user disable --now voxtype.service",
	);
	const orb = commands.indexOf(
		"omarchy plugin disable io.github.nodrej.speech-orb",
	);
	const install = commands.indexOf(
		"omarchy-install-dictation-superwhisper --background",
	);
	expect(disable).toBeGreaterThanOrEqual(0);
	expect(orb).toBeGreaterThan(disable);
	expect(install).toBeGreaterThan(orb);
	expect(commands).not.toContain(
		"systemctl --user try-restart voxtype.service",
	);
});

it("selects Cloud on rerun while preserving downloaded models and T3 voice", async () => {
	const { options, commands, home } = fixture({ installed: true });
	const preserved = [
		".config/superwhisper/settings.json",
		".local/share/superwhisper/models/custom.bin",
		".config/t3/voice.json",
	];
	for (const name of preserved) {
		fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
		fs.writeFileSync(path.join(home, name), `private user data: ${name}\n`);
	}
	await configureOmarchyDictation(options);
	commands.length = 0;
	await configureOmarchyDictation(options);
	expect(commands).toContain(
		"systemctl --user enable --now superwhisper.service",
	);
	expect(commands).toContain("superwhisper shortcuts set hold none");
	expect(commands).toContain("superwhisper models select cloud");
	expect(commands).toContain("omarchy-dictation-use superwhisper");
	expect(commands).not.toContain(
		"omarchy-install-dictation-superwhisper --background",
	);
	for (const name of preserved)
		expect(fs.readFileSync(path.join(home, name), "utf8")).toBe(
			`private user data: ${name}\n`,
		);
});

it("enables desktop dictation on iobook's laptop profile", async () => {
	const { options, commands } = fixture({
		hostname: "iobook",
		deviceType: "laptop",
	});
	await configureOmarchyDictation(options);
	expect(commands).toContain("superwhisper models select cloud");
	expect(commands).toContain(
		"omarchy-install-dictation-superwhisper --background",
	);
});

it.each([
	["iobox", "iobox"],
	["iosatellite", "iosatellite"],
	["axat-vps", "pc"],
	["io", "iobox"],
	["unknown", "laptop"],
])("retires speech on %s/%s without desktop installation or bindings", async (hostname, deviceType) => {
	const { options, commands, home } = fixture({ hostname, deviceType });
	await configureOmarchyDictation(options);
	expect(commands).toContain("systemctl --user disable --now voxtype.service");
	expect(commands).toContain(
		"omarchy plugin disable io.github.nodrej.speech-orb",
	);
	expect(commands.some((command) => /superwhisper|hyprctl/.test(command))).toBe(
		false,
	);
	expect(
		fs.readFileSync(path.join(home, ".config/hypr/hyprland.lua"), "utf8"),
	).toBe('require("hypr.bindings")\n');
});

it.each([
	"systemctl --user disable --now voxtype.service",
	"omarchy plugin disable io.github.nodrej.speech-orb",
	"omarchy-install-dictation-superwhisper --background",
	"superwhisper models select cloud",
])("reports failure and stops migration when %s fails", async (fail) => {
	const { options, commands } = fixture({ fail });
	const result = await configureOmarchyDictation(options);
	expect(result.ok).toBe(false);
	expect(commands.at(-1)).toBe(fail);
});

it("refuses a bad plugin snapshot before installing another dictation backend", async () => {
	const { options, commands } = fixture({ plugins: "invalid json" });
	expect((await configureOmarchyDictation(options)).ok).toBe(false);
	expect(commands).not.toContain(
		"omarchy-install-dictation-superwhisper --background",
	);
});

const LEGACY_F9 =
	'  o.bind_hold("F9", "Start dictation (push-to-talk)", "omarchy-dictation start", "Stop dictation (push-to-talk)", "omarchy-dictation stop")';

function deployLegacyF9(home) {
	const hypr = path.join(home, ".config/hypr");
	fs.mkdirSync(path.join(hypr, "haoshoku"), { recursive: true });
	fs.writeFileSync(
		path.join(hypr, "haoshoku/dictation.lua"),
		'hl.unbind("F9")\n',
	);
	fs.appendFileSync(
		path.join(hypr, "hyprland.lua"),
		'require("hypr.haoshoku.dictation")\n',
	);
	fs.writeFileSync(
		path.join(hypr, "bindings.lua"),
		[
			"if o.dictation_installed and o.dictation_installed() then",
			'  o.rebind("SUPER + CTRL + X", "Toggle dictation", "omarchy-dictation toggle")',
			LEGACY_F9,
			"end",
			'o.bind_hold("F9", "Mine", "my-start", "Mine", "my-stop")',
			"",
		].join("\n"),
	);
	return hypr;
}

it("retires the F9 module, its require and Omarchy's legacy F9 hold with backups", async () => {
	const { options, commands, home } = fixture({ installed: true });
	const hypr = deployLegacyF9(home);
	const result = await configureOmarchyDictation({
		...options,
		env: { HYPRLAND_INSTANCE_SIGNATURE: "live" },
	});
	expect(result).toEqual({ ok: true, desktop: true });
	expect(fs.readFileSync(path.join(hypr, "hyprland.lua"), "utf8")).toBe(
		'require("hypr.bindings")\n',
	);
	expect(fs.existsSync(path.join(hypr, "haoshoku/dictation.lua"))).toBe(false);
	expect(fs.readFileSync(path.join(hypr, "bindings.lua"), "utf8")).toBe(
		[
			"if o.dictation_installed and o.dictation_installed() then",
			'  o.rebind("SUPER + CTRL + X", "Toggle dictation", "omarchy-dictation toggle")',
			"end",
			'o.bind_hold("F9", "Mine", "my-start", "Mine", "my-stop")',
			"",
		].join("\n"),
	);
	const backups = (dir, name) =>
		fs.readdirSync(dir).filter((file) => file.startsWith(`${name}.bak.`));
	expect(backups(hypr, "hyprland.lua")).toHaveLength(1);
	expect(backups(hypr, "bindings.lua")).toHaveLength(1);
	expect(backups(path.join(hypr, "haoshoku"), "dictation.lua")).toHaveLength(1);
	expect(commands.at(-1)).toBe("hyprctl reload");
});

it("leaves clean configs untouched and skips reload on rerun", async () => {
	const { options, commands, home } = fixture({ installed: true });
	const env = { HYPRLAND_INSTANCE_SIGNATURE: "live" };
	await configureOmarchyDictation({ ...options, env });
	expect(commands).not.toContain("hyprctl reload");
	const hypr = path.join(home, ".config/hypr");
	expect(fs.readdirSync(hypr).sort()).toEqual(["bindings.lua", "hyprland.lua"]);
	expect(fs.readFileSync(path.join(hypr, "bindings.lua"), "utf8")).toBe(
		"-- personal F9 and unrelated bindings stay intact\n",
	);
});

it("does not retire F9 wiring on engineering workers", async () => {
	const { options, home } = fixture({ hostname: "iobox", deviceType: "iobox" });
	const hypr = deployLegacyF9(home);
	await configureOmarchyDictation(options);
	expect(fs.readFileSync(path.join(hypr, "bindings.lua"), "utf8")).toContain(
		LEGACY_F9,
	);
});

it.each([
	"masked",
	"not-found",
])("continues desktop migration with an already-retired %s Voxtype unit", async (serviceState) => {
	const { options, commands, home } = fixture({ serviceState });
	expect(await configureOmarchyDictation(options)).toEqual({
		ok: true,
		desktop: true,
	});
	expect(commands).toContain(
		"omarchy-install-dictation-superwhisper --background",
	);
	expect(commands).toContain("omarchy-dictation-use superwhisper");
	expect(
		commands.filter((command) => command.includes("voxtype.service")),
	).toEqual([
		"systemctl --user show voxtype.service --property=LoadState --value",
	]);
	expect(
		fs.readFileSync(path.join(home, ".config/hypr/hyprland.lua"), "utf8"),
	).toBe('require("hypr.bindings")\n');
});

it.each([
	["error", 0],
	["bad-setting", 0],
	["unknown", 0],
	["", 0],
	["", 1],
])("refuses ambiguous Voxtype state %j (exit %s) before any mutation", async (serviceState, serviceExitCode) => {
	const { options, commands, home } = fixture({
		serviceState,
		serviceExitCode,
	});
	expect(await configureOmarchyDictation(options)).toEqual({
		ok: false,
		message: "Could not determine voxtype.service state; retirement deferred.",
	});
	expect(commands).toEqual([
		"systemctl --user show voxtype.service --property=LoadState --value",
	]);
	expect(
		fs.readFileSync(path.join(home, ".config/hypr/hyprland.lua"), "utf8"),
	).toBe('require("hypr.bindings")\n');
});

it("reports a retirement failure once while completing worker setup", async () => {
	const { options } = fixture({ serviceState: "error" });
	const warnings = [];
	let stopped = false;
	const originalWarning = log.warning;
	log.warning = (message) => warnings.push(message);
	const noop = async () => {};
	try {
		const result = await runCachyOSSetup({
			readDeviceTypeImpl: () => "iobox",
			promptDeviceTypeImpl: noop,
			startSudoSessionImpl: async () => () => {
				stopped = true;
			},
			commandExistsImpl: async () => false,
			prepareArchPackageManagerImpl: async () => true,
			ensureRustToolchainImpl: noop,
			ensureAurHelperImpl: async () => "paru",
			installDevToolsImpl: noop,
			installSystemPackagesImpl: noop,
			installFlatpakAppsImpl: noop,
			configureUserAppsImpl: noop,
			configureTailscaleT3Impl: async () => true,
			configureFleetSshImpl: async () => true,
			configureBraveOriginFlagsImpl: async () => {},
			configureBraveManagedPoliciesImpl: noop,
			configureOmarchyWorkspacesImpl: noop,
			configureOmarchyPluginsImpl: noop,
			configureOmarchyDictationImpl: ({ deviceType }) =>
				configureOmarchyDictation({ ...options, deviceType }),
			configureKdeConnectCommandsImpl: noop,
			configureOmarchyBarImpl: noop,
			configureOmazedImpl: noop,
			configureOmarchyAppearanceImpl: noop,
		});
		expect(result).toBe(true);
		expect(stopped).toBe(true);
		expect(warnings).toEqual([
			"Could not determine voxtype.service state; retirement deferred.",
		]);
	} finally {
		log.warning = originalWarning;
	}
});

it("gives omarchy commands the system OMARCHY_PATH and keeps plain env elsewhere", async () => {
	const { options } = fixture();
	const env = { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" };
	const omarchyEnv = { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" };
	const calls = [];
	const record = (impl) => async (command, commandOptions) => {
		calls.push([command, commandOptions.env]);
		return impl(command, commandOptions);
	};
	const result = await configureOmarchyDictation({
		...options,
		env,
		runCommandImpl: record(options.runCommandImpl),
		captureCommandImpl: record(options.captureCommandImpl),
	});

	expect(result).toEqual({ ok: true, desktop: true });
	expect(calls).toEqual([
		["systemctl --user show voxtype.service --property=LoadState --value", env],
		["systemctl --user disable --now voxtype.service", env],
		["omarchy plugin list --json", omarchyEnv],
		["omarchy plugin disable io.github.nodrej.speech-orb", omarchyEnv],
		["omarchy version", omarchyEnv],
		["omarchy-install-dictation-superwhisper --background", omarchyEnv],
		["systemctl --user enable --now superwhisper.service", env],
		["superwhisper shortcuts set hold none", env],
		["superwhisper models select cloud", env],
		["omarchy-dictation-use superwhisper", omarchyEnv],
	]);
	expect(env.OMARCHY_PATH).toBe("/live/shim");
});

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promptDeviceType } from "../src/common/device_type.js";
import { log, promptUser } from "../src/common/utils.js";
import {
	configureUserApps,
	runCachyOSSetup,
} from "../src/os_scripts/cachyos.js";

const temporaryHomes = [];

afterEach(() => {
	for (const home of temporaryHomes.splice(0)) {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

function makeHome() {
	const home = fs.mkdtempSync(
		path.join(os.tmpdir(), "haoshoku-default-reachability-"),
	);
	temporaryHomes.push(home);
	return home;
}

function deployModeFeaturesFromCli() {
	const cliPath = path.resolve(import.meta.dir, "..", "haoshoku.js");
	const source = fs.readFileSync(cliPath, "utf8");
	const optionUsages = [
		...source.matchAll(/\.option\(\s*"(--[a-z0-9-]+(?:\s+[^" ]+)?)"\s*,/g),
	].map(([, usage]) => usage);
	// Update and migration modes are not independent deploy capabilities on a
	// default setup path. This guard does not execute those state-specific
	// branches, so exclude them instead of claiming default-path coverage.
	const excludedNonDefaultModes = new Set([
		// Log sharing is explicit and must never upload during default setup.
		"--share-log",
		// Server provisioning requires an explicit public origin and is opt-in.
		"--server-executor",
		// Full Omarchy setup sets icons through --omarchy-appearance; this flag
		// takes an explicit theme override outside the default setup path.
		"--icon-theme",
		// The workspaces deploy ensures the gaming autostart defaults. These
		// flags only create or override that preference outside the default
		// setup path.
		"--gaming",
		"--gaming-steam-autostart",
		"--gaming-omakade-autostart",
		// The split-lock sudoers rule is installed only after the opt-in gaming
		// prompt, never on an unattended default run.
		"--gaming-split-lock",
		"--axstack-check",
		"--3-4-migrate",
		// Discord theming follows the Omarchy appearance checkout only when
		// explicitly requested; normal setup leaves Vesktop/Vencord untouched.
		"--discord-theme",
		// The doctor is a read-only diagnostic; setup never runs it.
		"--omarchy-doctor",
		// Only restore a preinstalled launcher on explicit request.
		"--vicinae",
	]);

	return optionUsages
		.map((usage) => usage.split(/\s+/)[0])
		.filter(
			(flag) =>
				flag !== "--os" &&
				flag !== "--device-type" &&
				// Modifies --ardia only; full setup always allows its refresh.
				flag !== "--allow-db-refresh" &&
				!excludedNonDefaultModes.has(flag) &&
				!flag.endsWith("-backup") &&
				!flag.endsWith("-list"),
		)
		.map((flag) => ({
			flag,
			feature: flag
				.slice(2)
				.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
		}));
}

// These are deliberate product boundaries, not gaps to hide from the guard.
// Arch/Omarchy omits the retired background integrations and headless services.
// Debian Server is headless: audio, MIME/browser scripts, and Omarchy display
// configuration are desktop-only and intentionally remain on the Arch path.
const DELIBERATE_OMISSIONS = {
	arch: new Map([
		[
			"--worktree-cleanup",
			"Arch/Omarchy setup no longer enables automatic worktree deletion.",
		],
		[
			"--server-t3-code",
			"Arch installs the desktop package instead of the Debian headless service.",
		],
		[
			"--server-hermes-relay",
			"Hermes relay transport is enabled only on an explicitly configured Debian server.",
		],
	]),
	"debian-server": new Map([
		["--fleet-ssh", "Fleet SSH provisioning runs only on Arch fleet hosts."],
		[
			"--tailscale-t3",
			"Arch provisioning; Debian uses --server-t3-code with preconfigured Tailscale.",
		],
		["--audio", "WirePlumber routing depends on desktop device profiles."],
		["--mimeapps", "Default-app routing is a desktop-session concern."],
		["--ardia", "axat-vps is excluded from browser installation."],
		["--scripts", "The managed user scripts are desktop app launchers."],
		["--workspaces", "Hyprland workspaces do not exist on a headless server."],
		[
			"--kde-connect-commands",
			"KDE Connect display commands require an Omarchy desktop session.",
		],
		[
			"--omarchy-plugins",
			"Omarchy plugins require the Omarchy desktop environment.",
		],
		[
			"--omarchy-bar",
			"The Omarchy bar requires the Omarchy desktop environment.",
		],
		[
			"--omarchy-appearance",
			"Omarchy appearance requires the Omarchy desktop environment.",
		],
		[
			"--brave-managed-policies",
			"Brave/Omarchy theming is not installed on the server path.",
		],
	]),
};

function runIsolated(script, marker) {
	const home = makeHome();
	const child = Bun.spawnSync([process.execPath, "--eval", script], {
		env: {
			...process.env,
			HOME: home,
			TMPDIR: home,
			USER: "haoshoku-test",
		},
		stderr: "pipe",
		stdin: "ignore",
		stdout: "pipe",
	});
	const output = `${new TextDecoder().decode(child.stdout)}\n${new TextDecoder().decode(child.stderr)}`;
	expect(child.exitCode, output).toBe(0);
	const encoded = output.match(new RegExp(`${marker}=(.*)`))?.[1];
	expect(encoded, output).toBeDefined();
	return JSON.parse(encoded);
}

function runArchDefaultPath({ isOmarchy = true, gitAnswer = true } = {}) {
	const modulePath = path.resolve(
		import.meta.dir,
		"..",
		"src",
		"os_scripts",
		"cachyos.js",
	);
	return runIsolated(
		`
			import { mock } from "bun:test";
			const calls = [];
			mock.module(${JSON.stringify(path.resolve(import.meta.dir, "..", "src/helpers/configure_executor_server.js"))}, () => ({ configureExecutorServer: async () => { calls.push("serverExecutor"); return true; } }));
			const prompts = [];
			mock.module(${JSON.stringify(path.resolve(import.meta.dir, "..", "src/helpers/configure_vicinae.js"))}, () => ({ configureVicinae: () => calls.push("vicinae") }));
			const record = (feature, result) => async () => {
				calls.push(feature);
				return result;
			};
			mock.module(${JSON.stringify(path.resolve(import.meta.dir, "..", "src/helpers/configure_git.js"))}, () => ({
				configureGit: record("git"),
			}));
			const utilsPath = ${JSON.stringify(path.resolve(import.meta.dir, "..", "src/common/utils.js"))};
			const utils = await import(utilsPath);
			mock.module(utilsPath, () => ({
				...utils,
				promptUser: async (message, initial) => {
					prompts.push({ message, initial });
					return ${gitAnswer};
				},
			}));
			const {
				configureBrowserIntegration,
				configureUserApps,
				installSystemPackages,
				runCachyOSSetup,
			} = await import(${JSON.stringify(modulePath)});
			await runCachyOSSetup({
				configureFleetSshImpl: record("fleetSsh", true),
				configureTailscaleT3Impl: record("tailscaleT3", true),
				readDeviceTypeImpl: () => "pc",
				promptDeviceTypeImpl: record("deviceType"),
				startSudoSessionImpl: record("sudoSession", () => calls.push("sudoStop")),
				prepareArchPackageManagerImpl: record("packageManager", true),
				ensureRustToolchainImpl: record("rust"),
				ensureAurHelperImpl: record("aur", "paru"),
				installDevToolsImpl: record("devTools"),
				commandExistsImpl: async (command) => command === "omarchy" && ${isOmarchy},
				installSystemPackagesImpl: async (aurHelper, isOmarchy, options) => {
					// Run the real package step so its Ardia repo call is observed.
					calls.push("systemPackages");
					await installSystemPackages(aurHelper, isOmarchy, {
						...options,
						configureArdiaRepoImpl: record("ardia", { ok: true }),
						readFileImpl: () => "",
						installArchPackageBatchImpl: async () => ({ failed: [], missing: [], invalid: [] }),
						getInstalledPackagesImpl: async () => new Set(["ttf-jetbrains-mono-nerd"]),
						runCommandImpl: async () => true,
						promptUserImpl: async () => false,
					});
				},
				installFlatpakAppsImpl: record("flatpaks"),
				configureUserAppsImpl: (options) => configureUserApps({
        syncWorktreeCleanupImpl: async () => {},
					...options,
					promptUserImpl: undefined,
					commandExistsImpl: async () => false,
					configureGitImpl: undefined,
					configureBrowserIntegrationImpl: () => configureBrowserIntegration({
						configureChromiumProfilesImpl: record("chromiumProfiles"),
						configureDarklineImpl: record("darkline", { ok: true }),
						configureMimeappsImpl: record("mimeapps"),
						configureArdiaSettingsImpl: record("ardiaSettings"),
						installUserScriptsImpl: record("scripts"),
						commandExistsImpl: record("browserProbe", false),
					}),
					configureAudioImpl: record("audio"),
					configureBashImpl: record("bash"),
					configureFastfetchImpl: record("fastfetch"),
					configureGhosttyImpl: record("ghostty"),
					runCommandImpl: record("uosc", true),
					enableServicesImpl: record("services"),
					configureClaudeImpl: record("claude"),
					installGhStackImpl: record("ghStack"),
					configureCodexImpl: record("codex"),
					configureAxstackImpl: record("axstack", { ok: true }),
				}),
				configureBraveOriginFlagsImpl: async () => {},
				configureBraveManagedPoliciesImpl: record("braveManagedPolicies", true),
				configureOmarchyWorkspacesImpl: record("workspaces"),
				configureOmarchyPluginsImpl: record("omarchyPlugins"),
				configureOmarchyDictationImpl: async () => {},
				configureKdeConnectCommandsImpl: record("kdeConnectCommands"),
				configureOmarchyBarImpl: record("omarchyBar"),
				configureOmazedImpl: record("omazed"),
				configureOmarchyAppearanceImpl: record("omarchyAppearance"),
			});
			console.log("DEFAULT_CALLS=" + JSON.stringify({ calls, prompts }));
		`,
		"DEFAULT_CALLS",
	);
}

function runDebianDefaultPath() {
	const modulePath = path.resolve(
		import.meta.dir,
		"..",
		"src",
		"os_scripts",
		"debian_server.js",
	);
	const utilsPath = path.resolve(
		import.meta.dir,
		"..",
		"src",
		"common",
		"utils.js",
	);
	const uiPath = path.resolve(import.meta.dir, "..", "src", "common", "ui.js");
	const helperPath = (file) =>
		path.resolve(import.meta.dir, "..", "src", "helpers", file);
	return runIsolated(
		`
			import { mock } from "bun:test";
				const calls = [];
			mock.module(${JSON.stringify(path.resolve(import.meta.dir, "..", "src/helpers/configure_executor_server.js"))}, () => ({ configureExecutorServer: async () => { calls.push("serverExecutor"); return true; } }));
			mock.module(${JSON.stringify(path.resolve(import.meta.dir, "..", "src/helpers/configure_vicinae.js"))}, () => ({ configureVicinae: () => calls.push("vicinae") }));
			const record = (feature, result) => async () => {
				calls.push(feature);
				return result;
			};
			mock.module(${JSON.stringify(utilsPath)}, () => ({
				commandExists: async () => false,
				log: { dim() {}, error() {}, info() {}, success() {}, warning() {} },
				promptUser: async () => true,
				runCommand: async () => true,
				safeCopyFile() {},
			}));
			mock.module(${JSON.stringify(uiPath)}, () => ({
				withSpinner: async (_message, action) => action(),
			}));
			mock.module(${JSON.stringify(helperPath("configure_tailnet_firewall.js"))}, () => ({ setupFirewall: async () => ({ ok: true }) }));
			mock.module(${JSON.stringify(helperPath("configure_git.js"))}, () => ({
				configureGit: record("git"),
			}));
			mock.module(${JSON.stringify(helperPath("configure_claude.js"))}, () => ({
				configureClaude: record("claude"),
			}));
			mock.module(${JSON.stringify(helperPath("configure_gh_stack.js"))}, () => ({ installGhStack: record("ghStack") }));
			mock.module(${JSON.stringify(helperPath("configure_worktree_cleanup.js"))}, () => ({
				syncWorktreeCleanup: record("worktreeCleanup"),
			}));
			mock.module(${JSON.stringify(helperPath("configure_codex.js"))}, () => ({
				configureCodex: record("codex"),
			}));
			mock.module(${JSON.stringify(helperPath("configure_axstack.js"))}, () => ({
				configureAxstack: record("axstack", { ok: true }),
			}));
			mock.module(${JSON.stringify(helperPath("configure_hermes_relay.js"))}, () => ({
				configureHermesRelay: record("serverHermesRelay", true),
			}));
			mock.module(${JSON.stringify(helperPath("configure_t3_code_server.js"))}, () => ({
				configureT3CodeServer: record("serverT3Code", true),
			}));
			const { runDebianServerSetup } = await import(${JSON.stringify(modulePath)});
			await runDebianServerSetup({ configureDarklineImpl: record("darkline", { ok: true }) });
			console.log("DEFAULT_CALLS=" + JSON.stringify(calls));
		`,
		"DEFAULT_CALLS",
	);
}

const deployModeFeatures = deployModeFeaturesFromCli();
const defaultCallsByPath = new Map();
let archDefaultResult;

function missingDefaultPaths({ flag, feature }) {
	return [...defaultCallsByPath]
		.filter(([pathName]) => !DELIBERATE_OMISSIONS[pathName].has(flag))
		.filter(([, calls]) => !calls.has(feature))
		.map(([pathName]) => pathName);
}

function defaultSetupOverrides({
	isOmarchy,
	promptDeviceTypeImpl,
	configureUserAppsImpl = async () => {},
}) {
	return {
		readDeviceTypeImpl: () => "pc",
		configureFleetSshImpl: async () => true,
		configureTailscaleT3Impl: async () => true,
		startSudoSessionImpl: async () => () => {},
		prepareArchPackageManagerImpl: async () => true,
		ensureRustToolchainImpl: async () => {},
		ensureAurHelperImpl: async () => "paru",
		installDevToolsImpl: async () => {},
		commandExistsImpl: async (command) => {
			expect(command).toBe("omarchy");
			return isOmarchy;
		},
		installSystemPackagesImpl: async () => {},
		installFlatpakAppsImpl: async () => {},
		promptDeviceTypeImpl,
		configureUserAppsImpl,
		configureBraveOriginFlagsImpl: async () => {},
		configureBraveManagedPoliciesImpl: async () => true,
		configureOmarchyWorkspacesImpl: async () => {},
		configureOmarchyPluginsImpl: async () => {},
		configureOmarchyDictationImpl: async () => {},
		configureKdeConnectCommandsImpl: async () => {},
		configureOmarchyBarImpl: async () => {},
		configureOmazedImpl: async () => {},
		configureOmarchyAppearanceImpl: async () => {},
	};
}

function userAppDoubles(overrides = {}) {
	return {
		syncWorktreeCleanupImpl: async () => {},
		promptUserImpl: async () => false,
		commandExistsImpl: async () => false,
		configureGitImpl: async () => {},
		configureBrowserIntegrationImpl: async () => {},
		configureAudioImpl: async () => {},
		configureBashImpl: () => {},
		configureFastfetchImpl: async () => {},
		configureGhosttyImpl: async () => {},
		runCommandImpl: async () => true,
		enableServicesImpl: async () => {},
		configureClaudeImpl: async () => {},
		installGhStackImpl: async () => {},
		configureCodexImpl: async () => {},
		configureAxstackImpl: async () => ({ ok: true }),
		...overrides,
	};
}

describe("default-run reachability", () => {
	beforeAll(() => {
		archDefaultResult = runArchDefaultPath();
		defaultCallsByPath.set("arch", new Set(archDefaultResult.calls));
		defaultCallsByPath.set("debian-server", new Set(runDebianDefaultPath()));
	});

	it.each([
		"arch",
		"debian-server",
	])("keeps Executor and Vicinae opt-in on %s", (pathName) => {
		expect(defaultCallsByPath.get(pathName).has("serverExecutor")).toBe(false);
		expect(defaultCallsByPath.get(pathName).has("vicinae")).toBe(false);
	});

	it.each([
		"arch",
		"debian-server",
	])("installs both developer CLIs on %s", (pathName) => {
		for (const name of ["claude", "codex"])
			expect(defaultCallsByPath.get(pathName).has(name)).toBe(true);
	});

	it("leaves git configuration to Omarchy without a prompt or helper call", () => {
		expect({
			gitCalls: archDefaultResult.calls.filter((call) => call === "git").length,
			prompts: archDefaultResult.prompts,
		}).toEqual({ gitCalls: 0, prompts: [] });
		expect(defaultCallsByPath.get("arch").has("prWatch")).toBe(false);
	});

	it.each([
		true,
		false,
	])("offers git configuration on non-Omarchy Arch (answer=%s)", (gitAnswer) => {
		const result = runArchDefaultPath({ isOmarchy: false, gitAnswer });
		expect({
			gitCalls: result.calls.filter((call) => call === "git").length,
			prompts: result.prompts,
		}).toEqual({
			gitCalls: gitAnswer ? 1 : 0,
			prompts: [{ message: "Configure git?", initial: true }],
		});
		expect(result.calls).not.toContain("prWatch");
		expect(result.calls).not.toContain("omarchyAppearance");
	});

	it.each([
		"arch",
		"debian-server",
	])("omits retired Paseo profile sync on the %s default path", (pathName) => {
		expect(defaultCallsByPath.get(pathName).has("paseoProfiles")).toBe(false);
	});

	for (const deployFeature of deployModeFeatures) {
		it(`invokes ${deployFeature.flag} on every applicable default path`, () => {
			expect(missingDefaultPaths(deployFeature)).toEqual([]);
		});
	}

	for (const isOmarchy of [true, false]) {
		it(`automatically detects device type when Omarchy is ${isOmarchy}`, async () => {
			const home = makeHome();
			const configPath = path.join(home, ".haoshoku.json");
			let deviceTypeCalls = 0;
			let interactivePromptCalls = 0;

			await runCachyOSSetup(
				defaultSetupOverrides({
					isOmarchy,
					promptDeviceTypeImpl: async () => {
						deviceTypeCalls += 1;
						return promptDeviceType({
							hostname: "unknown",
							configPath,
							detectDeviceTypeImpl: () => "laptop",
							isTTY: true,
							promptFn: async () => {
								interactivePromptCalls += 1;
								return { device: "laptop" };
							},
						});
					},
				}),
			);

			expect(deviceTypeCalls).toBe(1);
			expect(interactivePromptCalls).toBe(0);
			expect(JSON.parse(fs.readFileSync(configPath, "utf8")).deviceType).toBe(
				"laptop",
			);
		});
	}

	it("completes unattended setup with explicit defaults and no persisted fallback", async () => {
		const home = makeHome();
		const configPath = path.join(home, ".haoshoku.json");
		const events = [];
		const warnings = [];
		let interactivePromptCalls = 0;
		const originalWarning = log.warning;
		log.warning = (message) => warnings.push(message);

		const nonInteractivePrompt = (message, initial) =>
			promptUser(message, initial, {
				isTTY: false,
				promptFn: async () => {
					interactivePromptCalls += 1;
					throw new Error("interactive prompt must not run");
				},
			});
		const record = (name, result) => async () => {
			events.push(name);
			return result;
		};

		try {
			await expect(
				runCachyOSSetup(
					defaultSetupOverrides({
						isOmarchy: false,
						promptDeviceTypeImpl: () =>
							promptDeviceType({
								hostname: "unknown",
								configPath,
								detectDeviceTypeImpl: () => null,
								isTTY: false,
								promptFn: async () => {
									interactivePromptCalls += 1;
									throw new Error("device prompt must not run");
								},
							}),
						configureUserAppsImpl: ({ isOmarchy }) =>
							configureUserApps(
								userAppDoubles({
									isOmarchy,
									promptUserImpl: nonInteractivePrompt,
									configureGitImpl: record("git"),
									installGhStackImpl: record("gh-stack"),
								}),
							),
					}),
				),
			).resolves.toBe(true);
		} finally {
			log.warning = originalWarning;
		}

		expect(interactivePromptCalls).toBe(0);
		expect(fs.existsSync(configPath)).toBe(false);
		expect(events).toEqual(["gh-stack"]);
		expect(warnings.join("\n")).toContain(
			"returning deviceType pc without saving it",
		);
		expect(warnings.join("\n")).toContain(
			"full setup routing reads persisted config independently",
		);
		expect(warnings.join("\n")).not.toContain("gh-stack");
		expect(warnings.join("\n")).not.toContain("Enable PR watch helper?");
	});
});

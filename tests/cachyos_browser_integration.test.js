import { describe, expect, it, spyOn } from "bun:test";

import { log } from "../src/common/utils.js";

import {
	configureBrowserIntegration,
	configureUserApps,
} from "../src/os_scripts/cachyos.js";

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

describe("CachyOS browser integration", () => {
	// Mutation caught: activating MIME defaults before the installed wrapper
	// exists can leave the desktop handler pointing at a missing command.
	it("seeds profiles and installs scripts before deploying MIME handlers", async () => {
		const calls = [];
		const record = (name, result) => async () => {
			calls.push(name);
			return result;
		};

		await configureBrowserIntegration({
			configureChromiumProfilesImpl: record("profiles"),
			configureDarklineImpl: record("darkline", { ok: true }),
			configureMimeappsImpl: record("mimeapps"),
			installUserScriptsImpl: record("scripts"),
			configureArdiaSettingsImpl: record("ardia"),
			commandExistsImpl: record("probe"),
		});

		// Desktops keep Brave Flux, so they never probe for a browser.
		expect(calls).toEqual([
			"profiles",
			"scripts",
			"darkline",
			"mimeapps",
			"ardia",
		]);
	});

	// Mutation caught: routing a worker with no runnable browser switches its
	// working default to a haoshoku-browser launcher that exits 127.
	it.each([
		["ardia", ["ardia"], ["probe:ardia", "darkline", "mimeapps", "ardia"]],
		[
			"only brave-origin",
			["brave-origin"],
			["probe:ardia", "probe:brave-origin", "darkline", "mimeapps", "ardia"],
		],
		[
			"neither browser",
			[],
			["probe:ardia", "probe:brave-origin", "darkline", "mimeapps:pdf-only"],
		],
	])("routes a worker with %s only when a browser is runnable", async (_, runnable, expected) => {
		const calls = [];
		const warnings = [];
		const record = (name, result) => async () => {
			calls.push(name);
			return result;
		};
		const warning = spyOn(log, "warning").mockImplementation((message) =>
			warnings.push(message),
		);
		try {
			await configureBrowserIntegration({
				deviceType: "iosatellite",
				configureChromiumProfilesImpl: record("profiles"),
				configureDarklineImpl: record("darkline", { ok: true }),
				configureMimeappsImpl: async ({ pdfOnly } = {}) => {
					calls.push(pdfOnly ? "mimeapps:pdf-only" : "mimeapps");
				},
				installUserScriptsImpl: async () => {},
				configureArdiaSettingsImpl: record("ardia"),
				commandExistsImpl: async (command) => {
					calls.push(`probe:${command}`);
					return runnable.includes(command);
				},
			});
		} finally {
			warning.mockRestore();
		}

		expect(calls).toEqual(expected);
		expect(warnings).toEqual(
			runnable.length
				? []
				: [expect.stringContaining("kept the existing browser default")],
		);
	});

	// Mutation caught: a throwing Ardia setting must not abort app setup.
	it("warns and continues when the Ardia link setting throws", async () => {
		const warnings = [];
		const warning = spyOn(log, "warning").mockImplementation((message) =>
			warnings.push(message),
		);
		try {
			await configureBrowserIntegration({
				configureChromiumProfilesImpl: async () => {},
				configureDarklineImpl: async () => ({ ok: true }),
				configureMimeappsImpl: async () => {},
				installUserScriptsImpl: async () => {},
				configureArdiaSettingsImpl: async () => {
					throw new Error("boom");
				},
				commandExistsImpl: async () => true,
			});
		} finally {
			warning.mockRestore();
		}

		expect(warnings).toEqual([
			"Ardia link setting failed (boom). Retry: haoshoku --mimeapps",
		]);
	});

	it.each([
		"offline",
		"fetch threw",
	])("continues MIME setup when Darkline is %s", async (reason) => {
		const warnings = spyOn(log, "warning").mockImplementation(() => {});
		const calls = [];
		try {
			await configureBrowserIntegration({
				configureChromiumProfilesImpl: async () => {},
				installUserScriptsImpl: async () => {},
				configureDarklineImpl: async () => {
					if (reason === "fetch threw") throw new Error(reason);
					return { ok: false, reason };
				},
				configureMimeappsImpl: async () => calls.push("mimeapps"),
				configureArdiaSettingsImpl: async () => calls.push("ardia"),
				commandExistsImpl: async () => true,
			});
			expect(warnings).toHaveBeenCalledWith(
				expect.stringContaining(`Darkline installation failed (${reason})`),
			);
			expect(calls).toEqual(["mimeapps", "ardia"]);
		} finally {
			warnings.mockRestore();
		}
	});

	it("runs browser integration from the CachyOS user-app setup", async () => {
		const calls = [];
		const record = (name) => async () => calls.push(name);

		await configureUserApps(
			userAppDoubles({
				promptUserImpl: async () => false,
				configureBrowserIntegrationImpl: record("browser-integration"),
				configureAudioImpl: record("audio"),
				configureBashImpl: () => calls.push("bash"),
				configureFastfetchImpl: record("fastfetch"),
				runCommandImpl: record("uosc"),
				enableServicesImpl: record("services"),
				configureClaudeImpl: record("claude"),
				configureCodexImpl: record("codex"),
				configureAxstackImpl: async () => ({ ok: true }),
			}),
		);

		expect(calls.slice(0, 2)).toEqual(["browser-integration", "audio"]);
	});
});

describe("device-aware user apps", () => {
	it.each([
		"iobox",
		"iosatellite",
		"pc",
		"laptop",
	])("keeps harnesses and scripts while routing desktop work for %s", async (deviceType) => {
		const calls = [];
		const record = (name, result) => async () => {
			calls.push(name);
			return result;
		};
		// Exercise the default service helper with injected command and prompt dependencies.
		const result = await configureUserApps({
			syncWorktreeCleanupImpl: async () => {},
			isOmarchy: true,
			deviceType,
			configureGitImpl: record("git"),
			promptUserImpl: async (message) => {
				calls.push(message);
				return true;
			},
			commandExistsImpl: async () => false,
			enableServicesImpl: undefined,
			configureBrowserIntegrationImpl: (options) =>
				configureBrowserIntegration({
					...options,
					configureChromiumProfilesImpl: record("profiles"),
					installUserScriptsImpl: record("scripts"),
					configureDarklineImpl: record("darkline", { ok: true }),
					configureMimeappsImpl: record("mimeapps"),
					configureArdiaSettingsImpl: record("ardia"),
					commandExistsImpl: async (command) => command === "ardia",
				}),
			configureAudioImpl: record("audio"),
			configureBashImpl: record("bash"),
			configureFastfetchImpl: record("fastfetch"),
			configureGhosttyImpl: record("ghostty"),
			runCommandImpl: record("command"),
			configureClaudeImpl: record("claude", { ok: true }),
			installGhStackImpl: record("gh-stack"),
			configureCodexImpl: record("codex", { ok: true }),
			configureAxstackImpl: record("axstack", { ok: true }),
		});
		expect(result).toEqual({ claude: { ok: true }, codex: { ok: true } });
		expect(calls).toEqual([
			// Mutation caught: workers need Ardia routing but not Brave Flux.
			...(["iobox", "iosatellite"].includes(deviceType)
				? ["scripts", "darkline", "mimeapps", "ardia"]
				: ["profiles", "scripts", "darkline", "mimeapps", "ardia", "audio"]),
			"bash",
			"fastfetch",
			"ghostty",
			...(["iobox", "iosatellite"].includes(deviceType)
				? []
				: ["command", "Enable Bluetooth?", "command"]),
			"claude",
			"gh-stack",
			"codex",
			"axstack",
		]);
	});
});

import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	OMARCHY_PATH,
	omarchyEnv,
	runOmarchy,
} from "../src/common/omarchy_command.js";
import { configureOmarchyAppearance } from "../src/helpers/configure_omarchy_appearance.js";
import { prepareArchPackageManager } from "../src/os_scripts/cachyos.js";
import { installGamingPackages } from "../src/os_scripts/cachyos/packages.js";

const stream = (text) => new Response(text).body;

describe("omarchyEnv", () => {
	it("forces the system OMARCHY_PATH while preserving the caller env", () => {
		const env = { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" };
		expect(OMARCHY_PATH).toBe("/usr/share/omarchy");
		expect(omarchyEnv(env)).toEqual({
			SENTINEL: "kept",
			OMARCHY_PATH: "/usr/share/omarchy",
		});
		expect(env.OMARCHY_PATH).toBe("/live/shim");
	});
});

describe("runOmarchy", () => {
	it("spawns argv directly with the Omarchy env and returns exit code and output", async () => {
		const calls = [];
		const argv = ["omarchy", "icons", "set", "$HOME; rm -rf *"];
		const result = await runOmarchy(argv, {
			env: { SENTINEL: "kept" },
			cwd: "/tmp",
			spawnImpl: (spawnArgv, options) => {
				calls.push([spawnArgv, options]);
				return {
					stdout: stream("out\n"),
					stderr: stream("err\n"),
					exited: Promise.resolve(3),
				};
			},
		});

		expect(result).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" });
		expect(calls).toEqual([
			[
				argv,
				{
					env: { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" },
					cwd: "/tmp",
					stdout: "pipe",
					stderr: "pipe",
				},
			],
		]);
	});

	it("does not expand shell syntax when running a real process", async () => {
		const result = await runOmarchy(
			["/bin/echo", "$OMARCHY_PATH", "*", "$(id)"],
			{ env: { PATH: "/usr/bin:/bin" } },
		);
		expect(result).toEqual({
			exitCode: 0,
			stdout: "$OMARCHY_PATH * $(id)\n",
			stderr: "",
		});
	});

	it("returns exit code 127 instead of throwing when the executable is missing", async () => {
		const run = runOmarchy(["omarchy-haoshoku-missing", "version"], {
			env: { PATH: "/usr/bin:/bin" },
		});
		await expect(run).resolves.toEqual({
			exitCode: 127,
			stdout: "",
			stderr: expect.stringContaining("omarchy-haoshoku-missing"),
		});
	});

	it("exposes OMARCHY_PATH to the child process", async () => {
		const result = await runOmarchy(["/usr/bin/env"], {
			env: { PATH: "/usr/bin:/bin" },
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("OMARCHY_PATH=/usr/share/omarchy\n");
	});
});

describe("Omarchy callers use the system OMARCHY_PATH", () => {
	const CALLER_ENV = { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" };
	const OMARCHY_ENV = { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" };
	const recorder =
		(calls, result = true) =>
		async (command, options) => {
			calls.push([command, options?.env]);
			return result;
		};

	it("runs the Omarchy updater with the system path and plain pacman otherwise", async () => {
		const calls = [];
		await prepareArchPackageManager({
			isOmarchy: true,
			env: CALLER_ENV,
			runCommandImpl: recorder(calls),
		});
		expect(calls[0]).toEqual(["omarchy update -y", OMARCHY_ENV]);

		calls.length = 0;
		await prepareArchPackageManager({
			isOmarchy: false,
			env: CALLER_ENV,
			runCommandImpl: recorder(calls),
		});
		expect(calls[0]).toEqual(["sudo -n pacman -Syu --noconfirm", undefined]);
	});

	it("installs Omarchy GPU gaming libraries with the system path", async () => {
		const calls = [];
		await installGamingPackages({
			aurHelper: "yay",
			isOmarchy: true,
			env: CALLER_ENV,
			commandExistsImpl: async () => true,
			runCommandImpl: recorder(calls),
		});
		expect(calls.at(-1)).toEqual([
			"omarchy-install-gaming-gpu-lib32",
			OMARCHY_ENV,
		]);
	});

	it("applies the appearance theme, background and font with the system path", async () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-appearance-"));
		try {
			const calls = [];
			await configureOmarchyAppearance({
				manifest: {
					schemaVersion: 1,
					theme: {
						name: "elysian",
						repository:
							"https://github.com/axatbhardwaj/omarchy-elysian-theme.git",
						revision: "e7600f5e2bf248ee976059f9a11a13c4856f7138",
					},
					background: "bg.jpg",
					font: "JetBrainsMono Nerd Font",
				},
				home,
				env: CALLER_ENV,
				versionResult: { exitCode: 0, stdout: "Omarchy 4.6.0\n" },
				logImpl: {
					info() {},
					success() {},
					warning() {},
					error() {},
					dim() {},
				},
				runCommandImpl: async (argv, options = {}) => {
					calls.push([argv, options.env]);
					if (argv[0] === "git" && argv[1] === "clone") {
						const clone = argv.at(-1);
						fs.mkdirSync(path.join(clone, ".git"), { recursive: true });
						fs.mkdirSync(path.join(clone, "backgrounds"));
						fs.writeFileSync(path.join(clone, "backgrounds", "bg.jpg"), "x");
					}
					return { exitCode: 0, stdout: "", stderr: "" };
				},
			});
			const omarchyCalls = calls.filter(([argv]) => argv[0] === "omarchy");
			expect(omarchyCalls.map(([argv]) => argv.slice(0, 3).join(" "))).toEqual([
				"omarchy theme set",
				"omarchy theme bg",
				"omarchy font set",
			]);
			for (const [, env] of omarchyCalls)
				expect(env).toEqual({ ...OMARCHY_ENV, HOME: home });
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});
});

describe("static OMARCHY_PATH guard", () => {
	const SRC = path.resolve(import.meta.dir, "..", "src");
	// An omarchy* executable as argv[0], or as a command string with a binary or args.
	const OMARCHY_SPAWN =
		/\[\s*["'`]omarchy(?:-[\w-]+)?["'`]|["'`]omarchy(?:-[\w-]+(?:\s[^"'`]*)?|\s+[^"'`\s][^"'`]*)["'`]/;
	const stripComments = (text) =>
		text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
	const sources = fs
		.readdirSync(SRC, { recursive: true })
		.filter((file) => file.endsWith(".js"))
		.map((file) => ({
			file,
			code: stripComments(fs.readFileSync(path.join(SRC, file), "utf8")),
		}));

	it("finds the known Omarchy callers", () => {
		const callers = sources
			.filter(({ code }) => OMARCHY_SPAWN.test(code))
			.map(({ file }) => file);
		expect(callers).toEqual(
			expect.arrayContaining([
				"helpers/configure_omarchy_plugins.js",
				"helpers/configure_omarchy_dictation.js",
				"os_scripts/cachyos.js",
				"os_scripts/cachyos/packages.js",
			]),
		);
	});

	it("leaves no omarchy* spawn in src/ without the shared runner or omarchyEnv", () => {
		const unguarded = sources
			.filter(({ code }) => OMARCHY_SPAWN.test(code))
			.filter(({ code }) => !/\bomarchyEnv\(|\brunOmarchy\b/.test(code))
			.map(({ file }) => file);
		expect(unguarded).toEqual([]);
	});

	it("sets OMARCHY_PATH only in the shared runner", () => {
		const inline = sources
			.filter(({ file }) => file !== "common/omarchy_command.js")
			.filter(({ code }) => /OMARCHY_PATH\s*:/.test(code))
			.map(({ file }) => file);
		expect(inline).toEqual([]);
	});
});

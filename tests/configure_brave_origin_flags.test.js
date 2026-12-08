import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { log } from "../src/common/utils.js";
import { configureBraveOriginFlags } from "../src/helpers/configure_brave_origin_flags.js";

describe("configureBraveOriginFlags", () => {
	let root;
	let home;
	let systemFlagsFile;
	let userFlagsFile;
	let outputFile;
	let warnings;
	let warningSpy;

	const installed = async (command) => command === "brave-origin";

	function run(overrides = {}) {
		return configureBraveOriginFlags({
			home,
			systemFlagsFile,
			commandExistsImpl: installed,
			...overrides,
		});
	}

	function writeConfig(value) {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	}

	function output() {
		return fs.readFileSync(outputFile, "utf8");
	}

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-brave-flags-"));
		home = path.join(root, "home");
		fs.mkdirSync(home);
		systemFlagsFile = path.join(root, "usr-share", "chrome-flags.conf");
		userFlagsFile = path.join(
			home,
			".local",
			"share",
			"omarchy",
			"config",
			"chrome-flags.conf",
		);
		outputFile = path.join(home, ".config", "brave-origin-flags.conf");
		warnings = [];
		warningSpy = spyOn(log, "warning").mockImplementation((message) =>
			warnings.push(message),
		);
	});

	afterEach(() => {
		warningSpy.mockRestore();
		fs.rmSync(root, { recursive: true, force: true });
	});

	it("copies the system Omarchy chrome flags, skipping comments, blanks and duplicates", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(
			systemFlagsFile,
			"# Omarchy defaults\n\n  --ozone-platform=wayland  \n--no-first-run\n--ozone-platform=wayland\n",
		);

		const result = await run();

		expect(result).toEqual({ changed: true, skipped: false });
		expect(output()).toBe("--ozone-platform=wayland\n--no-first-run\n");
	});

	it("falls back to the per-user Omarchy chrome flags when the system file is absent", async () => {
		fs.mkdirSync(path.dirname(userFlagsFile), { recursive: true });
		fs.writeFileSync(userFlagsFile, "--password-store=basic\n");

		await run();

		expect(output()).toBe("--password-store=basic\n");
	});

	it("prefers the system file over the per-user file", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--from-system\n");
		fs.mkdirSync(path.dirname(userFlagsFile), { recursive: true });
		fs.writeFileSync(userFlagsFile, "--from-user\n");

		await run();

		expect(output()).toBe("--from-system\n");
	});

	it("uses the built-in Omarchy flag list when no stock file exists", async () => {
		await run();

		expect(output()).toBe(
			[
				"--ozone-platform=wayland",
				"--ozone-platform-hint=wayland",
				"--password-store=gnome-libsecret",
				"--enable-features=TouchpadOverscrollHistoryNavigation,OverlayScrollbar,AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,AcceleratedVideoEncoder",
				"--load-extension=/usr/share/omarchy/default/chromium/extensions/copy-url,/usr/share/omarchy/default/chromium/extensions/yt-dlp,/usr/share/omarchy/default/chromium/extensions/whatsapp-slim",
				"--no-default-browser-check",
				"--no-first-run",
				"",
			].join("\n"),
		);
	});

	it("appends extra flags that are not already present", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--a\n--b=1\n");
		writeConfig({ braveOriginFlags: { extra: ["--b=1", "--c", "--c"] } });

		await run();

		expect(output()).toBe("--a\n--b=1\n--c\n");
	});

	it("disables flags by exact line and by flag-name prefix", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(
			systemFlagsFile,
			"--ozone-platform=wayland\n--load-extension=/a,/b\n--password-store=gnome-libsecret\n--no-first-run\n",
		);
		writeConfig({
			braveOriginFlags: {
				disable: ["--load-extension", "--password-store=gnome-libsecret"],
				extra: ["--password-store=basic"],
			},
		});

		await run();

		expect(output()).toBe(
			"--ozone-platform=wayland\n--no-first-run\n--password-store=basic\n",
		);
	});

	it("does not prefix-match a disable entry that carries a value", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--ozone-platform=wayland\n");
		writeConfig({ braveOriginFlags: { disable: ["--ozone-platform=x11"] } });

		await run();

		expect(output()).toBe("--ozone-platform=wayland\n");
	});

	it.each([
		["malformed JSON", "{ not json"],
		["a non-object override", { braveOriginFlags: ["--a"] }],
		["an unknown key", { braveOriginFlags: { extras: ["--a"] } }],
		["a non-array list", { braveOriginFlags: { extra: "--a" } }],
		["a whitespace-only flag", { braveOriginFlags: { extra: ["  "] } }],
		["a multi-line flag", { braveOriginFlags: { disable: ["--a\n--b"] } }],
		["a non-string flag", { braveOriginFlags: { extra: [1] } }],
	])("warns and leaves an existing file untouched for %s", async (_label, config) => {
		fs.mkdirSync(path.dirname(outputFile), { recursive: true });
		fs.writeFileSync(outputFile, "--hand-written\n");
		writeConfig(config);

		const result = await run();

		expect(result).toEqual({ changed: false, skipped: true });
		expect(output()).toBe("--hand-written\n");
		expect(warnings).toHaveLength(1);
	});

	it("ignores a config without braveOriginFlags", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--a\n");
		writeConfig({ chromiumProfiles: [] });

		await run();

		expect(output()).toBe("--a\n");
		expect(warnings).toEqual([]);
	});

	it("does not rewrite the file when its content is unchanged", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--a\n");
		expect(await run()).toEqual({ changed: true, skipped: false });
		const past = new Date("2020-01-01T00:00:00Z");
		fs.utimesSync(outputFile, past, past);

		const result = await run();

		expect(result).toEqual({ changed: false, skipped: false });
		expect(fs.statSync(outputFile).mtime.getTime()).toBe(past.getTime());
	});

	it("warns and leaves a symlinked destination and its target untouched", async () => {
		const target = path.join(root, "other.conf");
		fs.writeFileSync(target, "precious\n");
		fs.mkdirSync(path.dirname(outputFile), { recursive: true });
		fs.symlinkSync(target, outputFile);

		const result = await run();

		expect(result).toEqual({ changed: false, skipped: true });
		expect(fs.readFileSync(target, "utf8")).toBe("precious\n");
		expect(fs.lstatSync(outputFile).isSymbolicLink()).toBe(true);
		expect(warnings).toHaveLength(1);
	});

	it("validates a supplied config snapshot instead of the current file", async () => {
		fs.mkdirSync(path.dirname(outputFile), { recursive: true });
		fs.writeFileSync(outputFile, "--hand-written\n");
		writeConfig({ deviceType: "pc" });

		const result = await run({ configText: "{ not json" });

		expect(result).toEqual({ changed: false, skipped: true });
		expect(output()).toBe("--hand-written\n");
		expect(warnings).toHaveLength(1);
	});

	it("treats a null config snapshot as no overrides", async () => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--a\n");
		writeConfig("{ not json");

		await run({ configText: null });

		expect(output()).toBe("--a\n");
		expect(warnings).toEqual([]);
	});

	it("warns and skips without throwing when ~/.haoshoku.json is unreadable", async () => {
		fs.mkdirSync(path.join(home, ".haoshoku.json"));
		fs.mkdirSync(path.dirname(outputFile), { recursive: true });
		fs.writeFileSync(outputFile, "--hand-written\n");

		const result = await run();

		expect(result).toEqual({ changed: false, skipped: true });
		expect(output()).toBe("--hand-written\n");
		expect(warnings).toHaveLength(1);
	});

	it("checks for Brave Origin before reading ~/.haoshoku.json", async () => {
		fs.mkdirSync(path.join(home, ".haoshoku.json"));

		const result = await run({ commandExistsImpl: async () => false });

		expect(result).toEqual({ changed: false, skipped: true });
		expect(fs.existsSync(outputFile)).toBe(false);
		expect(warnings).toEqual([]);
	});

	// Fail closed: only a genuinely absent ~/.haoshoku.json means "no overrides".
	const configPath = () => path.join(home, ".haoshoku.json");
	const failingFs = (method, code) => ({
		...fs,
		[method]: (file, ...rest) => {
			if (file === configPath()) {
				throw Object.assign(new Error(`${code}: injected`), { code });
			}
			return fs[method](file, ...rest);
		},
	});
	const injected = ["lstatSync", "readFileSync"].flatMap((method) =>
		["EACCES", "ELOOP", "EIO"].map((code) => [
			`${method} ${code}`,
			"skip",
			() => writeConfig({}),
			failingFs(method, code),
		]),
	);
	it.each([
		["a genuinely absent config", "--stock\n", () => {}],
		[
			"a readable symlink",
			"--stock\n--extra\n",
			() => {
				const target = path.join(root, "real.json");
				fs.writeFileSync(
					target,
					JSON.stringify({ braveOriginFlags: { extra: ["--extra"] } }),
				);
				fs.symlinkSync(target, configPath());
			},
		],
		[
			"a dangling symlink",
			"skip",
			() => fs.symlinkSync(path.join(root, "missing.json"), configPath()),
		],
		[
			"a symlink loop",
			"skip",
			() => fs.symlinkSync(configPath(), configPath()),
		],
		["an array root", "skip", () => writeConfig("[]")],
		["a null root", "skip", () => writeConfig("null")],
		["a number root", "skip", () => writeConfig("42")],
		["a string root", "skip", () => writeConfig('"x"')],
		...injected,
	])("config read for %s", async (_label, expected, arrange, fsImpl = fs) => {
		fs.mkdirSync(path.dirname(systemFlagsFile), { recursive: true });
		fs.writeFileSync(systemFlagsFile, "--stock\n");
		fs.mkdirSync(path.dirname(outputFile), { recursive: true });
		fs.writeFileSync(outputFile, "--hand-written\n");
		arrange();

		const result = await run({ fsImpl });

		if (expected === "skip") {
			expect(result).toEqual({ changed: false, skipped: true });
			expect(output()).toBe("--hand-written\n");
			expect(warnings).toHaveLength(1);
		} else {
			expect(result).toEqual({ changed: true, skipped: false });
			expect(output()).toBe(expected);
			expect(warnings).toEqual([]);
		}
	});

	it("does nothing when Brave Origin is not installed", async () => {
		const result = await run({ commandExistsImpl: async () => false });

		expect(result).toEqual({ changed: false, skipped: true });
		expect(fs.existsSync(outputFile)).toBe(false);
	});
});

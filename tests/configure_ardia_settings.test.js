import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { log } from "../src/common/utils.js";
import { configureArdiaSettings } from "../src/helpers/configure_ardia_settings.js";

describe("configureArdiaSettings", () => {
	let home;
	let ardiaDir;
	let configPath;
	let warnings;

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-ardia-"));
		ardiaDir = path.join(home, ".config", "ardia");
		configPath = path.join(ardiaDir, "config.json");
		warnings = spyOn(log, "warning").mockImplementation(() => {});
		spyOn(log, "success").mockImplementation(() => {});
	});

	afterEach(() => {
		fs.rmSync(home, { recursive: true, force: true });
		warnings.mockRestore();
		log.success.mockRestore();
	});

	const readConfig = () => JSON.parse(fs.readFileSync(configPath, "utf8"));
	const writeConfig = (content) => {
		fs.mkdirSync(ardiaDir, { recursive: true });
		fs.writeFileSync(configPath, content);
	};
	const leftoverTempFiles = () =>
		fs.readdirSync(ardiaDir).filter((name) => name.endsWith(".tmp"));

	it("creates config.json that opens links in main Ardia without a theme", () => {
		expect(configureArdiaSettings({ home })).toEqual({
			ok: true,
			changed: true,
			reason: "updated",
		});
		expect(readConfig()).toEqual({
			settings: { openLinksInLittleArdia: false },
		});
		expect(fs.readFileSync(configPath, "utf8")).not.toContain("theme");
		expect(leftoverTempFiles()).toEqual([]);
	});

	it("uses an explicit configHome instead of home", () => {
		const configHome = path.join(home, "xdg");
		configureArdiaSettings({ home, configHome });
		expect(
			JSON.parse(
				fs.readFileSync(path.join(configHome, "ardia", "config.json"), "utf8"),
			),
		).toEqual({ settings: { openLinksInLittleArdia: false } });
		expect(fs.existsSync(configPath)).toBe(false);
	});

	it("preserves existing top-level and settings keys", () => {
		writeConfig(
			JSON.stringify({
				theme: "user-picked",
				other: { nested: [1, 2] },
				settings: { openLinksInLittleArdia: true, sidebar: "left" },
			}),
		);
		expect(configureArdiaSettings({ home }).changed).toBe(true);
		expect(readConfig()).toEqual({
			theme: "user-picked",
			other: { nested: [1, 2] },
			settings: { openLinksInLittleArdia: false, sidebar: "left" },
		});
	});

	it("keeps the existing file mode when rewriting", () => {
		writeConfig("{}");
		fs.chmodSync(configPath, 0o600);
		configureArdiaSettings({ home });
		expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
	});

	it("leaves an already-correct file byte-identical", () => {
		const original = '{"settings":{"openLinksInLittleArdia":false}}';
		writeConfig(original);
		const before = fs.statSync(configPath).mtimeMs;
		expect(configureArdiaSettings({ home })).toEqual({
			ok: true,
			changed: false,
			reason: "unchanged",
		});
		expect(fs.readFileSync(configPath, "utf8")).toBe(original);
		expect(fs.statSync(configPath).mtimeMs).toBe(before);
	});

	it.each([
		["malformed JSON", "{not json"],
		["an array root", "[]"],
		["a null root", "null"],
		["a primitive root", "42"],
		["non-object settings", '{"settings":[]}'],
		["null settings", '{"settings":null}'],
	])("refuses %s without modifying the file", (_label, content) => {
		writeConfig(content);
		expect(configureArdiaSettings({ home })).toEqual({
			ok: false,
			changed: false,
			reason: "invalid-config",
		});
		expect(fs.readFileSync(configPath, "utf8")).toBe(content);
		expect(warnings).toHaveBeenCalled();
	});

	describe("unsafe targets", () => {
		const unsafe = { ok: false, changed: false, reason: "unsafe-target" };

		it("refuses a symlinked ardia directory", () => {
			const real = path.join(home, "elsewhere");
			fs.mkdirSync(real);
			fs.mkdirSync(path.dirname(ardiaDir), { recursive: true });
			fs.symlinkSync(real, ardiaDir);
			expect(configureArdiaSettings({ home })).toEqual(unsafe);
			expect(fs.readdirSync(real)).toEqual([]);
		});

		it("refuses a dangling ardia symlink", () => {
			fs.mkdirSync(path.dirname(ardiaDir), { recursive: true });
			fs.symlinkSync(path.join(home, "missing"), ardiaDir);
			expect(configureArdiaSettings({ home })).toEqual(unsafe);
			expect(fs.existsSync(path.join(home, "missing"))).toBe(false);
		});

		it("refuses an ardia path that is not a directory", () => {
			fs.mkdirSync(path.dirname(ardiaDir), { recursive: true });
			fs.writeFileSync(ardiaDir, "file");
			expect(configureArdiaSettings({ home })).toEqual(unsafe);
			expect(fs.readFileSync(ardiaDir, "utf8")).toBe("file");
		});

		it("refuses a symlinked config.json", () => {
			const target = path.join(home, "target.json");
			fs.writeFileSync(target, "{}");
			fs.mkdirSync(ardiaDir, { recursive: true });
			fs.symlinkSync(target, configPath);
			expect(configureArdiaSettings({ home })).toEqual(unsafe);
			expect(fs.readFileSync(target, "utf8")).toBe("{}");
		});

		it("refuses a config.json that is not a regular file", () => {
			fs.mkdirSync(configPath, { recursive: true });
			expect(configureArdiaSettings({ home })).toEqual(unsafe);
			expect(fs.statSync(configPath).isDirectory()).toBe(true);
		});
	});

	it("removes the temp file and rethrows the original write error", () => {
		const failure = new Error("rename failed");
		const fsImpl = {
			...fs,
			renameSync: () => {
				throw failure;
			},
		};
		expect(() => configureArdiaSettings({ home, fsImpl })).toThrow(failure);
		expect(leftoverTempFiles()).toEqual([]);
		expect(fs.existsSync(configPath)).toBe(false);
	});
});

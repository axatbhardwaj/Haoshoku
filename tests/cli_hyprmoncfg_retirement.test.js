import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MODE_FLAGS } from "../src/common/cli_utils.js";

const projectRoot = path.resolve(import.meta.dir, "..");
const cli = path.join(projectRoot, "haoshoku.js");
const homes = [];
const retiredFlags = ["--monitors", "--hyprmoncfg-backup"];

afterEach(() => {
	for (const home of homes.splice(0)) {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

function listFiles(directory) {
	return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(directory, entry.name);
		return entry.isDirectory() ? listFiles(file) : [file];
	});
}

// Mock every helper the CLI imports so a regressed flag records a marker
// instead of reaching a real helper, run log, prompt or child process.
function run(args) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-hyprmoncfg-"));
	homes.push(home);
	const imports = [
		...fs
			.readFileSync(cli, "utf8")
			.matchAll(/import\s*\{([^}]+)\}\s*from\s*"(\.\/src\/[^"]+)"/g),
	].map(([, names, file]) => ({
		file: path.resolve(projectRoot, file),
		names: names
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean),
	}));
	const script = `
		import { mock, spyOn } from "bun:test";
		import childProcess from "node:child_process";
		const called = (name) => () => {
			console.error("SIDE_EFFECT=" + name);
			return { ok: true, path: null, finish() {} };
		};
		for (const { file, names } of ${JSON.stringify(imports)}) {
			mock.module(file, () => Object.fromEntries(names.map((name) => [
				name,
				name === "log" ? { dim() {}, error() {}, info() {}, success() {}, warning() {} }
				: name === "getBanner" ? () => ""
				: name === "findActiveModeFlags" ? () => []
				: called(name),
			])));
		}
		mock.module("prompts", () => ({ default: called("prompts") }));
		for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
			spyOn(childProcess, name).mockImplementation(() => {
				called("child_process." + name)();
				throw new Error("Unexpected process call");
			});
		}
		process.argv = [process.execPath, ${JSON.stringify(cli)}, ...${JSON.stringify(args)}];
		await import(${JSON.stringify(cli)});
	`;
	const child = Bun.spawnSync([process.execPath, "--eval", script], {
		env: { ...process.env, HOME: home, TMPDIR: home, XDG_STATE_HOME: home },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		home,
		code: child.exitCode,
		stdout: child.stdout.toString(),
		output: `${child.stdout.toString()}\n${child.stderr.toString()}`,
	};
}

describe("retired hyprmoncfg CLI flags", () => {
	const forms = retiredFlags.flatMap((flag) => [
		[flag, [flag]],
		[flag, [`${flag}=true`]],
		[flag, ["--os", "arch", flag]],
		[flag, ["--help", flag]],
	]);
	it.each(
		forms,
	)("exits 2 before the run log for %s (%j)", (flag, args) => {
		const result = run(args);
		expect(result.code, result.output).toBe(2);
		expect(result.output).toContain(`${flag} has been retired from Haoshoku`);
		expect(result.output).toContain("omarchy-hyprland-monitor");
		expect(result.output).not.toContain("SIDE_EFFECT=");
		expect(fs.readdirSync(result.home)).toEqual([]);
	});

	it("omits both retired flags from help", () => {
		const result = run(["--help"]);
		expect(result.code, result.output).toBe(0);
		for (const flag of retiredFlags) expect(result.stdout).not.toContain(flag);
	});

	it("drops both retired flags from the mutually exclusive mode set", () => {
		expect(MODE_FLAGS).not.toContain("monitors");
		expect(MODE_FLAGS).not.toContain("hyprmoncfgBackup");
	});
});

describe("hyprmoncfg retirement static guard", () => {
	it("leaves no configure_hyprmoncfg import or helper in the CLI or src", () => {
		const sources = [cli, ...listFiles(path.join(projectRoot, "src"))].filter(
			(file) => file.endsWith(".js"),
		);
		const importers = sources.filter((file) =>
			fs.readFileSync(file, "utf8").includes("configure_hyprmoncfg"),
		);
		expect(importers.map((file) => path.relative(projectRoot, file))).toEqual(
			[],
		);
		for (const retired of [
			"src/helpers/configure_hyprmoncfg.js",
			"configs/hyprmoncfg",
			"tests/configure_hyprmoncfg.test.js",
		])
			expect(fs.existsSync(path.join(projectRoot, retired)), retired).toBe(
				false,
			);
	});

	it("drops crmne.hyprmoncfg from the declared plugin manifest", () => {
		const manifest = JSON.parse(
			fs.readFileSync(
				path.join(projectRoot, "common", "omarchy-plugins.json"),
				"utf8",
			),
		);
		expect(manifest.map((plugin) => plugin.id)).not.toContain(
			"crmne.hyprmoncfg",
		);
	});
});

import { expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const decoder = new TextDecoder();
const PROJECT_ROOT = path.resolve(import.meta.dir, "..");
const CLI_PATH = path.join(PROJECT_ROOT, "haoshoku.js");
const CLI_UTILS_PATH = path.join(PROJECT_ROOT, "src", "common", "cli_utils.js");
const ARCH_SETUP_PATH = path.join(
	PROJECT_ROOT,
	"src",
	"os_scripts",
	"cachyos.js",
);

function runDefaultSetup() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-native-cli-"));
	const setupMocks = `
			mock.module("prompts", () => ({ default: async () => ({ value: true }) }));
			mock.module(${JSON.stringify(CLI_UTILS_PATH)}, () => ({
				detectOS: () => "arch",
				findActiveModeFlags: () => [],
			}));
			mock.module(${JSON.stringify(ARCH_SETUP_PATH)}, () => ({
				runCachyOSSetup: async () => {
					calls.push("setup");
					return true;
				},
			}));
			Object.defineProperty(process.stdin, "isTTY", { value: true });
		`;
	const script = `
		import { mock } from "bun:test";
		const calls = [];
		${setupMocks}
		process.argv = [process.execPath, ${JSON.stringify(CLI_PATH)}];
		await import(${JSON.stringify(CLI_PATH)});
		const expected = "setup";
		const deadline = Date.now() + 3000;
		while (!calls.includes(expected)) {
			if (Date.now() >= deadline) throw new Error("timed out waiting for " + expected);
			await Bun.sleep(10);
		}
		await Bun.sleep(450);
		console.log("NATIVE_CALLS=" + JSON.stringify(calls));
	`;

	try {
		const child = Bun.spawnSync(
			["timeout", "5", process.execPath, "--eval", script],
			{
				env: { ...process.env, HOME: home, TMPDIR: home },
				stderr: "pipe",
				stdin: "ignore",
				stdout: "pipe",
			},
		);
		const output = `${decoder.decode(child.stdout)}\n${decoder.decode(child.stderr)}`;
		expect(child.exitCode, output).toBe(0);
		const encoded = output.match(/NATIVE_CALLS=(.*)/)?.[1];
		expect(encoded, output).toBeDefined();
		return JSON.parse(encoded);
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
}

it("does not add external skills implicitly after a full setup", () => {
	expect(runDefaultSetup()).toEqual(["setup"]);
});

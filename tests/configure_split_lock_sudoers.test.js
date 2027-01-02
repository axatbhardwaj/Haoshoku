import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	configureSplitLockSudoers,
	SPLIT_LOCK_SUDOERS_FILE,
	splitLockSudoersRule,
} from "../src/helpers/configure_split_lock_sudoers.js";

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

function makeTempDir() {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-split-lock-"));
	temporaryDirectories.push(tmpDir);
	return tmpDir;
}

function makeEnvironment(results = []) {
	const tmpDir = makeTempDir();
	const commands = [];
	const commandOptions = [];
	const localStages = [];
	const runCommandImpl = async (command, options) => {
		commands.push(command);
		commandOptions.push(options);
		if (Array.isArray(command) && command.includes("install")) {
			const stage = command.at(-2);
			localStages.push({
				content: fs.readFileSync(stage, "utf8"),
				mode: fs.statSync(stage).mode & 0o777,
				directoryMode: fs.statSync(path.dirname(stage)).mode & 0o777,
			});
		}
		return results.length > 0 ? results.shift() : true;
	};
	return {
		tmpDir,
		commands,
		commandOptions,
		localStages,
		configure: (options) =>
			configureSplitLockSudoers({
				username: "xzat",
				tmpDir,
				runCommandImpl,
				...options,
			}),
	};
}

describe("splitLockSudoersRule", () => {
	it("grants exactly the two sysctl calls the launch wrapper makes", () => {
		expect(splitLockSudoersRule("xzat")).toContain(
			"xzat ALL=(root) NOPASSWD: /usr/bin/sysctl -q -w kernel.split_lock_mitigate=0, /usr/bin/sysctl -q -w kernel.split_lock_mitigate=1\n",
		);
	});

	it("rejects a username that could widen the rule", () => {
		expect(() => splitLockSudoersRule("ALL")).toThrow();
		expect(() => splitLockSudoersRule("xzat, root")).toThrow();
		expect(() => splitLockSudoersRule("")).toThrow();
	});
});

describe("configureSplitLockSudoers", () => {
	it("validates the root-staged rule before publishing it atomically", async () => {
		const env = makeEnvironment();
		expect(await env.configure()).toBe(true);

		expect(env.commands).toHaveLength(3);
		const [install, validate, publish] = env.commands;
		const [localStage, rootStage] = install.slice(-2);
		expect(localStage.startsWith(`${env.tmpDir}/haoshoku-sudoers-`)).toBe(true);
		expect(rootStage).toMatch(
			/^\/etc\/sudoers\.d\/\.haoshoku-split-lock\.new\.\d+\.[0-9a-f]+$/,
		);
		expect(install).toEqual([
			"sudo",
			"install",
			"-o",
			"root",
			"-g",
			"root",
			"-m",
			"0440",
			localStage,
			rootStage,
		]);
		expect(validate).toEqual(["sudo", "visudo", "-qcf", rootStage]);
		expect(env.commandOptions[1]).toMatchObject({
			stdout: "ignore",
			stderr: "ignore",
		});
		expect(publish).toEqual([
			"sudo",
			"mv",
			"-fT",
			rootStage,
			SPLIT_LOCK_SUDOERS_FILE,
		]);
		expect(env.localStages).toEqual([
			{
				content: splitLockSudoersRule("xzat"),
				mode: 0o600,
				directoryMode: 0o700,
			},
		]);
		expect(fs.readdirSync(env.tmpDir)).toEqual([]);
	});

	it("cleans up both staging paths when validation fails", async () => {
		const env = makeEnvironment([true, false]);
		expect(await env.configure()).toBe(false);

		expect(env.commands).toHaveLength(3);
		const rootStage = env.commands[0].at(-1);
		expect(env.commands[1]).toEqual(["sudo", "visudo", "-qcf", rootStage]);
		expect(env.commands[2]).toEqual(["sudo", "rm", "-f", rootStage]);
		expect(fs.readdirSync(env.tmpDir)).toEqual([]);
	});

	it("stops before validation and publication when the copy fails", async () => {
		const env = makeEnvironment([false]);
		expect(await env.configure()).toBe(false);

		expect(env.commands[0].slice(0, 2)).toEqual(["sudo", "install"]);
		for (const command of env.commands.slice(1)) {
			expect(command).toEqual(["sudo", "rm", "-f", env.commands[0].at(-1)]);
		}
		expect(fs.readdirSync(env.tmpDir)).toEqual([]);
	});

	it("cleans up after a failed publish in non-interactive mode", async () => {
		const env = makeEnvironment([true, true, false]);
		expect(await env.configure({ nonInteractiveSudo: true })).toBe(false);

		expect(env.commands.map((command) => command.slice(0, 3))).toEqual([
			["sudo", "-n", "install"],
			["sudo", "-n", "visudo"],
			["sudo", "-n", "mv"],
			["sudo", "-n", "rm"],
		]);
		expect(env.commands[3]).toEqual([
			"sudo",
			"-n",
			"rm",
			"-f",
			env.commands[0].at(-1),
		]);
		expect(fs.readdirSync(env.tmpDir)).toEqual([]);
	});

	it("keeps validation output out of the terminal and run log", async () => {
		const tmpDir = makeTempDir();
		fs.writeFileSync(
			path.join(tmpDir, "sudo"),
			`#!/bin/sh
case "$1" in
  install|rm) exit 0 ;;
  visudo)
    echo "validation stdout marker"
    echo "validation stderr marker" >&2
    exit 1 ;;
  *) exit 99 ;;
esac
`,
			{ mode: 0o700 },
		);
		const worker = `
			import { version } from "./package.json";
			import { configureSplitLockSudoers } from "./src/helpers/configure_split_lock_sudoers.js";
			import { startRunLog } from "./src/common/run_log.js";
			const run = startRunLog({ version });
			const result = await configureSplitLockSudoers({ username: "xzat", tmpDir: process.env.HOME });
			console.log(run.path);
			process.exitCode = result ? 1 : 0;
		`;
		const proc = Bun.spawn([process.execPath, "--eval", worker], {
			env: {
				...process.env,
				HOME: tmpDir,
				XDG_STATE_HOME: tmpDir,
				PATH: `${tmpDir}${path.delimiter}${process.env.PATH}`,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		expect(exitCode).toBe(0);
		const runLog = fs.readFileSync(stdout.trim().split("\n").at(-1), "utf8");
		expect(runLog).toContain("visudo");
		for (const output of [stdout, stderr, runLog]) {
			expect(output).not.toContain("validation stdout marker");
			expect(output).not.toContain("validation stderr marker");
		}
	});
});

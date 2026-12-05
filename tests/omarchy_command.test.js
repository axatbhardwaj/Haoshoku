import { describe, expect, it } from "bun:test";

import {
	OMARCHY_PATH,
	omarchyEnv,
	runOmarchy,
} from "../src/common/omarchy_command.js";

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

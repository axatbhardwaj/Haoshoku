import { afterEach, beforeEach, expect, it } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
let home;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(tmpdir(), "haoshoku-cli-darkline-"));
});

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function runDarkline({
	platform = "linux",
	os = "arch",
	result = { ok: true },
	args = [],
} = {}) {
	const script = `
		import { mock } from "bun:test";
		const calls = [];
		process.on("exit", () => console.log("DARKLINE_CALLS=" + JSON.stringify(calls)));
		Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
		const cliUtils = await import("./src/common/cli_utils.js");
		mock.module("./src/common/cli_utils.js", () => ({
			...cliUtils,
			detectOS: () => ${JSON.stringify(os)},
		}));
		const darkline = await import("./src/helpers/configure_darkline.js");
		mock.module("./src/helpers/configure_darkline.js", () => ({
			...darkline,
			configureDarkline: async (options) => {
				calls.push(options);
				return ${JSON.stringify(result)};
			},
			fixDarklineDesktopExec: () => {
				calls.push("repair");
				return { ok: true };
			},
		}));
		process.argv = [process.execPath, "haoshoku.js", "--darkline", ...${JSON.stringify(args)}];
		await import("./haoshoku.js");
	`;
	const child = Bun.spawnSync([process.execPath, "--eval", script], {
		cwd: root,
		env: {
			...process.env,
			HOME: home,
			XDG_STATE_HOME: path.join(home, "state"),
		},
	});
	const output = child.stdout.toString() + child.stderr.toString();
	return {
		exitCode: child.exitCode,
		output,
		calls: JSON.parse(output.match(/DARKLINE_CALLS=(.*)/)?.[1] ?? "null"),
	};
}

it.each([
	["arch", [{ cliOnly: false }, "repair"]],
	["debian-server", [{ cliOnly: true }]],
	[null, [{ cliOnly: false }, "repair"]],
])("runs the standalone Darkline mode for %s", (os, calls) => {
	const result = runDarkline({ os });
	expect(result.exitCode, result.output).toBe(0);
	expect(result.calls).toEqual(calls);
});

it("rejects non-Linux platforms before installation", () => {
	const result = runDarkline({ platform: "darwin" });
	expect(result.exitCode, result.output).toBe(2);
	expect(result.calls).toEqual([]);
});

it("exits one and reports the installer failure", () => {
	const result = runDarkline({
		result: { ok: false, reason: "invalid-signature" },
	});
	expect(result.exitCode, result.output).toBe(1);
	expect(result.output).toContain("invalid-signature");
	expect(result.calls).toEqual([{ cliOnly: false }]);
});

it("rejects a second mode before installation", () => {
	const result = runDarkline({ args: ["--mimeapps"] });
	expect(result.exitCode, result.output).toBe(2);
	expect(result.output).toContain("mutually exclusive");
	expect(result.calls).toEqual([]);
});

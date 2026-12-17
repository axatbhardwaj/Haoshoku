import { afterEach, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const homes = [];
function newHome() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "harness-"));
	homes.push(home);
	return home;
}
afterEach(() => {
	for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true });
});

const flags = [
	"--claude",
	"--claude-backup",
	"--claude-update",
	"--codex",
	"--codex-backup",
	"--executor-clients",
	"--executor-targets",
];
const cli = [process.execPath, path.resolve(import.meta.dir, "../haoshoku.js")];
it.each(flags)("refuses %s before logging or parsing values", (flag) => {
	for (const args of [
		[flag],
		["--os", "arch", flag, "--audio"],
		["--server-executor=bad", `${flag}=private-value`],
		["--help", "--", flag],
	]) {
		const home = newHome();
		const result = Bun.spawnSync([...cli, ...args], {
			env: {
				HOME: home,
				TMPDIR: home,
				PATH: home,
				BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
				XDG_STATE_HOME: home,
			},
			stdin: "ignore",
		});
		const output = result.stderr.toString();
		expect(result.exitCode, output).toBe(2);
		expect(output).toContain(flag);
		expect(output).toContain(
			flag.startsWith("--executor-") ? "t3_mcp_server_update" : "Axstack",
		);
		expect(output + result.stdout).not.toContain("private-value");
		expect(fs.readdirSync(home)).toEqual([]);
	}
});

it("refuses a complete client command before validating the endpoint", () => {
	const home = newHome();
	const result = Bun.spawnSync(
		[
			...cli,
			"--executor-clients",
			"https://private.example/mcp",
			"--executor-targets",
			"t3,hermes",
		],
		{
			env: {
				HOME: home,
				TMPDIR: home,
				PATH: home,
				BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
			},
		},
	);
	expect(result.exitCode).toBe(2);
	expect(result.stderr.toString()).toContain("native MCP registration");
	expect(result.stderr.toString()).not.toContain("private.example");
	expect(fs.readdirSync(home)).toEqual([]);
});

it("omits retired flags from help", () => {
	const help = Bun.spawnSync([...cli, "--help"]);
	expect(help.exitCode).toBe(0);
	for (const flag of flags) expect(help.stdout.toString()).not.toContain(flag);
});

for (const name of ["claude", "codex"]) {
	it(`${name} installs, skips on repeat and reports command failure`, () => {
		const home = newHome();
		const bin = newHome();
		const dir = path.join(home, `.${name}`);
		fs.mkdirSync(dir);
		const leaf = name === "claude" ? ".gitignore" : "config.toml";
		const file = path.join(dir, leaf);
		fs.writeFileSync(file, "# personal\n");
		const before = fs.statSync(file, { bigint: true });
		const script = `
			import * as installer from "./src/helpers/configure_${name}.js";
			const result = await installer.configure${name === "claude" ? "Claude" : "Codex"}();
			console.log(JSON.stringify(result));
		`;
		const binary = path.join(bin, name);
		const calls = path.join(bin, "calls");
		fs.symlinkSync("/bin/bash", path.join(bin, "bash"));
		fs.writeFileSync(
			path.join(bin, name === "claude" ? "curl" : "bun"),
			'#!/bin/sh\necho "$@" >> "$PATH/calls"\nexit "$STATUS"\n',
			{ mode: 0o700 },
		);
		for (const [status, reason] of [
			[1, "install command failed"],
			[0, "installed"],
			[0, "already installed"],
		]) {
			if (reason === "already installed")
				fs.writeFileSync(binary, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
			const child = Bun.spawnSync([process.execPath, "--eval", script], {
				env: {
					HOME: home,
					TMPDIR: home,
					PATH: bin,
					STATUS: String(status),
					BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
				},
			});
			expect(child.exitCode, child.stderr.toString()).toBe(0);
			expect(child.stdout.toString()).toContain(
				JSON.stringify({ ok: !status, reason }),
			);
			expect(fs.statSync(file, { bigint: true }).ctimeNs).toBe(before.ctimeNs);
			expect(fs.readdirSync(dir)).toEqual([leaf]);
		}
		const args =
			name === "claude"
				? "-fsSL https://claude.ai/install.sh"
				: "install -g @openai/codex";
		expect(fs.readFileSync(calls, "utf8")).toBe(`${args}\n${args}\n`);
	});
}

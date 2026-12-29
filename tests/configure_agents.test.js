import { expect, test } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MODE_FLAGS } from "../src/common/cli_utils.js";

const root = path.resolve(import.meta.dir, "..");
const instructions = [
	".claude/CLAUDE.md",
	".codex/AGENTS.md",
	".codex/AGENTS.override.md",
	".config/opencode/AGENTS.md",
	".gemini/GEMINI.md",
	"alternate/CLAUDE.md",
	"alternate/AGENTS.md",
	"configs/agent-profile/PROFILE.md",
];

// Redirect even a regressed reverse backup into a disposable bundle. Block
// default setup independently of the exit status or the CLI's mode parser.
function probe(args, mode = "retired") {
	const home = fs.mkdtempSync(path.join(tmpdir(), "markdown-"));
	try {
		const files = instructions.map((name) => path.join(home, name));
		for (const file of files) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, "fixture\n");
		}
		for (const name of ["claude", "codex"])
			fs.mkdirSync(path.join(home, "configs", name));
		const alias = path.join(home, "alias");
		fs.linkSync(files[0], alias);
		fs.unlinkSync(files[3]);
		fs.symlinkSync(alias, files[3]);
		const events = path.join(home, "events");
		fs.writeFileSync(events, "");
		const preload = path.join(home, "guard.js");
		fs.writeFileSync(
			preload,
			`
			import { mock } from "bun:test";
			import fs from "node:fs";
			const record = event => fs.appendFileSync(${JSON.stringify(events)}, event + "\\n");
			mock.module(${JSON.stringify(path.join(root, "src/common/paths.js"))}, () => ({ PROJECT_ROOT: process.env.HOME }));
			for (const [file, name] of [["cachyos", "runCachyOSSetup"], ["debian_server", "runDebianServerSetup"]]) {
				mock.module(${JSON.stringify(path.join(root, "src/os_scripts"))} + "/" + file + ".js", () => ({ [name]: () => record("setup") }));
			}
			const protectedFiles = new Set(${JSON.stringify([...files, alias])});
			for (const method of ["readFileSync", "writeFileSync", "copyFileSync", "renameSync", "unlinkSync"]) {
				const original = fs[method];
				fs[method] = (...args) => {
					if (args.some(arg => protectedFiles.has(arg))) record(method);
					return original(...args);
				};
			}
		`,
		);
		const before = () => fs.readdirSync(home, { recursive: true }).sort();
		const names = before();
		const stats = () =>
			[...files, alias].map((file) => {
				const stat = fs.lstatSync(file, { bigint: true });
				return [stat.ino, stat.ctimeNs, stat.mode];
			});
		const initial = stats();
		const result = Bun.spawnSync(
			[
				process.execPath,
				"--preload",
				preload,
				...args.map((arg) => arg.replaceAll("$HOME", home)),
			],
			{
				cwd: root,
				env: {
					HOME: home,
					TMPDIR: tmpdir(),
					BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
					PATH: home,
					XDG_STATE_HOME: home,
					CLAUDE_CONFIG_DIR: path.join(home, "alternate"),
					CODEX_HOME: path.join(home, "alternate"),
				},
				stdin: "ignore",
				timeout: 5000,
			},
		);
		const calls = fs
			.readFileSync(events, "utf8")
			.trim()
			.split("\n")
			.filter(Boolean);
		if (mode === "control") {
			expect(result.exitCode).toBe(0);
			expect(calls).toEqual(["readFileSync", "writeFileSync"]);
			return;
		}
		expect(calls).toEqual([]);
		expect(stats()).toEqual(initial);
		expect(before()).toEqual(names);
		if (mode === "helpers") {
			expect(result.exitCode, result.stderr.toString()).toBe(0);
			return;
		}
		expect(result.stderr.toString()).toMatch(/retired.*Axstack/i);
		expect(result.exitCode).toBe(2);
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
}

test("detects an identical rewrite through a hard link", () => {
	probe(
		[
			"-e",
			'import fs from "node:fs"; const file = process.env.HOME + "/alias"; fs.writeFileSync(file, fs.readFileSync(file));',
		],
		"control",
	);
});

test("Claude and Codex installers leave instructions alone on install and rerun", () => {
	probe(
		[
			"-e",
			`
		import assert from "node:assert/strict";
		import * as claude from "./src/helpers/configure_claude.js";
		import * as codex from "./src/helpers/configure_codex.js";
		for (const [module, name] of [[claude, "Claude"], [codex, "Codex"]]) {
			assert.equal(module["sync" + name + "Config"], undefined);
			assert.equal(module["backup" + name + "Config"], undefined);
			let installs = 0;
			const installOptions = {
				commandExists: () => installs > 0,
				run: async () => { installs++; return true; },
			};
			for (const reason of ["installed", "already installed"]) {
				const result = await module["configure" + name]({ installOptions });
				assert.deepEqual(result, { ok: true, reason });
			}
			assert.equal(installs, 1);
		}
	`,
		],
		"helpers",
	);
});

for (const args of [
	["--agents"],
	["--agents-backup"],
	["--agents=1", "--help"],
	["--os", "arch", "--agents-backup=false"],
	["--", "--agents"],
]) {
	test(`rejects ${args.join(" ")} before logging or setup`, () =>
		probe(["haoshoku.js", ...args]));
}

for (const mode of ["plan", "deploy", "rollback"]) {
	test(`rejects rule ${mode} before accessing files or evidence`, () => {
		probe([
			"scripts/agent-rule-patch.js",
			mode,
			"--home",
			"$HOME",
			"--evidence",
			"$HOME/evidence",
		]);
	});
}

test("removes standalone writers and mode defaults", () => {
	for (const name of ["agents", "agentsBackup"])
		expect(MODE_FLAGS).not.toContain(name);
	for (const helper of [
		"configure_agents",
		"agent_instructions",
		"agent_targets",
		"agent_rule_patch",
		"agent_rule_file",
	]) {
		expect(fs.existsSync(path.join(root, "src/helpers", `${helper}.js`))).toBe(
			false,
		);
	}
});

test("keeps all shared instruction payloads out of the bundle", () => {
	for (const file of [
		"agent-profile/PROFILE.md",
		"claude/CLAUDE.md",
		"codex/AGENTS.md",
	]) {
		expect(fs.existsSync(path.join(root, "configs", file))).toBe(false);
	}
});

test("keeps a single regular AGENTS.md at the project root", () => {
	expect(fs.lstatSync(path.join(root, "AGENTS.md")).isFile()).toBe(true);
	expect(fs.readdirSync(root)).not.toContain("CLAUDE.md");
});

test("keeps project tracking guidance and the report check available", () => {
	const agents = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
	const tracking = agents
		.split("## Planning and issue tracking")[1]
		.split("\n## ")[0]
		.replace(/\s+/g, " ");
	expect(tracking).toMatch(
		/For defi\.com work \(`defi-com` GitHub org\), track only in Linear via the configured `executor` MCP/i,
	);
	expect(tracking).toMatch(
		/never create GitHub issues there for tracking, sign-offs, releases or specs/i,
	);
	expect(tracking).toMatch(
		/For personal projects .* and other non-`defi-com` repos, use GitHub issues, PRs or repo files, never Linear/i,
	);
	expect(tracking).toMatch(
		/unclear.*ask me before creating a planning artifact\./i,
	);
	expect(fs.existsSync(path.join(root, "tests/report_glass/check.js"))).toBe(
		true,
	);
});

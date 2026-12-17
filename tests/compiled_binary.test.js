import { expect, test } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dir, "..");

test("release bundle runs help and deploys a real config without Bun or the checkout", () => {
	const scratch = fs.mkdtempSync(path.join(tmpdir(), "haoshoku-compiled-"));
	try {
		const output = path.join(scratch, "output");
		fs.mkdirSync(output);
		const arch = process.arch === "arm64" ? "arm64" : "x64";
		const script = path.join(root, "scripts/package-binary.sh");
		const build = spawnSync("bash", [script, arch, output], {
			cwd: root,
			encoding: "utf8",
		});
		expect(build.status).toBe(0);
		const home = path.join(scratch, "home");
		fs.mkdirSync(home);
		const tools = path.join(scratch, "tools");
		fs.mkdirSync(tools);
		for (const tool of [
			"curl",
			"tar",
			"gzip",
			"uname",
			"dirname",
			"mkdir",
			"basename",
			"mktemp",
			"rm",
			"readlink",
			"ln",
			"mv",
		]) {
			fs.symlinkSync(Bun.which(tool), path.join(tools, tool));
		}
		const options = {
			cwd: home,
			env: { ...process.env, HOME: home, PATH: tools },
			encoding: "utf8",
		};
		expect(
			spawnSync("/bin/bash", ["-c", "command -v bun"], options).status,
		).toBe(1);
		const install = spawnSync("/bin/bash", [], {
			...options,
			input: fs.readFileSync(path.join(root, "install.sh")),
			env: {
				...options.env,
				HAOSHOKU_HOME: path.join(home, ".local/share/haoshoku"),
				HAOSHOKU_TARBALL: `file://${output}/haoshoku-linux-${arch}.tar.gz`,
			},
		});
		expect(install.status).toBe(0);
		const installed = path.join(home, ".local/share/haoshoku");
		for (const dir of ["configs", "common", "deskback", "icons"]) {
			expect(fs.readdirSync(path.join(installed, dir)).length).toBeGreaterThan(
				0,
			);
		}
		const qml = "src/helpers/kde_connect_commands_writer.qml";
		expect(fs.readFileSync(path.join(installed, qml))).toEqual(
			fs.readFileSync(path.join(root, qml)),
		);
		const binary = path.join(home, ".local/bin/haoshoku");
		const help = spawnSync(binary, ["--help"], options);
		expect(help.status).toBe(0);
		expect(help.stdout).toContain("Usage: haoshoku");
		expect(help.stdout).not.toContain("--agents");
		const profile = path.join(installed, "configs/agent-profile/PROFILE.md");
		expect(fs.existsSync(profile)).toBe(false);
		// A stale asset from an older bundle must not restore either mode.
		fs.mkdirSync(path.dirname(profile), { recursive: true });
		fs.writeFileSync(profile, "stale");
		for (const flag of ["--agents", "--agents-backup"]) {
			const result = spawnSync(binary, [flag], options);
			expect(result.status).toBe(2);
			expect(result.stderr).toMatch(/retired.*Axstack/i);
		}
		expect(fs.readFileSync(profile, "utf8")).toBe("stale");
		for (const name of [".claude", ".codex", ".gemini", ".config/opencode"])
			expect(fs.existsSync(path.join(home, name))).toBe(false);

		// Distinguish the shipped asset from the still-readable build checkout.
		const packagedConfig = path.join(
			installed,
			"configs/claude/statusline-command.sh",
		);
		fs.appendFileSync(packagedConfig, "\n# Packaged asset probe\n");
		const deploy = spawnSync(binary, ["--claude"], options);
		expect(deploy.status).toBe(0);
		expect(
			fs.readFileSync(path.join(home, ".claude/statusline-command.sh")),
		).toEqual(fs.readFileSync(packagedConfig));
		const axstack = spawnSync(binary, ["--axstack"], options);
		expect(axstack.status).toBe(1);
		expect(axstack.stderr).toContain("Bun required for Axstack");
		expect(fs.existsSync(path.join(home, ".local/bin/axstack"))).toBe(false);
		expect(fs.existsSync(path.join(home, ".local/share/axstack"))).toBe(false);
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
}, 120000);

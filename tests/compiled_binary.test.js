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
			env: { HOME: home, PATH: tools, TMPDIR: scratch },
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
		expect(help.stdout).toContain("--scripts");
		expect(fs.existsSync(path.join(installed, "configs/fleet.json"))).toBe(
			true,
		);
		for (const item of [
			"agent-profile",
			"claude",
			"codex",
			"fleet-routing.json",
			"scripts/collector-model-select",
		])
			expect(fs.existsSync(path.join(installed, "configs", item))).toBe(false);

		// Stale assets and mixed flags must not revive a retired writer.
		const profile = path.join(installed, "configs/agent-profile/PROFILE.md");
		fs.mkdirSync(path.dirname(profile), { recursive: true });
		fs.writeFileSync(profile, "stale");
		const before = fs.statSync(profile, { bigint: true });
		for (const flag of [
			"--agents",
			"--agents-backup",
			"--claude",
			"--claude-update",
			"--claude-backup",
			"--codex",
			"--codex-backup",
			"--executor-clients",
			"--executor-targets",
		]) {
			expect(help.stdout).not.toContain(flag);
			for (const args of [[flag], ["--scripts", `${flag}=private-value`]]) {
				const result = spawnSync(binary, args, options);
				expect(result.status, result.stderr).toBe(2);
				expect(result.stderr).toContain(flag);
				expect(result.stderr).toContain(
					flag.startsWith("--executor-") ? "t3_mcp_server_update" : "Axstack",
				);
				expect(result.stderr + result.stdout).not.toContain("private-value");
			}
		}
		expect(fs.readFileSync(profile, "utf8")).toBe("stale");
		expect(fs.statSync(profile, { bigint: true }).ctimeNs).toBe(before.ctimeNs);
		expect(fs.readdirSync(home)).toEqual([".local"]);
		expect(fs.readdirSync(path.join(home, ".local/bin"))).toEqual(["haoshoku"]);

		// A changed packaged asset distinguishes the bundle from the checkout.
		const asset = "haoshoku-browser";
		const packaged = path.join(installed, "configs/scripts", asset);
		fs.appendFileSync(packaged, "\n# Packaged asset probe\n");
		const deploy = spawnSync(binary, ["--scripts"], options);
		expect(deploy.status, deploy.stderr).toBe(0);
		expect(fs.readFileSync(path.join(home, ".local/bin", asset))).toEqual(
			fs.readFileSync(packaged),
		);
		const logs = path.join(home, ".local/state/haoshoku/logs");
		const logNames = fs.readdirSync(logs);
		expect(logNames).toHaveLength(1);
		const axstack = spawnSync(binary, ["--axstack"], options);
		expect(axstack.status).toBe(1);
		expect(fs.readdirSync(logs)).toEqual(logNames);
		expect(axstack.stderr).toContain("Bun required for Axstack");
		expect(fs.existsSync(path.join(home, ".local/bin/axstack"))).toBe(false);
		expect(fs.existsSync(path.join(home, ".local/share/axstack"))).toBe(false);
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
}, 120000);

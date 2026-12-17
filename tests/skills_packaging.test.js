import { expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

it("packs retained agent tools without retired payloads or helpers", () => {
	const cache = fs.mkdtempSync(path.join(os.tmpdir(), "skills-pack-cache-"));
	try {
		const packed = Bun.spawnSync(["npm", "pack", "--dry-run", "--json"], {
			cwd: path.resolve(import.meta.dir, ".."),
			env: { ...process.env, npm_config_cache: cache },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(packed.exitCode, packed.stderr.toString()).toBe(0);
		const output = JSON.parse(packed.stdout.toString());
		const manifest = Array.isArray(output)
			? output[0]
			: Object.values(output)[0];
		const files = manifest.files.map(({ path }) => path);
		expect(
			files.filter(
				(file) =>
					file.startsWith("configs/agent-profile/") ||
					file === "configs/fleet-routing.json" ||
					file === "configs/scripts/collector-model-select" ||
					/src\/helpers\/(?:agent_instructions|agent_targets|agent_rule_.*|configure_agents|axstack_voa|configure_fleet_routing|fleet_routing_policy)\.js$/.test(
						file,
					) ||
					file.startsWith("configs/upstream-skills/") ||
					/^configs\/(?:claude|codex|claude-remote-control|claude-stay-awake|pr-watch)\//.test(
						file,
					) ||
					/src\/helpers\/(?:codex_status_line|configure_executor_clients|executor_client_.*)\.js$/.test(
						file,
					) ||
					/src\/helpers\/configure_(?:skills|agent_skills|visual_explainer|claude_remote_control|claude_stay_awake|pr_watch)\.js$/.test(
						file,
					),
			),
		).toEqual([]);
		for (const file of [
			"haoshoku.js",
			"configs/fleet.json",
			"configs/scripts/haoshoku-browser",
			"src/helpers/configure_axstack.js",
			"src/helpers/configure_hermes_relay.js",
			"src/helpers/configure_t3_code_server.js",
			"src/helpers/configure_claude.js",
			"src/helpers/configure_codex.js",
		])
			expect(files).toContain(file);
	} finally {
		fs.rmSync(cache, { recursive: true });
	}
}, 30_000);

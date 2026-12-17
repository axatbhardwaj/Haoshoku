import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
for (const [file, section] of [
	["docs/haoshoku.md", "### Architecture"],
	["docs/runbooks/axstack-migration.md", "## Install and verify replacement"],
]) {
	describe(file, () => {
		// Exclude the dated release snapshot and its historical references.
		const text = fs.readFileSync(path.join(root, file), "utf8");
		const current = text.split(section)[1]?.replace(/\s+/g, " ") ?? "";

		it("separates package installation from skills and shared instructions", () => {
			expect(current).not.toMatch(
				/supply workflow skills through `--axstack`/i,
			);
			expect(current).toMatch(/`haoshoku --axstack`[^.]*package only/i);
			expect(current).not.toMatch(
				/retain Claude\/Codex,[^.]*shared instructions/i,
			);
			expect(current).toMatch(/Axstack (owns|manages) shared instructions/i);
		});

		it("keeps server provisioning separate from native client opt-ins", () => {
			expect(current).not.toMatch(/haoshoku --executor-(clients|targets)\b/);
			expect(current).not.toMatch(/client setup writes only auth/i);
			expect(current).toContain("--server-executor");
			expect(current).toContain("t3_mcp_server_update");
			expect(current).toMatch(/native MCP registration/i);
		});

		it("links directly to the current setup guides", () => {
			const links = [...current.matchAll(/\]\(([^)]+)\)/g)].map(
				([, target]) => target,
			);
			for (const [guide, heading] of [
				["debian-server.md", "T3 single-backend preflight"],
				["debian-server.md", "Debian tailnet SSH firewall"],
				["opt-in-executor-server.md", "Opt-in Executor server"],
				["opt-in-executor-clients.md", "Opt-in Executor clients"],
			]) {
				const target = path.join(root, "README", guide);
				const relative = path.relative(
					path.dirname(path.join(root, file)),
					target,
				);
				const anchor = heading.toLowerCase().replaceAll(" ", "-");
				expect(links).toContain(`${relative}#${anchor}`);
				expect(fs.readFileSync(target, "utf8")).toContain(`# ${heading}\n`);
			}
		});
	});
}

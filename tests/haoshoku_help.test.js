import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const CLI = path.resolve(import.meta.dir, "..", "haoshoku.js");
const README = path.resolve(import.meta.dir, "..", "README.md");
function readReadme() {
	const directory = path.join(path.dirname(README), "README");
	return [
		fs.readFileSync(README, "utf8"),
		...fs
			.readdirSync(directory)
			.filter((file) => file.endsWith(".md"))
			.sort()
			.map((file) => fs.readFileSync(path.join(directory, file), "utf8")),
	].join("\n");
}

function output(args) {
	const result = Bun.spawnSync([process.execPath, CLI, ...args], {
		stderr: "pipe",
		stdout: "pipe",
	});
	return `${new TextDecoder().decode(result.stdout)}\n${new TextDecoder().decode(result.stderr)}`;
}

describe("haoshoku CLI help", () => {
	it("lists the existing-host artifacts that require manual migration", () => {
		const readme = readReadme();
		const note =
			readme.split("### Existing-host migration")[1]?.split("\n## ")[0] ?? "";
		for (const artifact of [
			"paseo-daemon.service",
			"~/.paseo",
			"@getpaseo/cli",
			"upstream Paseo skills",
			"~/.hermes/plugins/paseo-review-relay",
			"~/.hermes/plugin-data/paseo-review-relay",
			"~/.local/bin/hermes-relay",
			"~/.config/haoshoku/{hermes-relay,paseo-tasks,paseo-schedules}.json",
		])
			expect(note).toContain(artifact);
		expect(note).toContain("manually");
	});

	it("documents Arch/Omarchy as the desktop target", () => {
		const help = output(["--help"]);
		// Normalize whitespace: commander rewraps descriptions to the longest
		// flag term, so longer flags can split "(arch, debian-server)".
		expect(help.replace(/\s+/g, " ")).toContain("arch, debian-server");
		expect(help).toContain("Arch / Omarchy");
	});

	it("does not expose retired desktop and appearance modes", () => {
		const help = output(["--help"]);
		for (const flag of [
			"--plasma",
			"--activities",
			"--kde-theme",
			"--kde-glass",
			"--caelestia-prefs",
			"--sddm-posthook",
			"--lockfix",
			"--zed-theme",
		]) {
			expect(help).not.toContain(flag);
		}
	});

	it("retains portable one-shot configuration modes", () => {
		const help = output(["--help"]);
		expect(help).not.toContain("--agents");
		for (const flag of [
			"--scripts",
			"--audio",
			"--mimeapps",
			"--ardia",
			"--omarchy-appearance",
			"--discord-theme",
		]) {
			expect(help).toContain(flag);
		}
	});

	it("documents --allow-db-refresh as the --ardia sync opt-in", () => {
		const help = output(["--help"]).replace(/\s+/g, " ");
		expect(help).toContain(
			"--allow-db-refresh With --ardia, authorize pacman database sync/upgrade when [ardia] is not yet synced",
		);
	});

	it("omits retired skill modes while retaining Axstack", () => {
		const help = output(["--help"]);
		for (const flag of [
			"--skills",
			"--skills-update",
			"--skills-list",
			"--agent-skills",
			"--explainer-theme",
		])
			expect(help).not.toContain(flag);
		expect(help).toContain("--axstack");
		expect(help).toContain("--axstack-check");
	});

	it("omits the retired alt-account overlay mode", () => {
		expect(output(["--help"])).not.toContain("--agent-accounts");
		expect(
			fs.existsSync(
				path.resolve(
					import.meta.dir,
					"../src/helpers/configure_agent_accounts.js",
				),
			),
		).toBe(false);
	});

	it("documents the Debian-only T3 Code server mode", () => {
		const help = output(["--help"]);
		const normalizedHelp = help.replace(/\s+/g, " ");
		expect(help).toContain("--server-t3-code");
		expect(help).toContain("Debian");
		expect(help).toContain("headless");
		expect(normalizedHelp).toContain("Tailscale");
		expect(normalizedHelp).toContain("Grok CLI on PATH");
		expect(normalizedHelp).not.toContain("T3 Connect");
	});

	it("documents the Debian-only Hermes relay mode", () => {
		const help = output(["--help"]).replace(/\s+/g, " ");

		expect(help).toContain("--server-hermes-relay");
		expect(help).toContain("Hermes relay transport on Debian");
	});

	it("documents Tailscale prerequisites and pairing for the required T3 server", () => {
		const readme = readReadme();
		expect(readme).toContain("t3 pair --tailscale");
		expect(readme).toContain("tailscale status");
		expect(readme).toContain("HTTPS certificates");
		expect(readme).toContain("tailscale set --operator=$USER");
		expect(readme).toContain("t3@latest");
		expect(readme).toContain("0.1.0");
		expect(readme).toContain("T3 Code is required");
		expect(readme).toContain(
			"PATH=%h/.local/bin:%h/.bun/bin:%h/.grok/bin:/usr/local/bin:/usr/bin:/bin",
		);
		expect(readme).not.toContain("connect link --headless");
		expect(readme).not.toContain("tailscale serve --https=443 off");
		expect(readme).not.toContain("optional T3 Code");
	});
});

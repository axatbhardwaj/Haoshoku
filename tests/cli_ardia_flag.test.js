import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dir, "..");
const cli = path.join(projectRoot, "haoshoku.js");
const utils = path.join(projectRoot, "src/common/utils.js");
const cliUtils = path.join(projectRoot, "src/common/cli_utils.js");
const repo = path.join(projectRoot, "src/helpers/configure_ardia_repo.js");
let home, configPath;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(tmpdir(), "cli-ardia-"));
	configPath = path.join(home, ".config", "ardia", "config.json");
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

// The real configureArdiaSettings runs against the temp home, so each case
// proves whether Ardia's config.json was written.
function runArdia(
	repoResult,
	{ omarchy = true, os = "arch", args = ["--ardia"] } = {},
) {
	const childScript = `
		import { mock } from "bun:test";
		const actual = await import(${JSON.stringify(utils)});
		mock.module(${JSON.stringify(utils)}, () => ({
			...actual,
			commandExists: async (command) => command === "omarchy" && ${omarchy},
		}));
		const cliUtils = await import(${JSON.stringify(cliUtils)});
		mock.module(${JSON.stringify(cliUtils)}, () => ({
			...cliUtils,
			detectOS: () => ${JSON.stringify(os)},
		}));
		mock.module(${JSON.stringify(repo)}, () => ({
			configureArdiaRepo: async (options) => {
				console.log("ARDIA_REPO=" + JSON.stringify(options));
				return ${JSON.stringify(repoResult)};
			},
		}));
		process.argv = [process.execPath, ${JSON.stringify(cli)}, ...${JSON.stringify(args)}];
		await import(${JSON.stringify(cli)} + "?ardia=" + Date.now());
	`;
	const child = Bun.spawnSync([process.execPath, "--eval", childScript], {
		env: {
			...process.env,
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, ".config"),
			XDG_STATE_HOME: path.join(home, ".local", "state"),
		},
		stderr: "pipe",
		stdout: "pipe",
	});
	return {
		exitCode: child.exitCode,
		output: `${new TextDecoder().decode(child.stdout)}\n${new TextDecoder().decode(child.stderr)}`,
	};
}

const installed = { ok: true, skipped: false };
const linkSetting = () =>
	JSON.parse(fs.readFileSync(configPath, "utf8")).settings
		.openLinksInLittleArdia;

describe("--ardia CLI mode", () => {
	it.each([
		true,
		false,
	])("passes Omarchy=%p to the repo step and applies the link setting", (omarchy) => {
		const result = runArdia(installed, { omarchy });
		expect(result.exitCode, result.output).toBe(0);
		expect(result.output).toContain(
			`ARDIA_REPO=${JSON.stringify({ isOmarchy: omarchy, allowDbRefresh: false })}`,
		);
		expect(linkSetting()).toBe(false);
	});

	it("passes allowDbRefresh only with --allow-db-refresh", () => {
		const result = runArdia(installed, {
			args: ["--ardia", "--allow-db-refresh"],
		});
		expect(result.exitCode, result.output).toBe(0);
		expect(result.output).toContain('"allowDbRefresh":true');
	});

	// Mutation caught: dropping the OS guard lets Debian or an unknown host
	// write Ardia's config without any package.
	it.each([
		"debian-server",
		null,
	])("refuses --ardia on %p with exit 2 before either helper", (os) => {
		const result = runArdia(installed, { os });
		expect(result.exitCode, result.output).toBe(2);
		expect(result.output).toContain("--ardia requires an Arch-family host.");
		expect(result.output).not.toContain("ARDIA_REPO=");
		expect(fs.existsSync(configPath)).toBe(false);
	});

	it("exits 0 without writing config when a non-x64 host skips the install", () => {
		const result = runArdia({
			ok: true,
			skipped: true,
			reason: "unsupported-arch",
		});
		expect(result.exitCode, result.output).toBe(0);
		expect(fs.existsSync(configPath)).toBe(false);
	});

	// Mutation caught: ignoring the repo result lets a failed sudo, pacman,
	// refused unmanaged binary or refused db refresh exit 0 and look installed.
	it.each([
		"unowned-binary",
		"package-install",
		"db-refresh-required",
	])("exits 1 without writing config after %s", (reason) => {
		const result = runArdia({ ok: false, skipped: false, reason });
		expect(result.exitCode, result.output).toBe(1);
		expect(fs.existsSync(configPath)).toBe(false);
	});

	// Mutation caught: ignoring the settings result exits 0 while external
	// links still open in Little Ardia.
	it("exits 1 when Ardia's config.json is malformed", () => {
		fs.mkdirSync(path.dirname(configPath), { recursive: true });
		fs.writeFileSync(configPath, "{not json");
		const result = runArdia(installed);
		expect(result.exitCode, result.output).toBe(1);
		expect(result.output).toContain("invalid JSON");
		expect(fs.readFileSync(configPath, "utf8")).toBe("{not json");
	});

	it("refuses --allow-db-refresh without --ardia before full setup", () => {
		const result = runArdia(installed, { args: ["--allow-db-refresh"] });
		expect(result.exitCode, result.output).toBe(2);
		expect(result.output).toContain("--allow-db-refresh only applies with --ardia.");
		expect(result.output).not.toContain("ARDIA_REPO=");
	});
});

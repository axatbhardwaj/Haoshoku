import { describe, expect, it } from "bun:test";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dir, "..");
const cli = path.join(projectRoot, "haoshoku.js");
const utils = path.join(projectRoot, "src/common/utils.js");
const repo = path.join(projectRoot, "src/helpers/configure_ardia_repo.js");
const settings = path.join(
	projectRoot,
	"src/helpers/configure_ardia_settings.js",
);

function runArdia(repoResult, { omarchy = true } = {}) {
	const childScript = `
		import { mock } from "bun:test";
		const actual = await import(${JSON.stringify(utils)});
		mock.module(${JSON.stringify(utils)}, () => ({
			...actual,
			commandExists: async (command) => command === "omarchy" && ${omarchy},
		}));
		mock.module(${JSON.stringify(repo)}, () => ({
			configureArdiaRepo: async (options) => {
				console.log("ARDIA_REPO=" + JSON.stringify(options));
				return ${JSON.stringify(repoResult)};
			},
		}));
		mock.module(${JSON.stringify(settings)}, () => ({
			configureArdiaSettings: () => {
				console.log("ARDIA_SETTINGS");
				return { ok: true, changed: true, reason: "updated" };
			},
		}));
		process.argv = [process.execPath, ${JSON.stringify(cli)}, "--ardia"];
		await import(${JSON.stringify(cli)} + "?ardia=" + ${JSON.stringify(JSON.stringify(repoResult))});
	`;
	const child = Bun.spawnSync([process.execPath, "--eval", childScript], {
		stderr: "pipe",
		stdout: "pipe",
	});
	return {
		exitCode: child.exitCode,
		output: `${new TextDecoder().decode(child.stdout)}\n${new TextDecoder().decode(child.stderr)}`,
	};
}

describe("--ardia CLI mode", () => {
	it.each([
		true,
		false,
	])("passes Omarchy=%p to the repo step and applies the link setting", (omarchy) => {
		const result = runArdia({ ok: true, skipped: false }, { omarchy });
		expect(result.exitCode, result.output).toBe(0);
		expect(result.output).toContain(
			`ARDIA_REPO=${JSON.stringify({ isOmarchy: omarchy })}`,
		);
		expect(result.output).toContain("ARDIA_SETTINGS");
	});

	it("exits 0 when a non-x64 host skips the install", () => {
		const result = runArdia({
			ok: true,
			skipped: true,
			reason: "unsupported-arch",
		});
		expect(result.exitCode, result.output).toBe(0);
	});

	// Mutation caught: ignoring the repo result lets a failed sudo, pacman or
	// refused unmanaged binary exit 0 and look installed.
	it.each([
		"unowned-binary",
		"package-install",
	])("exits 1 and still applies the link setting after %s", (reason) => {
		const result = runArdia({ ok: false, skipped: false, reason });
		expect(result.exitCode, result.output).toBe(1);
		expect(result.output).toContain("ARDIA_SETTINGS");
	});
});

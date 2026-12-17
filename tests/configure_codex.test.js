import { describe, expect, it } from "bun:test";
import { installCodex } from "../src/helpers/configure_codex.js";

describe("Codex installation", () => {
	it("installs the package when codex is missing", async () => {
		const commands = [];
		const result = await installCodex({
			commandExists: () => false,
			run: async (command) => {
				commands.push(command);
				return true;
			},
		});
		expect(commands).toEqual(["bun install -g @openai/codex"]);
		expect(result).toEqual({ ok: true, reason: "installed" });
	});

	it("skips installation when codex already exists", async () => {
		const commands = [];
		const result = await installCodex({
			commandExists: () => true,
			run: async (command) => commands.push(command),
		});
		expect(commands).toEqual([]);
		expect(result).toEqual({ ok: true, reason: "already installed" });
	});

	it("reports a failed package installation truthfully", async () => {
		const result = await installCodex({
			commandExists: () => false,
			run: async () => false,
		});
		expect(result).toEqual({ ok: false, reason: "install command failed" });
	});
});

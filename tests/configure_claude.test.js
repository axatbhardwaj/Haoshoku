import { describe, expect, it } from "bun:test";
import { installClaude } from "../src/helpers/configure_claude.js";

describe("Claude installation", () => {
	it("returns truthful success and failure results", async () => {
		const installed = await installClaude({
			commandExists: () => true,
			run: async () => false,
		});
		const failed = await installClaude({
			commandExists: () => false,
			run: async () => false,
		});

		expect(installed).toEqual({ ok: true, reason: "already installed" });
		expect(failed).toEqual({ ok: false, reason: "install command failed" });
	});
});

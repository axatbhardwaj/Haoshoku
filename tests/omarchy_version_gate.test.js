import { describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	checkOmarchyAtLeast,
	checkOmarchyV4,
	OMARCHY_CAPABILITIES,
	OMARCHY_V4_REFUSAL,
	omarchyMajor,
	omarchyVersion,
	probeOmarchyCapabilities,
} from "../src/common/omarchy_version.js";

describe("checkOmarchyV4", () => {
	it("accepts v4+ and preserves the caller environment while forcing the system Omarchy path", async () => {
		const calls = [];
		const result = await checkOmarchyV4({
			env: { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" },
			captureCommandImpl: async (command, options) => {
				calls.push([command, options]);
				return { exitCode: 0, stdout: "Omarchy v4.2.1\n" };
			},
		});

		expect(result).toEqual({ ok: true, major: 4 });
		expect(calls).toEqual([
			[
				"omarchy version",
				{ env: { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" } },
			],
		]);
	});

	it("returns one consistent refusal for missing, unparsable, or pre-v4 Omarchy", async () => {
		for (const version of [
			{ exitCode: 127, stdout: "" },
			{ exitCode: 0, stdout: "development build" },
			{ exitCode: 0, stdout: "Omarchy 3.8.5\n" },
		]) {
			const warnings = [];
			const result = await checkOmarchyV4({
				captureCommandImpl: async () => version,
				logImpl: { warning: (message) => warnings.push(message) },
			});
			expect(result).toEqual({
				ok: false,
				status: "refused",
				message: expect.stringContaining("Omarchy 4 or newer"),
			});
			expect(warnings).toEqual([result.message]);
		}
	});

	it("converts a thrown version probe into the standard nonthrowing refusal", async () => {
		const warnings = [];
		const result = await checkOmarchyV4({
			captureCommandImpl: async () => {
				throw new Error("omarchy executable missing");
			},
			logImpl: { warning: (message) => warnings.push(message) },
		});

		expect(result).toEqual({
			ok: false,
			status: "refused",
			message: expect.stringContaining("Omarchy 4 or newer"),
		});
		expect(warnings).toEqual([result.message]);
	});
});

describe("omarchyVersion", () => {
	it("parses major.minor from packaged, prefixed, and two-digit-minor versions", () => {
		expect(omarchyVersion({ exitCode: 0, stdout: "4.6.0-1\n" })).toEqual({
			major: 4,
			minor: 6,
		});
		expect(omarchyVersion({ exitCode: 0, stdout: "Omarchy v4.2.1\n" })).toEqual(
			{ major: 4, minor: 2 },
		);
		expect(omarchyVersion({ exitCode: 0, stdout: "4.10.0" })).toEqual({
			major: 4,
			minor: 10,
		});
	});

	it("returns null for garbage output, non-zero exit, or a missing result", () => {
		expect(omarchyVersion({ exitCode: 0, stdout: "development build" })).toBe(
			null,
		);
		expect(omarchyVersion({ exitCode: 1, stdout: "4.6.0-1" })).toBe(null);
		expect(omarchyVersion(null)).toBe(null);
	});

	it("keeps omarchyMajor as a thin wrapper", () => {
		expect(omarchyMajor({ exitCode: 0, stdout: "4.6.0-1" })).toBe(4);
		expect(omarchyMajor({ exitCode: 127, stdout: "" })).toBe(null);
	});
});

describe("checkOmarchyAtLeast", () => {
	const check = async (stdout, exitCode = 0) => {
		const warnings = [];
		const result = await checkOmarchyAtLeast({
			major: 4,
			minor: 6,
			versionResult: stdout === null ? null : { exitCode, stdout },
			logImpl: { warning: (message) => warnings.push(message) },
		});
		return { result, warnings };
	};

	it("accepts 4.6, 4.10, and 5.0", async () => {
		expect((await check("4.6.0-1")).result).toEqual({
			ok: true,
			major: 4,
			minor: 6,
		});
		expect((await check("4.10.0")).result).toEqual({
			ok: true,
			major: 4,
			minor: 10,
		});
		expect((await check("Omarchy v5.0.0")).result).toEqual({
			ok: true,
			major: 5,
			minor: 0,
		});
	});

	it("refuses 4.5, 3.9, and undetectable versions with a message naming 4.6", async () => {
		for (const [stdout, exitCode] of [
			["4.5.2", 0],
			["Omarchy 3.9.0", 0],
			[null, 0],
			["4.6.0", 127],
		]) {
			const { result, warnings } = await check(stdout, exitCode);
			expect(result).toEqual({
				ok: false,
				status: "refused",
				message: expect.stringContaining("Omarchy 4.6 or newer"),
			});
			expect(warnings).toEqual([result.message]);
		}
	});

	it("probes `omarchy version` with the system Omarchy path when no result is given", async () => {
		const calls = [];
		const result = await checkOmarchyAtLeast({
			major: 4,
			minor: 6,
			env: { SENTINEL: "kept" },
			captureCommandImpl: async (command, options) => {
				calls.push([command, options]);
				return { exitCode: 0, stdout: "4.6.0-1\n" };
			},
		});

		expect(result).toEqual({ ok: true, major: 4, minor: 6 });
		expect(calls).toEqual([
			[
				"omarchy version",
				{ env: { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" } },
			],
		]);
	});

	it("keeps the checkOmarchyV4 refusal text and success shape unchanged", async () => {
		expect(OMARCHY_V4_REFUSAL).toBe(
			"Omarchy 4 or newer must be installed and its version must be detectable.",
		);
		expect(
			await checkOmarchyV4({ versionResult: { exitCode: 0, stdout: "4.0.0" } }),
		).toEqual({ ok: true, major: 4 });
		const result = await checkOmarchyV4({
			versionResult: { exitCode: 0, stdout: "3.9.9" },
			logImpl: { warning: () => {} },
		});
		expect(result).toEqual({
			ok: false,
			status: "refused",
			message: OMARCHY_V4_REFUSAL,
		});
	});
});

describe("probeOmarchyCapabilities", () => {
	const ALL = Object.values(OMARCHY_CAPABILITIES).flat();

	it("lists every binary required per operation", () => {
		expect(OMARCHY_CAPABILITIES).toEqual({
			bar: ["omarchy-bar", "omarchy-plugin-list", "omarchy-plugin-disable"],
			icons: [
				"omarchy-icons-list",
				"omarchy-icons-current",
				"omarchy-icons-set",
			],
			launchFiles: [
				"omarchy-launch-files",
				"omarchy-launch-files-cwd",
				"folio",
			],
			hyprlandMonitor: [
				"omarchy-hyprland-monitor-scaling",
				"omarchy-hyprland-monitor-resolution",
				"omarchy-hyprland-monitor-rotate",
				"omarchy-hyprland-monitor-layout",
			],
		});
	});

	it("reports every capability present when all binaries resolve", () => {
		const result = probeOmarchyCapabilities({
			whichImpl: (bin) => `/usr/bin/${bin}`,
			env: { PATH: "/usr/bin" },
		});
		expect(result).toEqual({
			bar: true,
			icons: true,
			launchFiles: true,
			hyprlandMonitor: true,
			missing: { bar: [], icons: [], launchFiles: [], hyprlandMonitor: [] },
		});
	});

	it("scopes a missing binary to its own capability only", () => {
		for (const absent of ["omarchy-launch-files-cwd", "folio"]) {
			const result = probeOmarchyCapabilities({
				whichImpl: (bin) => (bin === absent ? null : `/usr/bin/${bin}`),
				env: { PATH: "/usr/bin" },
			});
			expect(result).toEqual({
				bar: true,
				icons: true,
				launchFiles: false,
				hyprlandMonitor: true,
				missing: {
					bar: [],
					icons: [],
					launchFiles: [absent],
					hyprlandMonitor: [],
				},
			});
		}
	});

	it("passes the injected env.PATH to whichImpl", () => {
		const calls = [];
		probeOmarchyCapabilities({
			whichImpl: (bin, options) => {
				calls.push([bin, options]);
				return null;
			},
			env: { PATH: "/opt/omarchy/bin" },
		});
		expect(calls).toEqual(
			ALL.map((bin) => [bin, { PATH: "/opt/omarchy/bin" }]),
		);
	});

	it("resolves real executables on a custom PATH with the default Bun.which", () => {
		const dir = mkdtempSync(join(tmpdir(), "omarchy-caps-"));
		try {
			for (const bin of ALL.filter((bin) => bin !== "folio")) {
				writeFileSync(join(dir, bin), "#!/bin/sh\n");
				chmodSync(join(dir, bin), 0o755);
			}
			const result = probeOmarchyCapabilities({ env: { PATH: dir } });
			expect(result.bar).toBe(true);
			expect(result.icons).toBe(true);
			expect(result.hyprlandMonitor).toBe(true);
			expect(result.launchFiles).toBe(false);
			expect(result.missing.launchFiles).toEqual(["folio"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

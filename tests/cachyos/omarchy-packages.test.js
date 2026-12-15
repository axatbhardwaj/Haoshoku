import { describe, expect, it } from "bun:test";
import { installSystemPackages } from "../../src/os_scripts/cachyos.js";

const RETIRED_ON_OMARCHY = ["nautilus", "yaru-icon-theme"];

async function requestedPackages(isOmarchy, deviceType) {
	const batches = [];
	await installSystemPackages("paru", isOmarchy, {
		deviceType,
		installArchPackageBatchImpl: async (packages) => {
			batches.push(packages);
			return { failed: [], missing: [], invalid: [] };
		},
		getInstalledPackagesImpl: async () => new Set(["ttf-jetbrains-mono-nerd"]),
		runCommandImpl: async () => true,
		promptUserImpl: async () => false,
	});
	expect(batches).toHaveLength(1);
	return batches[0];
}

describe("Omarchy-scoped Arch package defaults", () => {
	it.each([
		"pc",
		"iobox",
	])("drops Nautilus and Yaru icons from the %s package batch on Omarchy", async (deviceType) => {
		const packages = await requestedPackages(true, deviceType);
		expect(packages.length).toBeGreaterThan(0);
		for (const pkg of RETIRED_ON_OMARCHY) expect(packages).not.toContain(pkg);
	});

	it.each([
		["pc", RETIRED_ON_OMARCHY],
		["iobox", ["yaru-icon-theme"]],
	])("keeps the shipped %s list intact on non-Omarchy desktops", async (deviceType, expected) => {
		const packages = await requestedPackages(false, deviceType);
		for (const pkg of expected) expect(packages).toContain(pkg);
	});
});

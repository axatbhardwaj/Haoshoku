import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { isEngineeringWorker } from "../common/device_type.js";
import { omarchyEnv, runOmarchy } from "../common/omarchy_command.js";
import {
	omarchyVersion,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { readDeviceType } from "../common/utils.js";

/**
 * Read-only Omarchy 4.6 drift doctor. It reads files and runs only the fixed
 * read-only commands below; it never writes, and reports personal settings by
 * key name only.
 */
const DOCTOR_CLASSES = ["broken", "schema-drift", "personal", "unverified"];

const DOCTOR_COMMANDS = new Set([
	"omarchy version",
	"omarchy icons current",
	"omarchy icons list",
]);

/** Capabilities each role needs; workers only apply version and appearance. */
const REQUIRED_CAPABILITIES = {
	desktop: ["bar", "icons", "launchFiles", "hyprlandMonitor"],
	worker: ["icons"],
};
function createContext({ home, fsImpl, runImpl, env }) {
	const findings = [];
	return {
		home,
		fsImpl,
		env,
		findings,
		add(cls, area, message, evidence = "") {
			findings.push({ class: cls, area, message, evidence });
		},
		read(file) {
			try {
				return fsImpl.readFileSync(file, "utf8");
			} catch {
				return null;
			}
		},
		exists: (file) => fsImpl.existsSync(file),
		runImpl,
	};
}

/** Run one allowlisted read-only command with the system OMARCHY_PATH. */
async function runDoctorCommand(ctx, argv) {
	if (!DOCTOR_COMMANDS.has(argv.join(" "))) {
		throw new Error(`omarchy doctor refuses ${argv.join(" ")}`);
	}
	try {
		return await ctx.runImpl(argv, { env: omarchyEnv(ctx.env) });
	} catch (error) {
		return { exitCode: 127, stdout: "", stderr: error?.message ?? "" };
	}
}

async function checkVersion(ctx) {
	const result = await runDoctorCommand(ctx, ["omarchy", "version"]);
	const version = omarchyVersion(result);
	if (!version) {
		ctx.add(
			"broken",
			"version",
			"Omarchy is installed but `omarchy version` failed.",
			`exit ${result.exitCode}`,
		);
	} else if (version.major < 4 || (version.major === 4 && version.minor < 6)) {
		ctx.add(
			"broken",
			"version",
			"Haoshoku needs Omarchy 4.6 or newer.",
			`${version.major}.${version.minor}`,
		);
	}
}

function checkCapabilities(ctx, capabilities, role) {
	const missing = REQUIRED_CAPABILITIES[role].flatMap(
		(name) => capabilities.missing[name],
	);
	if (missing.length > 0) {
		ctx.add(
			"broken",
			"capability",
			"Required Omarchy binaries are missing.",
			missing.join(", "),
		);
	}
}

async function checkAppearance(ctx, projectRoot, capabilities) {
	let manifest;
	try {
		manifest = JSON.parse(
			ctx.read(path.join(projectRoot, "configs", "omarchy", "appearance.json")),
		);
	} catch {
		return ctx.add(
			"unverified",
			"appearance",
			"configs/omarchy/appearance.json is unreadable.",
		);
	}
	if (!manifest?.iconSet || !capabilities.icons) return;
	const slug = (name) => name.trim().toLowerCase().replaceAll(" ", "-");
	const listed = await runDoctorCommand(ctx, ["omarchy", "icons", "list"]);
	if (listed.exitCode !== 0) {
		return ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons list` failed.",
			`exit ${listed.exitCode}`,
		);
	}
	const sets = listed.stdout.split("\n").filter((line) => line.trim());
	if (!sets.some((line) => slug(line) === slug(manifest.iconSet))) {
		return ctx.add(
			"broken",
			"appearance",
			"The manifest icon set is not offered by `omarchy icons list`.",
			"iconSet",
		);
	}
	const current = await runDoctorCommand(ctx, ["omarchy", "icons", "current"]);
	if (current.exitCode !== 0) {
		ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons current` failed.",
			`exit ${current.exitCode}`,
		);
	} else if (slug(current.stdout) !== slug(manifest.iconSet)) {
		ctx.add(
			"personal",
			"appearance",
			"Live icon set differs from the manifest.",
			"iconSet",
		);
	}
}

/**
 * Classify live Omarchy drift without changing anything. Returns
 * `{ findings: [{ class, area, message, evidence }] }`; a host without Omarchy
 * is skipped cleanly.
 */
export async function runOmarchyDoctor({
	home = homedir(),
	fsImpl = fs,
	runImpl = runOmarchy,
	whichImpl = Bun.which,
	projectRoot = PROJECT_ROOT,
	env = process.env,
	deviceType = readDeviceType(home),
} = {}) {
	if (!whichImpl("omarchy", { PATH: env.PATH })) {
		return { findings: [], skipped: "Omarchy is not installed" };
	}
	const ctx = createContext({ home, fsImpl, runImpl, env });
	const role = isEngineeringWorker(deviceType) ? "worker" : "desktop";
	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	await checkVersion(ctx);
	checkCapabilities(ctx, capabilities, role);
	await checkAppearance(ctx, projectRoot, capabilities);
	return { findings: ctx.findings };
}

export function doctorExitCode(findings) {
	return findings.some((finding) => finding.class === "broken") ? 1 : 0;
}

export function formatDoctorReport(findings, { skipped } = {}) {
	if (skipped) return `Omarchy doctor: ${skipped}; nothing to check.`;
	if (findings.length === 0) return "Omarchy doctor: no drift found.";
	const lines = [];
	for (const cls of DOCTOR_CLASSES) {
		const group = findings.filter((finding) => finding.class === cls);
		if (group.length === 0) continue;
		lines.push(`${cls} (${group.length})`);
		for (const { area, message, evidence } of group) {
			lines.push(`  - ${area}: ${message}${evidence ? ` [${evidence}]` : ""}`);
		}
	}
	return lines.join("\n");
}

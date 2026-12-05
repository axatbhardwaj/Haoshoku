import { omarchyEnv } from "./omarchy_command.js";
import { log, runCommandCapture } from "./utils.js";

export const OMARCHY_V4_REFUSAL =
	"Omarchy 4 or newer must be installed and its version must be detectable.";

/** Binaries each Omarchy operation needs; one present binary never implies another. */
export const OMARCHY_CAPABILITIES = {
	bar: ["omarchy-bar", "omarchy-plugin-list", "omarchy-plugin-disable"],
	icons: ["omarchy-icons-list", "omarchy-icons-current", "omarchy-icons-set"],
	launchFiles: ["omarchy-launch-files", "omarchy-launch-files-cwd", "folio"],
	hyprlandMonitor: [
		"omarchy-hyprland-monitor-scaling",
		"omarchy-hyprland-monitor-resolution",
		"omarchy-hyprland-monitor-rotate",
		"omarchy-hyprland-monitor-layout",
	],
};

export function omarchyRefusal(major, minor) {
	return `Omarchy ${major}.${minor} or newer must be installed and its version must be detectable.`;
}

export function omarchyVersion(result) {
	if (result?.exitCode !== 0) return null;
	const stdout =
		typeof result?.stdout === "string"
			? result.stdout
			: (result?.stdout?.toString?.() ?? "");
	const match = stdout.match(/\bv?(\d+)\.(\d+)(?:\.\d+)?\b/);
	return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

export function omarchyMajor(result) {
	return omarchyVersion(result)?.major ?? null;
}

async function readOmarchyVersion({ captureCommandImpl, env, versionResult }) {
	let result = versionResult;
	if (result === undefined) {
		try {
			result = await captureCommandImpl("omarchy version", {
				env: omarchyEnv(env),
			});
		} catch {
			result = null;
		}
	}
	return omarchyVersion(result);
}

function isAtLeast(version, major, minor) {
	if (version === null) return false;
	if (version.major !== major) return version.major > major;
	return version.minor >= minor;
}

async function gateOmarchy({
	major,
	minor,
	refusal,
	captureCommandImpl = runCommandCapture,
	env = process.env,
	logImpl = log,
	versionResult,
}) {
	const version = await readOmarchyVersion({
		captureCommandImpl,
		env,
		versionResult,
	});
	if (isAtLeast(version, major, minor)) return { ok: true, ...version };

	logImpl.warning(refusal);
	return { ok: false, status: "refused", message: refusal };
}

export function checkOmarchyAtLeast({ major, minor = 0, ...options } = {}) {
	return gateOmarchy({
		...options,
		major,
		minor,
		refusal: omarchyRefusal(major, minor),
	});
}

export async function checkOmarchyV4(options = {}) {
	const result = await gateOmarchy({
		...options,
		major: 4,
		minor: 0,
		refusal: OMARCHY_V4_REFUSAL,
	});
	return result.ok ? { ok: true, major: result.major } : result;
}

/**
 * Check binary presence per operation via PATH lookup only (never `--help`:
 * `omarchy hyprland monitor --help` exits non-zero).
 */
export function probeOmarchyCapabilities({
	whichImpl = Bun.which,
	env = process.env,
} = {}) {
	const result = { missing: {} };
	for (const [name, binaries] of Object.entries(OMARCHY_CAPABILITIES)) {
		const missing = binaries.filter(
			(binary) => !whichImpl(binary, { PATH: env.PATH }),
		);
		result[name] = missing.length === 0;
		result.missing[name] = missing;
	}
	return result;
}

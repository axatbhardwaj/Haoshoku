import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { log } from "../common/utils.js";

// Ardia's factory session sets this true, so `ardia <url>` opens a Little
// Ardia popup instead of a tab in main Ardia inside special:browser-flux.
const SETTING = "openLinksInLittleArdia";

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * An explicit `home` stays isolated from the host's XDG_CONFIG_HOME so tests
 * never touch live config; otherwise honor an absolute XDG_CONFIG_HOME.
 */
function resolveConfigRoot({ home, configHome }) {
	if (configHome) return configHome;
	if (home) return path.join(home, ".config");
	const xdg = process.env.XDG_CONFIG_HOME;
	if (xdg?.startsWith("/")) return xdg;
	return path.join(homedir(), ".config");
}

function isUnsafe(stat, isExpectedType) {
	return stat !== undefined && (stat.isSymbolicLink() || !isExpectedType(stat));
}

function readConfig(configPath, fsImpl) {
	let parsed;
	try {
		parsed = JSON.parse(fsImpl.readFileSync(configPath, "utf8"));
	} catch {
		return null;
	}
	if (!isPlainObject(parsed)) return null;
	if (parsed.settings !== undefined && !isPlainObject(parsed.settings)) {
		return null;
	}
	return parsed;
}

function writeAtomically(ardiaDir, configPath, content, mode, fsImpl) {
	const tempPath = path.join(
		ardiaDir,
		`.config.json.${process.pid}.${Date.now()}.tmp`,
	);
	try {
		fsImpl.writeFileSync(tempPath, content, { flag: "wx", mode });
		fsImpl.renameSync(tempPath, configPath);
	} catch (error) {
		try {
			fsImpl.rmSync(tempPath, { force: true });
		} catch {
			// Best effort: never mask the original write error.
		}
		throw error;
	}
}

/**
 * Make external links open in main Ardia by setting
 * `settings.openLinksInLittleArdia: false` in Ardia's watched config.json.
 * Ardia applies the change live. Every other key, including any theme, is
 * preserved and never added.
 *
 * @param {{ home?: string, configHome?: string, fsImpl?: typeof fs }} opts
 * @returns {{ ok: boolean, changed: boolean, reason: string }}
 */
export function configureArdiaSettings({ home, configHome, fsImpl = fs } = {}) {
	const ardiaDir = path.join(resolveConfigRoot({ home, configHome }), "ardia");
	const configPath = path.join(ardiaDir, "config.json");

	const dirStat = fsImpl.lstatSync(ardiaDir, { throwIfNoEntry: false });
	// Stat the file only under a real directory; a non-directory parent
	// makes lstat throw ENOTDIR instead of reporting the unsafe target.
	const dirUnsafe = isUnsafe(dirStat, (stat) => stat.isDirectory());
	const fileStat =
		dirStat && !dirUnsafe
			? fsImpl.lstatSync(configPath, { throwIfNoEntry: false })
			: undefined;
	if (dirUnsafe || isUnsafe(fileStat, (stat) => stat.isFile())) {
		log.warning(`Skipped Ardia settings: unsafe target at ${configPath}`);
		return { ok: false, changed: false, reason: "unsafe-target" };
	}

	let existing = {};
	if (fileStat) {
		existing = readConfig(configPath, fsImpl);
		if (existing === null) {
			log.warning(`Skipped Ardia settings: invalid JSON in ${configPath}`);
			return { ok: false, changed: false, reason: "invalid-config" };
		}
		if (existing.settings?.[SETTING] === false) {
			return { ok: true, changed: false, reason: "unchanged" };
		}
	}

	fsImpl.mkdirSync(ardiaDir, { recursive: true });
	const next = {
		...existing,
		settings: { ...(existing.settings ?? {}), [SETTING]: false },
	};
	const mode = fileStat ? fileStat.mode & 0o777 : 0o644;
	writeAtomically(
		ardiaDir,
		configPath,
		`${JSON.stringify(next, null, 2)}\n`,
		mode,
		fsImpl,
	);
	log.success("Ardia opens external links in main Ardia");
	return { ok: true, changed: true, reason: "updated" };
}

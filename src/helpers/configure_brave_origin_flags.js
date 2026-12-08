import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { commandExists, log } from "../common/utils.js";

const SYSTEM_FLAGS_FILE = "/usr/share/omarchy/config/chrome-flags.conf";
const OVERRIDE_KEYS = ["extra", "disable"];

// Mirrors Omarchy's stock chrome-flags.conf for hosts where it is not on disk.
export const BUILTIN_BRAVE_ORIGIN_FLAGS = Object.freeze([
	"--ozone-platform=wayland",
	"--ozone-platform-hint=wayland",
	"--password-store=gnome-libsecret",
	"--enable-features=TouchpadOverscrollHistoryNavigation,OverlayScrollbar,AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,AcceleratedVideoEncoder",
	"--load-extension=/usr/share/omarchy/default/chromium/extensions/copy-url,/usr/share/omarchy/default/chromium/extensions/yt-dlp,/usr/share/omarchy/default/chromium/extensions/whatsapp-slim",
	"--no-default-browser-check",
	"--no-first-run",
]);

function parseFlags(text) {
	const lines = text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"));
	return [...new Set(lines)];
}

function readBaseFlags(files, fsImpl) {
	for (const file of files) {
		if (fsImpl.existsSync(file)) {
			return parseFlags(fsImpl.readFileSync(file, "utf8"));
		}
	}
	return [...BUILTIN_BRAVE_ORIGIN_FLAGS];
}

function isFlagList(value) {
	return (
		Array.isArray(value) &&
		value.every(
			(flag) =>
				typeof flag === "string" && flag.trim() !== "" && !/[\r\n]/.test(flag),
		)
	);
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidOverrides(value) {
	return (
		isPlainObject(value) &&
		Object.keys(value).every(
			(key) => OVERRIDE_KEYS.includes(key) && isFlagList(value[key]),
		)
	);
}

export const UNREADABLE_CONFIG = Symbol("unreadable ~/.haoshoku.json");

/**
 * Raw ~/.haoshoku.json text, null only when no entry exists, or
 * UNREADABLE_CONFIG for any other failure (dangling or looping links,
 * directories, permissions, I/O). Fails closed and never throws.
 */
export function readHaoshokuConfigText(home = homedir(), fsImpl = fs) {
	const configFile = path.join(home, ".haoshoku.json");
	try {
		if (!fsImpl.lstatSync(configFile, { throwIfNoEntry: false })) return null;
		return fsImpl.readFileSync(configFile, "utf8");
	} catch {
		return UNREADABLE_CONFIG;
	}
}

// Returns the overrides object, or null when the config must block the write.
function readOverrides(configText) {
	if (configText === null) return {};
	if (configText === UNREADABLE_CONFIG) {
		log.warning(
			"Unreadable ~/.haoshoku.json; leaving brave-origin-flags.conf unchanged.",
		);
		return null;
	}
	let config;
	try {
		config = JSON.parse(configText);
	} catch {
		log.warning(
			"Malformed ~/.haoshoku.json; leaving brave-origin-flags.conf unchanged.",
		);
		return null;
	}
	if (!isPlainObject(config)) {
		log.warning(
			"~/.haoshoku.json must contain an object; leaving brave-origin-flags.conf unchanged.",
		);
		return null;
	}
	const overrides = config.braveOriginFlags;
	if (overrides === undefined) return {};
	if (!isValidOverrides(overrides)) {
		log.warning(
			"Invalid braveOriginFlags in ~/.haoshoku.json (expected { extra?: string[], disable?: string[] }); leaving brave-origin-flags.conf unchanged.",
		);
		return null;
	}
	return overrides;
}

function isDisabled(flag, disable) {
	return disable.some(
		(entry) =>
			flag === entry || (!entry.includes("=") && flag.split("=")[0] === entry),
	);
}

function applyOverrides(base, { extra = [], disable = [] }) {
	const disabled = disable.map((entry) => entry.trim());
	const flags = base.filter((flag) => !isDisabled(flag, disabled));
	for (const flag of extra.map((entry) => entry.trim())) {
		if (!flags.includes(flag)) flags.push(flag);
	}
	return flags;
}

/**
 * Write ~/.config/brave-origin-flags.conf from Omarchy's stock Chrome flags
 * plus per-host `braveOriginFlags` overrides in ~/.haoshoku.json.
 */
export async function configureBraveOriginFlags({
	home = homedir(),
	systemFlagsFile = SYSTEM_FLAGS_FILE,
	fsImpl = fs,
	commandExistsImpl = commandExists,
	// readHaoshokuConfigText() result captured by the caller, so setup steps
	// that repair the file earlier cannot mask a malformed original.
	configText,
} = {}) {
	if (!(await commandExistsImpl("brave-origin"))) {
		log.info("Brave Origin not found. Skipping flags configuration.");
		return { changed: false, skipped: true };
	}

	const overrides = readOverrides(
		configText === undefined
			? readHaoshokuConfigText(home, fsImpl)
			: configText,
	);
	if (!overrides) return { changed: false, skipped: true };

	const base = readBaseFlags(
		[
			systemFlagsFile,
			path.join(
				home,
				".local",
				"share",
				"omarchy",
				"config",
				"chrome-flags.conf",
			),
		],
		fsImpl,
	);
	const content = `${applyOverrides(base, overrides).join("\n")}\n`;
	const outputFile = path.join(home, ".config", "brave-origin-flags.conf");
	if (
		fsImpl.lstatSync(outputFile, { throwIfNoEntry: false })?.isSymbolicLink()
	) {
		log.warning(
			"~/.config/brave-origin-flags.conf is a symlink; leaving it unchanged.",
		);
		return { changed: false, skipped: true };
	}

	if (
		fsImpl.existsSync(outputFile) &&
		fsImpl.readFileSync(outputFile, "utf8") === content
	) {
		return { changed: false, skipped: false };
	}

	fsImpl.mkdirSync(path.dirname(outputFile), { recursive: true });
	fsImpl.writeFileSync(outputFile, content);
	log.success("Brave Origin flags written.");
	return { changed: true, skipped: false };
}

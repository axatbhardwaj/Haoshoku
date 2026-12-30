import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT as PROJECT_ROOT_DEFAULT } from "../common/paths.js";

import { commandExists, log, safeCopyFile } from "../common/utils.js";
import {
	fixDarklineDesktopExec,
	isSafeUnquotedExecPath,
} from "./configure_darkline.js";

const HOME_DEFAULT = homedir();
const DEFAULTS_SECTION = "Default Applications";
const ADDED_SECTION = "Added Associations";
const DIRECTORY_TYPE = "inode/directory";
const PDF_TYPE = "application/pdf";
const DEFAULT_ENTRY = /^\s*([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/;
const RETIRED_DESKTOP_APP_HANDLERS = new Map([
	["x-scheme-handler/claude", new Set(["com.anthropic.Claude.desktop"])],
	["x-scheme-handler/codex", new Set(["chatgpt.desktop"])],
]);
const RETIRED_OWNED_LAUNCHERS = new Map([
	[
		"haoshoku-claude.desktop",
		[
			"[Desktop Entry]",
			"Type=Application",
			"Name=Haoshoku Claude",
			"Exec=claude-desktop",
			"X-KDE-Shortcuts=Meta+I",
			"NoDisplay=true",
			"",
		].join("\n"),
	],
]);
// Hyprland's xdg-mime and portal read this list before mimeapps.list.
const DESKTOP_MIMEAPPS = "hyprland-mimeapps.list";
const BROWSER_HANDLER = "haoshoku-browser.desktop";
const BROWSER_MIME_TYPES = new Set([
	"text/html",
	"x-scheme-handler/http",
	"x-scheme-handler/https",
	"x-scheme-handler/about",
	"x-scheme-handler/unknown",
]);
// omarchy-browser.desktop delegates back to mimeapps.list, so it stays.
const ROUTED_BROWSER_HANDLERS = new Set([
	BROWSER_HANDLER,
	"omarchy-browser.desktop",
]);
const RETIRED_DESKTOP_HANDLERS = [
	"zee5-hd.desktop",
	"crunchyroll-hd.desktop",
	"jiohotstar-hd.desktop",
	"primevideo-hd.desktop",
	"brave-dcokohelbbehjlcjjfmhfbpdgfjcoopf-Default.desktop",
	// Called the retired haoshoku-special-workspace helper.
	"twitch.desktop",
	// Replaced by the official Omarchy notion-desktop package.
	"notion-chromium.desktop",
];
const RETIRED_OMARCHY_WEBAPPS = [
	"Basecamp",
	"Discord",
	"Figma",
	"Fizzy",
	"GitHub",
	"Google Contacts",
	"Google Maps",
	"Google Messages",
	"Google Photos",
	"HEY",
	"ReAnime",
	"Twitch",
	"VOA Desk",
	"WhatsApp",
	"X",
	"YouTube",
	"Zoom",
];
const OMARCHY_WEBAPP_EXEC =
	/^Exec=.*(?:omarchy-launch-webapp|omarchy-webapp-handler)/m;

/**
 * Resolve the live and in-repo mimeapps.list paths from injected home +
 * projectRoot (defaults to real $HOME and the haoshoku project root).
 * Pulled out so tests can swap in temp dirs.
 *
 * @param {{ home?: string, projectRoot?: string }} opts
 */
function resolvePaths({
	home = HOME_DEFAULT,
	projectRoot = PROJECT_ROOT_DEFAULT,
} = {}) {
	return {
		home,
		liveFile: path.join(home, ".config", "mimeapps.list"),
		liveDir: path.join(home, ".config"),
		liveApplicationsDir: path.join(home, ".local", "share", "applications"),
		liveIconsDir: path.join(
			home,
			".local",
			"share",
			"icons",
			"hicolor",
			"256x256",
			"apps",
		),
		repoFile: path.join(projectRoot, "configs", "mimeapps", "mimeapps.list"),
		repoDir: path.join(projectRoot, "configs", "mimeapps"),
		repoApplicationsDir: path.join(
			projectRoot,
			"configs",
			"mimeapps",
			"applications",
		),
		repoScriptsDir: path.join(projectRoot, "configs", "scripts"),
	};
}

/** Whether `filePath` is an executable regular file (following symlinks). */
function isExecutableFile(filePath) {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

/** Whether `filePath` exists as a regular file (following symlinks). */
function isRegularFile(filePath) {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

/** Whether two files hold identical bytes; unreadable files never match. */
function filesMatch(a, b) {
	try {
		return fs.readFileSync(a).equals(fs.readFileSync(b));
	} catch {
		return false;
	}
}

/** Whether an executable `command` sits in a $PATH directory right now. */
function onPath(command, pathEnv = process.env.PATH ?? "") {
	return pathEnv
		.split(path.delimiter)
		.some((dir) => Boolean(dir) && isExecutableFile(path.join(dir, command)));
}

/**
 * Point the first Exec= line's leading token at `command`, leaving the rest
 * of that line and every other byte (including CRLF endings) unchanged.
 */
function withExecCommand(content, command) {
	const lines = content.split("\n");
	const index = lines.findIndex((line) => line.startsWith("Exec="));
	lines[index] = lines[index].replace(
		/^Exec=(\s*)\S+/,
		(_, space) => `Exec=${space}${command}`,
	);
	return lines.join("\n");
}

/** Write `content` to `dest` via a sibling temp file and atomic rename. */
function writeAtomic(dest, content, mode) {
	const temp = path.join(
		path.dirname(dest),
		`.${path.basename(dest)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
	);
	let created = false;
	try {
		// "wx" refuses a pre-existing temp path, symlink or not.
		const fd = fs.openSync(temp, "wx", mode);
		created = true;
		try {
			fs.writeFileSync(fd, content);
		} finally {
			fs.closeSync(fd);
		}
		fs.chmodSync(temp, mode);
		// rename replaces a symlinked destination instead of writing through it.
		fs.renameSync(temp, dest);
	} catch (error) {
		if (created) {
			try {
				fs.rmSync(temp, { force: true });
			} catch {
				// Best-effort cleanup; never mask the original error.
			}
		}
		throw error;
	}
}

/**
 * Deploy one repo .desktop entry. A bare Exec= command that Haoshoku manages
 * (or that already sits in ~/.local/bin) becomes its absolute ~/.local/bin
 * path, because xdg-mime and omarchy-cmd-default-browser reject entries whose
 * command is not on a minimal $PATH. Paths outside the conservative unquoted
 * Exec= allowlist stay bare, since Omarchy launchers and xdg-mime do not
 * implement Desktop Entry quoting or escaping. An installed managed script
 * that differs from the repo also stays bare: an older router may not survive
 * being launched by absolute path (Omarchy's private-flag matching, PATH-only
 * Flux fallback) until haoshoku --scripts replaces it.
 */
function deployDesktopEntry(sourcePath, liveApplicationsDir, repoScriptsDir) {
	const name = path.basename(sourcePath);
	let content = fs.readFileSync(sourcePath, "utf8");
	const execCommand = content
		.split("\n")
		.find((line) => line.startsWith("Exec="))
		?.slice("Exec=".length)
		.trim()
		.match(/^\S+/)?.[0];
	if (execCommand && path.basename(execCommand) === execCommand) {
		const localBinCommand = path.resolve(
			liveApplicationsDir,
			"..",
			"..",
			"bin",
			execCommand,
		);
		const repoScriptPath = path.join(repoScriptsDir, execCommand);
		const isManagedScript = isRegularFile(repoScriptPath);
		const hasLocalBin = isExecutableFile(localBinCommand);
		let expand = isManagedScript || hasLocalBin;
		if (isManagedScript && !hasLocalBin) {
			log.warning(
				`applications/${name} requires ${execCommand} in ~/.local/bin; also run haoshoku --scripts`,
			);
		} else if (
			isManagedScript &&
			!filesMatch(localBinCommand, repoScriptPath)
		) {
			expand = false;
			log.warning(
				`applications/${name} kept bare Exec= because ~/.local/bin/${execCommand} differs from the repo script; run haoshoku --scripts then haoshoku --mimeapps`,
			);
		} else if (!hasLocalBin && !onPath(execCommand)) {
			log.warning(
				`applications/${name} requires ${execCommand} in ~/.local/bin or on PATH`,
			);
		}
		if (expand && isSafeUnquotedExecPath(localBinCommand)) {
			content = withExecCommand(content, localBinCommand);
		}
	}
	writeAtomic(
		path.join(liveApplicationsDir, name),
		content,
		fs.statSync(sourcePath).mode & 0o777,
	);
	log.info(`Synced applications/${name}`);
}

function hasPlainDirectoryPath(home, dir) {
	let parent = home;
	for (const segment of path.relative(home, dir).split(path.sep)) {
		parent = path.join(parent, segment);
		if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory())
			return false;
	}
	return true;
}

function unlinkRegularFile(file, expected) {
	const info = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!info?.isFile()) return false;
	if (expected && (info.dev !== expected.dev || info.ino !== expected.ino))
		return false;
	try {
		fs.unlinkSync(file);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

function pruneOmarchyWebapps({ home, liveApplicationsDir, liveIconsDir }) {
	if (!hasPlainDirectoryPath(home, liveApplicationsDir)) return;
	const legacyIconsDir = path.join(liveApplicationsDir, "icons");
	const hasLegacyIcons = hasPlainDirectoryPath(home, legacyIconsDir);
	const hasHicolorIcons = hasPlainDirectoryPath(home, liveIconsDir);

	for (const name of RETIRED_OMARCHY_WEBAPPS) {
		const desktop = path.join(liveApplicationsDir, `${name}.desktop`);
		const info = fs.lstatSync(desktop, { throwIfNoEntry: false });
		if (info) {
			if (!info.isFile()) continue;
			let content;
			try {
				content = fs.readFileSync(desktop, {
					encoding: "utf8",
					flag:
						fs.constants.O_RDONLY |
						fs.constants.O_NOFOLLOW |
						fs.constants.O_NONBLOCK,
				});
			} catch (error) {
				if (error.code === "ENOENT" || error.code === "ELOOP") continue;
				throw error;
			}
			if (
				!OMARCHY_WEBAPP_EXEC.test(content) ||
				!unlinkRegularFile(desktop, info)
			)
				continue;
			log.info(`Removed retired Omarchy web app applications/${name}.desktop`);
		}

		// The managed WhatsApp launcher still uses the installed icon.
		if (name === "WhatsApp") continue;
		if (hasLegacyIcons)
			unlinkRegularFile(path.join(legacyIconsDir, `${name}.png`));
		// Orphans in hicolor may belong to another application.
		if (info && hasHicolorIcons) {
			const slug = name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");
			unlinkRegularFile(path.join(liveIconsDir, `${name}.png`));
			if (slug !== name)
				unlinkRegularFile(path.join(liveIconsDir, `${slug}.png`));
		}
	}
}

/**
 * Remove retired Haoshoku-generated launchers only when the destination is a
 * regular non-symlink file inside a plain directory path whose contents match
 * the exact generated entry. Custom overrides, symlinks and backups stay intact.
 */
export function pruneRetiredOwnedLaunchers({ home, liveApplicationsDir }) {
	if (!hasPlainDirectoryPath(home, liveApplicationsDir)) return;
	for (const [name, expectedContent] of RETIRED_OWNED_LAUNCHERS) {
		const target = path.join(liveApplicationsDir, name);
		const info = fs.lstatSync(target, { throwIfNoEntry: false });
		if (!info?.isFile()) continue;
		let content;
		try {
			content = fs.readFileSync(target, {
				encoding: "utf8",
				flag:
					fs.constants.O_RDONLY |
					fs.constants.O_NOFOLLOW |
					fs.constants.O_NONBLOCK,
			});
		} catch (error) {
			if (error?.code === "ENOENT" || error?.code === "ELOOP") continue;
			throw error;
		}
		if (content.replace(/\r\n/g, "\n") !== expectedContent) continue;
		if (unlinkRegularFile(target, info)) {
			log.info(`Removed retired owned launcher applications/${name}`);
		}
	}
}

function syncDesktopHandlers(paths) {
	const { repoApplicationsDir, liveApplicationsDir, repoScriptsDir } = paths;
	pruneOmarchyWebapps(paths);
	pruneRetiredOwnedLaunchers(paths);
	for (const desktop of RETIRED_DESKTOP_HANDLERS) {
		const retiredPath = path.join(liveApplicationsDir, desktop);
		if (fs.existsSync(retiredPath)) {
			fs.rmSync(retiredPath, { force: true });
			log.info(`Removed retired applications/${desktop}`);
		}
	}

	if (!fs.existsSync(repoApplicationsDir)) return;

	fs.mkdirSync(liveApplicationsDir, { recursive: true });
	for (const entry of fs.readdirSync(repoApplicationsDir, {
		withFileTypes: true,
	})) {
		if (!entry.isFile() || !entry.name.endsWith(".desktop")) continue;
		deployDesktopEntry(
			path.join(repoApplicationsDir, entry.name),
			liveApplicationsDir,
			repoScriptsDir,
		);
	}
}

/** Section name for a `[Section]` header line (CRLF/whitespace tolerant), else null. */
function sectionName(line) {
	return (
		line
			.trim()
			.match(/^\[(.*)\]$/)?.[1]
			.trim() ?? null
	);
}

/** Index of each matching entry in [Default Applications]. */
function defaultEntries(lines, mimeType) {
	const indexes = [];
	let inDefaults = false;
	lines.forEach((line, index) => {
		const section = sectionName(line);
		if (section !== null) inDefaults = section === DEFAULTS_SECTION;
		else if (inDefaults && line.match(DEFAULT_ENTRY)?.[1] === mimeType)
			indexes.push(index);
	});
	return indexes;
}

/** The handler in [Default Applications], or null. */
function defaultHandler(content, mimeType) {
	const lines = content.split("\n");
	const [first] = defaultEntries(lines, mimeType);
	return first === undefined
		? null
		: lines[first].match(DEFAULT_ENTRY)[2] || null;
}

/**
 * Set a [Default Applications] handler, or remove it when
 * `handler` is null. Replaces the first entry in place, inserts one after the
 * section header (creating the section) when absent, and leaves every other
 * line byte-identical.
 */
function withDefaultHandler(content, mimeType, handler) {
	const lines = content.split("\n");
	const [first, ...duplicates] = defaultEntries(lines, mimeType);
	const entry = handler === null ? null : `${mimeType}=${handler}`;
	const ending = (line) => (line.endsWith("\r") ? "\r" : "");
	if (first !== undefined) {
		if (entry === null) duplicates.unshift(first);
		else lines[first] = entry + ending(lines[first]);
		for (const index of duplicates.reverse()) lines.splice(index, 1);
		return lines.join("\n");
	}
	if (entry === null) return content;
	const header = lines.findIndex(
		(line) => sectionName(line) === DEFAULTS_SECTION,
	);
	if (header !== -1) {
		lines.splice(header + 1, 0, entry + ending(lines[header]));
		return lines.join("\n");
	}
	return `[${DEFAULTS_SECTION}]\n${entry}\n${content ? `\n${content}` : ""}`;
}

/**
 * Point each [Default Applications] browser entry whose first handler is not
 * a routed one at haoshoku-browser.desktop. Every other line, including empty
 * values, comments and other sections, stays byte-identical.
 */
function withRoutedBrowserHandlers(content) {
	let inDefaults = false;
	return content
		.split("\n")
		.map((line) => {
			const section = sectionName(line);
			if (section !== null) {
				inDefaults = section === DEFAULTS_SECTION;
				return line;
			}
			const match = inDefaults && line.match(DEFAULT_ENTRY);
			if (!match || !BROWSER_MIME_TYPES.has(match[1])) return line;
			const first = match[2].split(";")[0].trim();
			if (!first || ROUTED_BROWSER_HANDLERS.has(first)) return line;
			const ending = line.endsWith("\r") ? "\r" : "";
			return `${match[1]}=${BROWSER_HANDLER}${ending}`;
		})
		.join("\n");
}

/** Copy `content` to `dest` through a staging file and safeCopyFile. */
function writeStaged(liveDir, dest, content, copyOptions, mode) {
	const stagingDir = fs.mkdtempSync(path.join(liveDir, ".mimeapps-"));
	try {
		const stagedFile = path.join(stagingDir, path.basename(dest));
		fs.writeFileSync(stagedFile, content);
		if (mode !== undefined) fs.chmodSync(stagedFile, mode);
		safeCopyFile(stagedFile, dest, copyOptions);
	} finally {
		fs.rmSync(stagingDir, { recursive: true, force: true });
	}
}

/**
 * Remove retired Claude/Codex desktop app handlers from [Default Applications]
 * and [Added Associations] while leaving custom overrides, claude-cli and all
 * unrelated lines byte-identical.
 */
function withoutRetiredDesktopAppHandlers(content) {
	let section = null;
	const output = [];
	for (const line of content.split("\n")) {
		const header = sectionName(line);
		if (header !== null) {
			section = header;
			output.push(line);
			continue;
		}
		if (section !== DEFAULTS_SECTION && section !== ADDED_SECTION) {
			output.push(line);
			continue;
		}
		const match = line.match(DEFAULT_ENTRY);
		const retired = match && RETIRED_DESKTOP_APP_HANDLERS.get(match[1]);
		if (!retired) {
			output.push(line);
			continue;
		}
		const rawValue = match[2];
		const hadTrailingSemi = rawValue.endsWith(";");
		const entries = rawValue
			.split(";")
			.map((item) => item.trim())
			.filter(Boolean);
		const kept = entries.filter((item) => !retired.has(item));
		if (kept.length === entries.length) {
			output.push(line);
			continue;
		}
		if (kept.length === 0) continue;
		const ending = line.endsWith("\r") ? "\r" : "";
		output.push(
			`${match[1]}=${kept.join(";")}${hadTrailingSemi ? ";" : ""}${ending}`,
		);
	}
	return output.join("\n");
}

function extractSectionSchemeValues(content, targetSection, mimeType) {
	let section = null;
	const items = [];
	const seen = new Set();
	let trailingSemi = false;
	for (const line of content.split("\n")) {
		const header = sectionName(line);
		if (header !== null) {
			section = header;
			continue;
		}
		if (section !== targetSection) continue;
		const match = line.match(DEFAULT_ENTRY);
		if (!match || match[1] !== mimeType) continue;
		if (match[2].endsWith(";")) trailingSemi = true;
		for (const entry of match[2]
			.split(";")
			.map((item) => item.trim())
			.filter(Boolean)) {
			if (!seen.has(entry)) {
				seen.add(entry);
				items.push(entry);
			}
		}
	}
	return { items, trailingSemi };
}

function mergeSectionSchemeValues(content, targetSection, mimeType, liveValue) {
	if (liveValue.items.length === 0) return content;
	const cr = content.includes("\r\n") ? "\r" : "";
	const lines = content.split("\n");
	let section = null;
	const matches = [];
	let firstSectionHeader = -1;
	for (let index = 0; index < lines.length; index++) {
		const header = sectionName(lines[index]);
		if (header !== null) {
			section = header;
			if (section === targetSection && firstSectionHeader === -1) {
				firstSectionHeader = index;
			}
			continue;
		}
		if (section !== targetSection) continue;
		const match = lines[index].match(DEFAULT_ENTRY);
		if (match && match[1] === mimeType) {
			matches.push(index);
		}
	}
	const formattedValue = `${liveValue.items.join(";")}${liveValue.trailingSemi ? ";" : ""}`;
	if (matches.length > 0) {
		const first = matches[0];
		const ending = lines[first].endsWith("\r") ? "\r" : "";
		lines[first] = `${mimeType}=${formattedValue}${ending}`;
		for (const extra of matches.slice(1).reverse()) {
			lines.splice(extra, 1);
		}
		return lines.join("\n");
	}

	const formatted = `${mimeType}=${formattedValue}${cr}`;
	if (firstSectionHeader !== -1) {
		let insertAt = lines.length;
		for (let index = firstSectionHeader + 1; index < lines.length; index++) {
			if (sectionName(lines[index]) !== null) {
				insertAt = index;
				break;
			}
		}
		while (
			insertAt > firstSectionHeader + 1 &&
			lines[insertAt - 1].trim() === ""
		) {
			insertAt -= 1;
		}
		lines.splice(insertAt, 0, formatted);
		return lines.join("\n");
	}

	const hasTrailingNewline = content.endsWith("\n");
	if (hasTrailingNewline) lines.pop();
	if (lines.length > 0 && lines[lines.length - 1].trim() !== "") {
		lines.push(cr);
	}
	lines.push(`[${targetSection}]${cr}`, formatted);
	if (hasTrailingNewline) lines.push("");
	return lines.join("\n");
}

/**
 * Preserve custom non-retired Claude/Codex scheme overrides from the live
 * mimeapps.list when syncing the portable repo file.
 */
function preserveCustomRetiredSchemeHandlers(content, liveContent) {
	if (!liveContent) return content;
	const sanitizedLive = withoutRetiredDesktopAppHandlers(liveContent);
	let next = content;
	for (const targetSection of [DEFAULTS_SECTION, ADDED_SECTION]) {
		for (const mimeType of RETIRED_DESKTOP_APP_HANDLERS.keys()) {
			const liveValue = extractSectionSchemeValues(
				sanitizedLive,
				targetSection,
				mimeType,
			);
			next = mergeSectionSchemeValues(next, targetSection, mimeType, liveValue);
		}
	}
	return next;
}

/**
 * Hyprland's overrides win over mimeapps.list. Update explicit browser,
 * retired desktop-app and PDF defaults in that file when applicable.
 */
function reconcileDesktopOverrides(liveDir, pdfOnly, pdfHandler) {
	const file = path.join(liveDir, DESKTOP_MIMEAPPS);
	if (!fs.existsSync(file)) return;
	const current = fs.readFileSync(file, "utf8");
	let next = pdfOnly
		? current
		: withoutRetiredDesktopAppHandlers(withRoutedBrowserHandlers(current));
	const desktopPdf = defaultHandler(next, PDF_TYPE);
	if (pdfHandler && desktopPdf && desktopPdf !== pdfHandler) {
		next = withDefaultHandler(next, PDF_TYPE, pdfHandler);
	}
	if (next === current) return;
	// Atomic rename replaces a symlink instead of writing through it.
	writeStaged(liveDir, file, next, { atomic: true });
	log.info(`Synced default handlers in ${DESKTOP_MIMEAPPS}`);
}

/**
 * The repo directory handler (folio.desktop) belongs to Omarchy hosts only;
 * other desktops keep whatever handler they already had.
 */
async function resolveIsOmarchy({
	isOmarchy,
	detectOmarchyImpl = () => commandExists("omarchy"),
}) {
	return isOmarchy ?? (await detectOmarchyImpl());
}

function readIfExists(file) {
	return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

/**
 * Deploy configs/mimeapps/mimeapps.list → ~/.config/mimeapps.list and any
 * repo-authored .desktop handlers → ~/.local/share/applications/.
 *
 * Creates ~/.config/ if missing. If the repo source file is absent, logs a
 * warning and skips (partial-sync is intentional — no error thrown).
 * Off Omarchy, the live inode/directory handler replaces the repo's one.
 * An existing ~/.config/hyprland-mimeapps.list keeps Omarchy's router but
 * has any other browser default pointed at haoshoku-browser.desktop.
 * Workers without a runnable browser may deploy just the PDF association.
 *
 * @param {{ home?: string, projectRoot?: string, isOmarchy?: boolean, detectOmarchyImpl?: () => Promise<boolean>, pdfOnly?: boolean }} opts
 */
export async function syncMimeappsConfig(opts = {}) {
	const paths = resolvePaths(opts);
	const { liveFile, liveDir, repoFile } = paths;

	const repair = fixDarklineDesktopExec({ home: opts.home });
	if (!repair.ok)
		log.warning(`Darkline launcher repair skipped (${repair.reason}).`);

	if (!fs.existsSync(repoFile)) {
		log.warning(`No mimeapps.list source found at ${repoFile} — skipping`);
		return;
	}

	const repoContent = fs.readFileSync(repoFile, "utf8");
	const pdfHandler = defaultHandler(repoContent, PDF_TYPE);
	if (opts.pdfOnly && !pdfHandler) return;

	fs.mkdirSync(liveDir, { recursive: true });
	const repoMode = fs.statSync(repoFile).mode & 0o666;
	if (opts.pdfOnly) {
		const current = readIfExists(liveFile);
		const content = withDefaultHandler(current, PDF_TYPE, pdfHandler);
		if (content !== current) {
			writeStaged(liveDir, liveFile, content, { atomic: true }, repoMode);
		}
	} else {
		const isOmarchy = await resolveIsOmarchy(opts);
		const liveContent = readIfExists(liveFile);
		let content = withoutRetiredDesktopAppHandlers(repoContent);
		if (!isOmarchy) {
			content = withDefaultHandler(
				content,
				DIRECTORY_TYPE,
				defaultHandler(liveContent, DIRECTORY_TYPE),
			);
		}
		content = preserveCustomRetiredSchemeHandlers(content, liveContent);
		if (isOmarchy && content === repoContent) {
			safeCopyFile(repoFile, liveFile, { atomic: true });
		} else {
			writeStaged(liveDir, liveFile, content, { atomic: true }, repoMode);
		}
	}
	reconcileDesktopOverrides(liveDir, opts.pdfOnly, pdfHandler);
	if (!opts.pdfOnly) {
		syncDesktopHandlers(paths);
	}
	log.success("mimeapps.list synced to ~/.config/");
}

/**
 * Snapshot ~/.config/mimeapps.list → configs/mimeapps/mimeapps.list.
 * Repo-authored .desktop handlers are intentionally not backed up from the
 * live system; they are managed assets, not user-edited runtime state.
 *
 * Creates the repo dir if missing. If the live file is absent, logs a
 * warning and skips. Off Omarchy, the repo keeps its own inode/directory
 * handler so a local file manager never leaks into the shared defaults.
 *
 * @param {{ home?: string, projectRoot?: string, isOmarchy?: boolean, detectOmarchyImpl?: () => Promise<boolean> }} opts
 */
export async function backupMimeappsConfig(opts = {}) {
	const { liveFile, repoFile, repoDir } = resolvePaths(opts);

	if (!fs.existsSync(liveFile)) {
		log.warning(`No live mimeapps.list found at ${liveFile} — skipping`);
		return;
	}

	const liveStat = fs.statSync(liveFile);
	const repoStat = fs.statSync(repoFile, { throwIfNoEntry: false });
	if (
		repoStat &&
		liveStat.dev === repoStat.dev &&
		liveStat.ino === repoStat.ino
	) {
		throw new Error(
			`Refusing to back up mimeapps.list because ${liveFile} and ${repoFile} resolve to the same file`,
		);
	}

	fs.mkdirSync(repoDir, { recursive: true });
	const liveContent = withoutRetiredDesktopAppHandlers(
		fs.readFileSync(liveFile, "utf8"),
	);
	const next = (await resolveIsOmarchy(opts))
		? liveContent
		: withDefaultHandler(
				liveContent,
				DIRECTORY_TYPE,
				defaultHandler(readIfExists(repoFile), DIRECTORY_TYPE),
			);
	const repoLstat = fs.lstatSync(repoFile, { throwIfNoEntry: false });
	const backupMode =
		(repoLstat?.isFile() && repoStat
			? repoStat.mode & liveStat.mode
			: liveStat.mode) & 0o666;
	writeAtomic(repoFile, next, backupMode);
	log.success("mimeapps.list backed up to configs/mimeapps/");
}

/** Alias used by OS setup flows; deploys the portable MIME/app handler defaults. */
export async function configureMimeapps(opts = {}) {
	await syncMimeappsConfig(opts);
}

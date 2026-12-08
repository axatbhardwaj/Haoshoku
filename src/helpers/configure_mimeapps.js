import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT as PROJECT_ROOT_DEFAULT } from "../common/paths.js";

import { commandExists, log, safeCopyFile } from "../common/utils.js";

const HOME_DEFAULT = homedir();
const DEFAULTS_SECTION = "Default Applications";
const DIRECTORY_ENTRY = /^\s*inode\/directory\s*=\s*(.*?)\s*$/;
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
		liveFile: path.join(home, ".config", "mimeapps.list"),
		liveDir: path.join(home, ".config"),
		liveApplicationsDir: path.join(home, ".local", "share", "applications"),
		repoFile: path.join(projectRoot, "configs", "mimeapps", "mimeapps.list"),
		repoDir: path.join(projectRoot, "configs", "mimeapps"),
		repoApplicationsDir: path.join(
			projectRoot,
			"configs",
			"mimeapps",
			"applications",
		),
	};
}

function syncDesktopHandlers(repoApplicationsDir, liveApplicationsDir) {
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
		const sourcePath = path.join(repoApplicationsDir, entry.name);
		const execLine = fs
			.readFileSync(sourcePath, "utf8")
			.split("\n")
			.find((line) => line.startsWith("Exec="));
		const execCommand = execLine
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
			if (!fs.existsSync(localBinCommand)) {
				log.warning(
					`applications/${entry.name} requires ${execCommand} in ~/.local/bin; also run haoshoku --scripts`,
				);
			}
		}
		fs.copyFileSync(sourcePath, path.join(liveApplicationsDir, entry.name));
		log.info(`Synced applications/${entry.name}`);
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

/** Index of each [Default Applications] inode/directory entry. */
function directoryEntries(lines) {
	const indexes = [];
	let inDefaults = false;
	lines.forEach((line, index) => {
		const section = sectionName(line);
		if (section !== null) inDefaults = section === DEFAULTS_SECTION;
		else if (inDefaults && DIRECTORY_ENTRY.test(line)) indexes.push(index);
	});
	return indexes;
}

/** The [Default Applications] inode/directory handler, or null. */
function directoryHandler(content) {
	const lines = content.split("\n");
	const [first] = directoryEntries(lines);
	return first === undefined
		? null
		: lines[first].match(DIRECTORY_ENTRY)[1] || null;
}

/**
 * Set the [Default Applications] inode/directory handler, or remove it when
 * `handler` is null. Replaces the first entry in place, inserts one after the
 * section header (creating the section) when absent, and leaves every other
 * line byte-identical.
 */
function withDirectoryHandler(content, handler) {
	const lines = content.split("\n");
	const [first, ...duplicates] = directoryEntries(lines);
	const entry = handler === null ? null : `inode/directory=${handler}`;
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
 *
 * @param {{ home?: string, projectRoot?: string, isOmarchy?: boolean, detectOmarchyImpl?: () => Promise<boolean> }} opts
 */
export async function syncMimeappsConfig(opts = {}) {
	const {
		liveFile,
		liveDir,
		liveApplicationsDir,
		repoFile,
		repoApplicationsDir,
	} = resolvePaths(opts);

	if (!fs.existsSync(repoFile)) {
		log.warning(`No mimeapps.list source found at ${repoFile} — skipping`);
		return;
	}

	fs.mkdirSync(liveDir, { recursive: true });
	if (await resolveIsOmarchy(opts)) {
		safeCopyFile(repoFile, liveFile);
	} else {
		const content = withDirectoryHandler(
			fs.readFileSync(repoFile, "utf8"),
			directoryHandler(readIfExists(liveFile)),
		);
		const stagingDir = fs.mkdtempSync(path.join(liveDir, ".mimeapps-"));
		try {
			const stagedFile = path.join(stagingDir, "mimeapps.list");
			fs.writeFileSync(stagedFile, content);
			safeCopyFile(stagedFile, liveFile);
		} finally {
			fs.rmSync(stagingDir, { recursive: true, force: true });
		}
	}
	syncDesktopHandlers(repoApplicationsDir, liveApplicationsDir);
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

	fs.mkdirSync(repoDir, { recursive: true });
	if (await resolveIsOmarchy(opts)) {
		fs.copyFileSync(liveFile, repoFile);
	} else {
		fs.writeFileSync(
			repoFile,
			withDirectoryHandler(
				fs.readFileSync(liveFile, "utf8"),
				directoryHandler(readIfExists(repoFile)),
			),
		);
	}
	log.success("mimeapps.list backed up to configs/mimeapps/");
}

/** Alias used by OS setup flows; deploys the portable MIME/app handler defaults. */
export async function configureMimeapps(opts = {}) {
	await syncMimeappsConfig(opts);
}

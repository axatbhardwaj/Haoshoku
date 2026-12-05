import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT as PROJECT_ROOT_DEFAULT } from "../common/paths.js";

import { commandExists, log, safeCopyFile } from "../common/utils.js";

const HOME_DEFAULT = homedir();
const DIRECTORY_KEY = "inode/directory=";
const RETIRED_DESKTOP_HANDLERS = [
	"zee5-hd.desktop",
	"crunchyroll-hd.desktop",
	"jiohotstar-hd.desktop",
	"primevideo-hd.desktop",
	"brave-dcokohelbbehjlcjjfmhfbpdgfjcoopf-Default.desktop",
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

/** The [Default Applications] inode/directory line, or null. */
function directoryHandler(content) {
	let inDefaults = false;
	for (const line of content.split("\n")) {
		if (line.startsWith("[")) inDefaults = line === "[Default Applications]";
		else if (inDefaults && line.startsWith(DIRECTORY_KEY)) return line;
	}
	return null;
}

/**
 * Swap the [Default Applications] inode/directory line for `handler`, dropping
 * it when `handler` is null. Only the repo's existing line position is used,
 * so a file without one stays byte-identical.
 */
function withDirectoryHandler(content, handler) {
	let inDefaults = false;
	return content
		.split("\n")
		.flatMap((line) => {
			if (line.startsWith("[")) inDefaults = line === "[Default Applications]";
			else if (inDefaults && line.startsWith(DIRECTORY_KEY))
				return handler === null ? [] : [handler];
			return [line];
		})
		.join("\n");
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

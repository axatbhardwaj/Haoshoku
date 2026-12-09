import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT } from "../common/paths.js";
import {
	exportCodexStatusLine,
	writeCodexStatusLine,
} from "./codex_status_line.js";
import { log, runCommand } from "../common/utils.js";

const HOME = homedir();
const CUSTOM_CODEX_DIR = path.join(PROJECT_ROOT, "configs", "codex");
const CODEX_NPM_PACKAGE = "@openai/codex";

// Agent instructions live in configs/agent-profile/PROFILE.md (--agents).
// Codex-specific reproducible config is only status-line.toml.
export const CODEX_PERSONAL_FILES = [];

/** Resolve where a CODEX_PERSONAL_FILES entry lives on a given $HOME (inside ~/.codex/). */
function codexFilePath(src, home = HOME) {
	return path.join(home, ".codex", src);
}

function defaultCommandExists(cmd) {
	return Bun.which(cmd) !== null;
}

/** Install Codex CLI if not already present. */
export async function installCodex({
	commandExists = defaultCommandExists,
	run = runCommand,
} = {}) {
	if (commandExists("codex")) {
		log.info("Codex CLI already installed.");
		return { ok: true, reason: "already installed" };
	}

	log.info("Installing Codex CLI...");
	if (!(await run(`bun install -g ${CODEX_NPM_PACKAGE}`))) {
		return { ok: false, reason: "install command failed" };
	}
	return { ok: true, reason: "installed" };
}

/** Deploy Codex-specific config (status line) from the Haoshoku template to ~/.codex/. */
export async function syncCodexConfig(options = {}) {
	const { srcDir = CUSTOM_CODEX_DIR, codexHome = HOME } = options;
	const codexDir = path.join(codexHome, ".codex");

	log.info("Syncing Codex config...");
	fs.mkdirSync(codexDir, { recursive: true });

	const statusBundle = path.join(srcDir, "status-line.toml");
	if (fs.existsSync(statusBundle)) {
		writeCodexStatusLine(path.join(codexDir, "config.toml"), statusBundle);
		log.info("Synced native Codex status line");
	}

	log.success("Codex config synced.");
}

/** Export Codex-specific config (status line) from ~/.codex/ to configs/codex/. */
export async function backupCodexConfig(options = {}) {
	const { srcDir = CUSTOM_CODEX_DIR, codexHome = HOME } = options;

	log.info("Backing up Codex config...");
	fs.mkdirSync(srcDir, { recursive: true });

	const liveConfig = codexFilePath("config.toml", codexHome);
	if (fs.existsSync(liveConfig)) {
		const statusLine = exportCodexStatusLine(
			fs.readFileSync(liveConfig, "utf8"),
		);
		if (statusLine !== null) {
			fs.writeFileSync(path.join(srcDir, "status-line.toml"), statusLine);
			log.info("Backed up native Codex status line");
		}
	}

	log.success("Codex config backed up to configs/codex/");
}

/** Install Codex CLI and deploy config (used by OS setup scripts). */
export async function configureCodex(options = {}) {
	const { installOptions, ...syncOptions } = options;
	const result = await installCodex(installOptions);
	if (!result.ok) return result;
	await syncCodexConfig(syncOptions);
	return result;
}

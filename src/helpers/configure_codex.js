import { log, runCommand } from "../common/utils.js";

const CODEX_NPM_PACKAGE = "@openai/codex";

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

export function configureCodex({ installOptions } = {}) {
	return installCodex(installOptions);
}

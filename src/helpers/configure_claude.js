import { log, runCommand } from "../common/utils.js";

const CLAUDE_INSTALL_URL = "https://claude.ai/install.sh";

function commandExists(cmd) {
	return Bun.which(cmd) !== null;
}

export async function installClaude({
	commandExists: commandExistsImpl = commandExists,
	run: runImpl = runCommand,
} = {}) {
	if (commandExistsImpl("claude")) {
		log.info("Claude Code already installed.");
		return { ok: true, reason: "already installed" };
	}

	log.info("Installing Claude Code...");
	if (!(await runImpl(`curl -fsSL ${CLAUDE_INSTALL_URL} | bash`))) {
		return { ok: false, reason: "install command failed" };
	}
	return { ok: true, reason: "installed" };
}

export function configureClaude({ installOptions } = {}) {
	return installClaude(installOptions);
}

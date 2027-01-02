import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { spawn } from "bun";

import { log, runCommand } from "../common/utils.js";

// Lets `haoshoku-gaming-workspace place` lift the kernel's split-lock penalty for the
// length of a game launch without a password prompt. The rule names the two exact
// sysctl invocations the wrapper makes and nothing else, so it cannot be used to set
// any other kernel parameter.
export const SPLIT_LOCK_SUDOERS_FILE = "/etc/sudoers.d/haoshoku-split-lock";

const SYSCTL = "/usr/bin/sysctl -q -w kernel.split_lock_mitigate";
const USERNAME_RE = /^[a-z_][a-z0-9_-]*$/;

export function splitLockSudoersRule(username) {
	if (!USERNAME_RE.test(username)) {
		throw new TypeError(`Refusing unexpected username: ${username}`);
	}
	return [
		"# Managed by Haoshoku: lets haoshoku-gaming-workspace lift the split-lock",
		"# penalty while a game runs and restore it afterwards.",
		`${username} ALL=(root) NOPASSWD: ${SYSCTL}=0, ${SYSCTL}=1`,
		"",
	].join("\n");
}

function spawnWithoutOutput(argv, options) {
	const { exited } = spawn(argv, {
		...options,
		stdout: "ignore",
		stderr: "ignore",
	});
	// Give runCommand empty streams so its run log cannot capture this output.
	return { exited, stdout: [], stderr: [] };
}

export async function configureSplitLockSudoers({
	username = userInfo().username,
	tmpDir = tmpdir(),
	fsImpl = fs,
	runCommandImpl = runCommand,
	nonInteractiveSudo = false,
} = {}) {
	const sudo = nonInteractiveSudo ? ["sudo", "-n"] : ["sudo"];
	// The sudoers includedir skips dotted names until the final rename.
	const rootStage = path.join(
		path.dirname(SPLIT_LOCK_SUDOERS_FILE),
		`.${path.basename(SPLIT_LOCK_SUDOERS_FILE)}.new.${process.pid}.${randomBytes(8).toString("hex")}`,
	);
	const stageDir = fsImpl.mkdtempSync(path.join(tmpDir, "haoshoku-sudoers-"));
	const stage = path.join(stageDir, "haoshoku-split-lock");
	let rootStagePending = false;

	try {
		fsImpl.chmodSync(stageDir, 0o700);
		fsImpl.writeFileSync(stage, splitLockSudoersRule(username), {
			mode: 0o600,
			flag: "wx",
		});

		rootStagePending = true;
		if (
			!(await runCommandImpl([
				...sudo,
				"install",
				"-o",
				"root",
				"-g",
				"root",
				"-m",
				"0440",
				stage,
				rootStage,
			]))
		) {
			log.warning("Could not stage the split-lock sudoers rule.");
			return false;
		}
		if (
			!(await runCommandImpl([...sudo, "visudo", "-qcf", rootStage], {
				stdout: "ignore",
				stderr: "ignore",
				spawnImpl: spawnWithoutOutput,
			}))
		) {
			log.warning(
				"visudo rejected the split-lock sudoers rule; not installed.",
			);
			return false;
		}
		if (
			!(await runCommandImpl([
				...sudo,
				"mv",
				"-fT",
				rootStage,
				SPLIT_LOCK_SUDOERS_FILE,
			]))
		) {
			log.warning("Could not install the split-lock sudoers rule.");
			return false;
		}
		rootStagePending = false;

		log.success(
			"Games launched through haoshoku-gaming-workspace now run without the split-lock penalty.",
		);
		return true;
	} finally {
		try {
			if (rootStagePending)
				await runCommandImpl([...sudo, "rm", "-f", rootStage]);
		} catch {
			log.warning("Could not remove the staged split-lock sudoers rule.");
		} finally {
			fsImpl.rmSync(stageDir, { recursive: true, force: true });
		}
	}
}

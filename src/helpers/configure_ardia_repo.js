import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT } from "../common/paths.js";
import { log, runCommand, runCommandCapture } from "../common/utils.js";

const FINGERPRINT = "A7B4D2851BB44561DD10C03B484742F0A39B0332";
const KEY_URL = "https://ardia.dev/arch/ardia.asc";
const HOOK = "omarchy/hooks/pre-refresh-pacman.d/haoshoku-ardia-repo";

export function hasArdiaRepoSection(text) {
	return /^\s*\[ardia(?:-nightly)?\]\s*$/m.test(text);
}

// Each primary must have its own fingerprint. A subkey cannot satisfy the pin.
export function parseGpgPrimaryFingerprints(output) {
	const fingerprints = [];
	let primary = false;
	for (const line of output.split("\n")) {
		const fields = line.split(":");
		switch (fields[0]) {
			case "pub":
				if (["r", "e", "d", "i", "n"].includes(fields[1])) return [];
				// GnuPG 2.x reports a disabled key as "D" in field 12.
				if (fields[11]?.includes("D")) return [];
				primary = true;
				fingerprints.push(null);
				break;
			case "sub":
				primary = false;
				break;
			case "rvs":
			case "sec":
			case "ssb":
				return [];
			case "fpr":
				if (!fingerprints.length) return [];
				if (primary) {
					if (fingerprints.at(-1) !== null || !fields[9]) return [];
					fingerprints[fingerprints.length - 1] = fields[9];
				}
				break;
		}
	}
	return fingerprints.includes(null) ? [] : fingerprints;
}

function matchesPin({ exitCode, stdout }) {
	if (exitCode !== 0) return false;
	const keys = parseGpgPrimaryFingerprints(stdout);
	return keys.length === 1 && keys[0] === FINGERPRINT;
}

async function locallyTrusted(capture, keyring) {
	const local = await capture(
		[
			"gpg",
			"--homedir",
			keyring,
			"--batch",
			"--no-auto-check-trustdb",
			"--with-colons",
			"--list-keys",
			FINGERPRINT,
		],
		{ expectFailure: true },
	);
	return matchesPin(local) && /^pub:[fu]:/m.test(local.stdout);
}

export async function ensureSigningKey(fsImpl, run, capture) {
	const dir = await capture("pacman-conf GPGDir");
	if (dir.exitCode !== 0 || !dir.stdout.trim())
		throw new Error("Cannot locate pacman's keyring");
	const keyring = dir.stdout.trim();
	if (await locallyTrusted(capture, keyring)) return;

	const stage = fsImpl.mkdtempSync(path.join(tmpdir(), "haoshoku-ardia-"));
	const file = path.join(stage, "ardia.asc");
	try {
		if (
			!(await run([
				"curl",
				"-q",
				"--proto",
				"=https",
				"--max-time",
				"60",
				"-fsSL",
				"-o",
				file,
				KEY_URL,
			]))
		)
			throw new Error("Cannot download signing key");
		const inspected = await capture(
			[
				"gpg",
				"--batch",
				"--show-keys",
				"--with-colons",
				"--fingerprint",
				"--",
				file,
			],
			{ env: { ...process.env, GNUPGHOME: stage } },
		);
		if (!matchesPin(inspected))
			throw new Error(
				`Expected exactly one primary key with fingerprint ${FINGERPRINT}`,
			);
		if (!(await run(["sudo", "-n", "pacman-key", "--add", file])))
			throw new Error("Cannot import signing key");
		if (!(await run(`sudo -n pacman-key --lsign-key ${FINGERPRINT}`)))
			throw new Error("Cannot locally sign key");
		if (!(await locallyTrusted(capture, keyring)))
			throw new Error("Pacman's keyring still does not trust the signing key");
	} finally {
		fsImpl.rmSync(stage, { recursive: true, force: true });
	}
}

function binaryExists(fsImpl, binaryPath) {
	if (!fsImpl.lstatSync) return fsImpl.existsSync(binaryPath);
	try {
		fsImpl.lstatSync(binaryPath);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

// A configured repo whose sync DB already lists ardia-bin installs with -S.
async function isSynced(configured, capture) {
	if (!configured) return false;
	const probe = await capture("pacman -Si ardia-bin", { expectFailure: true });
	return probe.exitCode === 0;
}

function installFlags(synced, isOmarchy) {
	if (synced) return "-S";
	// Omarchy already upgraded and guards -Syu. Plain Arch must upgrade on sync.
	return isOmarchy ? "-Sy" : "-Syu";
}

const REFRESH_REFUSAL =
	"Standalone --ardia refuses a partial or unattended pacman upgrade because [ardia] is not synced yet. Run the full haoshoku setup, or upgrade the system first and rerun with --ardia --allow-db-refresh.";

function deployHook(fsImpl, source, destination) {
	const dir = path.dirname(destination);
	fsImpl.mkdirSync(dir, { recursive: true });
	const stage = fsImpl.mkdtempSync(path.join(dir, ".ardia-"));
	try {
		const file = path.join(stage, "hook");
		fsImpl.copyFileSync(source, file);
		fsImpl.chmodSync(file, 0o755);
		fsImpl.renameSync(file, destination);
	} finally {
		fsImpl.rmSync(stage, { recursive: true, force: true });
	}
}

// deviceType stays accepted for callers; every Arch host now installs Ardia.
// allowDbRefresh: false never syncs or upgrades pacman's databases; it
// refuses before any key or pacman.conf change when a sync would be needed.
export async function configureArdiaRepo({
	deviceType: _deviceType = "pc",
	isOmarchy = false,
	allowDbRefresh = true,
	arch = process.arch,
	home = homedir(),
	pacmanConfPath = "/etc/pacman.conf",
	projectRoot = PROJECT_ROOT,
	fsImpl = fs,
	runCommandImpl = runCommand,
	captureCommandImpl = runCommandCapture,
	logImpl = log,
} = {}) {
	if (arch !== "x64")
		return { ok: true, skipped: true, reason: "unsupported-arch" };

	let reason = "ownership-check";
	try {
		if (binaryExists(fsImpl, "/usr/bin/ardia")) {
			const owner = await captureCommandImpl("pacman -Qo /usr/bin/ardia", {
				expectFailure: true,
			});
			if (owner.exitCode !== 0) {
				reason = "unowned-binary";
				throw new Error(
					"Refusing to overwrite unmanaged /usr/bin/ardia. Remove the tarball installation before retrying.",
				);
			}
		}

		reason = "pacman-conf";
		const configured = () =>
			hasArdiaRepoSection(fsImpl.readFileSync(pacmanConfPath, "utf8"));
		const addedRepo = !configured();
		const synced = await isSynced(!addedRepo, captureCommandImpl);
		if (!synced && !allowDbRefresh) {
			logImpl.warning(REFRESH_REFUSAL);
			return { ok: false, skipped: false, reason: "db-refresh-required" };
		}

		reason = "signing-key";
		await ensureSigningKey(fsImpl, runCommandImpl, captureCommandImpl);

		reason = "pacman-conf";
		const source = path.join(projectRoot, "configs", HOOK);
		const hookOptions = {
			env: { ...process.env, PACMAN_CONF: pacmanConfPath },
		};
		let offset;
		if (addedRepo) {
			const result = await captureCommandImpl(
				["bash", source, "--setup"],
				hookOptions,
			);
			if (result.exitCode !== 0 || !configured())
				throw new Error(`Cannot update ${pacmanConfPath}`);
			offset = result.stdout.trim();
		}

		reason = "package-install";
		const flags = installFlags(synced, isOmarchy);
		const install = `sudo -n pacman ${flags} --needed --noconfirm ardia-bin`;
		try {
			if (!(await runCommandImpl(install)))
				throw new Error("Could not install ardia-bin");
		} catch (error) {
			// Only the process that appended the block receives its byte offset.
			if (offset) {
				const rollback = ["bash", source, "--rollback", offset];
				if (!(await runCommandImpl(rollback, hookOptions)))
					throw new Error(
						`${error.message}. Ardia rollback failed. Check ${pacmanConfPath}`,
					);
			}
			throw error;
		}

		if (isOmarchy) {
			reason = "omarchy-hook";
			deployHook(fsImpl, source, path.join(home, ".config", HOOK));
		}
		return { ok: true, skipped: false };
	} catch (error) {
		const message =
			reason === "omarchy-hook"
				? "ardia-bin is installed but the Omarchy refresh hook could not be deployed"
				: `Ardia setup failed (${reason})`;
		logImpl.warning(`${message}: ${error.message}`);
		return { ok: false, skipped: false, reason };
	}
}

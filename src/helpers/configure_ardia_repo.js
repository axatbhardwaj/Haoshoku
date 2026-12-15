import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { isEngineeringWorker } from "../common/device_type.js";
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

async function ensureSigningKey(fsImpl, run, capture) {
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
			["gpg", "--batch", "--show-keys", "--with-colons", "--fingerprint", "--", file],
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

export async function configureArdiaRepo({
	deviceType = "pc",
	isOmarchy = false,
	arch = process.arch,
	home = homedir(),
	pacmanConfPath = "/etc/pacman.conf",
	projectRoot = PROJECT_ROOT,
	fsImpl = fs,
	runCommandImpl = runCommand,
	captureCommandImpl = runCommandCapture,
	logImpl = log,
} = {}) {
	if (isEngineeringWorker(deviceType))
		return { ok: true, skipped: true, reason: "engineering-worker" };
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

		reason = "signing-key";
		await ensureSigningKey(fsImpl, runCommandImpl, captureCommandImpl);

		reason = "pacman-conf";
		const source = path.join(projectRoot, "configs", HOOK);
		const configured = () =>
			hasArdiaRepoSection(fsImpl.readFileSync(pacmanConfPath, "utf8"));
		if (!configured()) {
			// Share the locked append with refreshes, including on plain Arch.
			const written = await runCommandImpl(["bash", source], {
				env: { ...process.env, PACMAN_CONF: pacmanConfPath },
			});
			if (!written || !configured())
				throw new Error(`Cannot update ${pacmanConfPath}`);
		}

		if (isOmarchy) {
			reason = "omarchy-hook";
			const destination = path.join(home, ".config", HOOK);
			fsImpl.mkdirSync(path.dirname(destination), { recursive: true });
			fsImpl.copyFileSync(source, destination);
			fsImpl.chmodSync(destination, 0o755);
		}

		// prepareArchPackageManager already upgraded the system. Sync the new repo.
		reason = "package-install";
		if (
			!(await runCommandImpl(
				"sudo -n pacman -Sy --needed --noconfirm ardia-bin",
			))
		)
			throw new Error("Could not install ardia-bin");
		return { ok: true, skipped: false };
	} catch (error) {
		logImpl.warning(`Ardia setup failed (${reason}): ${error.message}`);
		return { ok: false, skipped: false, reason };
	}
}

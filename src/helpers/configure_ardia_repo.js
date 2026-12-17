import { tmpdir } from "node:os";
import path from "node:path";

const FINGERPRINT = "A7B4D2851BB44561DD10C03B484742F0A39B0332";
const KEY_URL = "https://ardia.dev/arch/ardia.asc";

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

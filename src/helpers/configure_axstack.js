import { createHash } from "node:crypto";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { recordNextStep } from "../common/run_log.js";
import { log } from "../common/utils.js";

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
// Axstack 7 names bin/axstack-entry.js in its manifest. Keep bin/axstack.js
// so that a rollback to Axstack 6 still verifies. Anything else fails closed.
const ENTRY_BINS = ["bin/axstack-entry.js", "bin/axstack.js"];
const ENTRY_PATH = /\/package\/bin\/axstack(?:-entry)?\.js$/;
const BIN_MISMATCH = "Axstack package name, version or bin mismatch";

// Return the allow-listed entry the manifest names, or null.
function manifestEntry(pkg) {
	const bin = typeof pkg?.bin === "string" ? pkg.bin : pkg?.bin?.axstack;
	if (typeof bin !== "string") return null;
	const entry = bin.startsWith("./") ? bin.slice(2) : bin;
	return ENTRY_BINS.includes(entry) ? entry : null;
}

// Resolve the entry file from a package root's own manifest.
function packageEntry(root) {
	const manifest = path.join(root, "package.json");
	if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(manifest).isFile())
		throw Error("invalid Axstack package files");
	const entry = manifestEntry(JSON.parse(fs.readFileSync(manifest, "utf8")));
	if (!entry) throw Error(BIN_MISMATCH);
	return path.join(root, entry);
}

async function latestRelease(fetcher) {
	const response = await fetcher("https://registry.npmjs.org/axstack/latest");
	if (!response?.ok)
		throw new Error(`registry failed (${response?.status ?? "no response"})`);
	const metadata = await response.json();
	const { version, dist } = metadata ?? {};
	const integrity = dist?.integrity;
	if (
		metadata?.name !== "axstack" ||
		typeof version !== "string" ||
		!VERSION_PATTERN.test(version) ||
		typeof dist?.tarball !== "string" ||
		typeof integrity !== "string" ||
		!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) ||
		Buffer.from(integrity.slice(7), "base64").toString("base64") !==
			integrity.slice(7)
	)
		throw new Error("malformed Axstack registry metadata");
	try {
		if (new URL(dist.tarball).protocol !== "https:") throw new Error();
	} catch {
		throw new Error("malformed Axstack registry metadata: tarball URL");
	}
	return { version, tarball: dist.tarball, integrity };
}

function commandReason(result) {
	return (
		result.stderr?.trim() ||
		result.stdout?.trim() ||
		`Axstack exited with status ${result.exitCode}`
	);
}

async function defaultRunner(executable, args, options = {}) {
	const child = Bun.spawnSync([executable, ...args], {
		env: options.env ?? process.env,
		timeout: options.timeout,
		stderr: "pipe",
		stdout: "pipe",
	});
	return {
		exitCode: child.exitCode,
		stderr: new TextDecoder().decode(child.stderr),
		stdout: new TextDecoder().decode(child.stdout),
	};
}

async function defaultExtractor(archivePath, destination) {
	const child = Bun.spawnSync(["tar", "-xzf", archivePath, "-C", destination], {
		stderr: "pipe",
		stdout: "pipe",
	});
	if (child.exitCode !== 0) {
		throw new Error(
			new TextDecoder().decode(child.stderr).trim() || "tar failed",
		);
	}
}

// Accept literal paths from our shellQuote writer and simple custom shims.
// Reject expansions, extra commands and paths found only in comments.
const SHIM_PATH = /'(\/(?:[^'\n]|'"'"')+)'|"(\/[^"$`\n]+)"|(\/[\w./+-]+)/;
const SHIM_COMMAND = new RegExp(
	String.raw`^(?:#!/bin/sh\n)?exec (?:bun|${SHIM_PATH.source}) (?:${SHIM_PATH.source}) "\$@"$`,
);

// Inspect each component without resolving unknown links. Only Bun's exact
// global layout is an external installation that we can verify in place.
function bunGlobalRelease(home, shimPath) {
	const globalBin = path.join(home, ".bun/bin/axstack");
	const prefix = "../install/global/node_modules/axstack/";
	if (
		shimPath !== path.join(home, ".local/bin/axstack") ||
		fs.readlinkSync(shimPath) !== globalBin ||
		!fs.lstatSync(path.join(home, ".bun")).isDirectory() ||
		!fs.lstatSync(path.dirname(globalBin)).isDirectory()
	)
		throw Error("unknown Axstack link");
	const link = fs.readlinkSync(globalBin);
	const bin = link.startsWith(prefix) ? link.slice(prefix.length) : null;
	if (!ENTRY_BINS.includes(bin)) throw Error("unknown Axstack link");
	let root = path.join(home, ".bun");
	for (const part of ["install", "global", "node_modules"]) {
		root = path.join(root, part);
		if (!fs.lstatSync(root).isDirectory()) throw Error("invalid Bun directory");
	}
	const cliPath = path.join(root, "axstack", bin);
	const version = validateBinding({ cliPath });
	return { status: "resolved", version, cliPath, bunGlobal: true };
}

function releaseFromShim(shimPath, home) {
	let shim;
	try {
		if (shimPath === path.join(home, ".local/bin/axstack")) {
			for (const dir of [".local", ".local/bin"]) {
				const stat = fs.lstatSync(path.join(home, dir), {
					throwIfNoEntry: false,
				});
				// Stop at the first redirect. Even checking existence below it
				// would follow the link and inspect an untrusted location.
				if (stat && !stat.isDirectory())
					return {
						status: "unknown",
						version: null,
						reason: `~/${dir} is a symlink or file. Use a real directory there and retry, or manage Axstack separately`,
					};
			}
		}
		shim = fs.lstatSync(shimPath, { throwIfNoEntry: false });
	} catch {
		return {
			status: "unknown",
			version: null,
			reason:
				"Cannot inspect the Axstack shim path. Check directory permissions and retry",
		};
	}
	if (!shim) return { status: "missing", version: null };
	if (shim.isSymbolicLink()) {
		try {
			return bunGlobalRelease(home, shimPath);
		} catch {
			return {
				status: "unverified",
				version: null,
				reason:
					"Cannot verify the Axstack link. Check the absolute link to ~/.bun/bin/axstack and the Bun global package layout",
			};
		}
	}
	try {
		if (!shim.isFile()) throw Error("invalid shim");
		const content = fs.readFileSync(shimPath, "utf8").trim();
		const match = content.match(SHIM_COMMAND);
		if (!match) throw Error();
		const runtime = match[1] ?? match[2] ?? match[3] ?? "bun";
		const cliPath = match[4]?.replaceAll(`'"'"'`, "'") ?? match[5] ?? match[6];
		if (path.basename(runtime) !== "bun" || !ENTRY_PATH.test(cliPath))
			throw Error();
		const release = path.dirname(path.dirname(cliPath));
		const candidate = cliPath.match(
			/\/releases\/([^/]+)\/package\/bin\/axstack(?:-entry)?\.js$/,
		)?.[1];
		const version = VERSION_PATTERN.test(candidate ?? "")
			? candidate
			: JSON.parse(fs.readFileSync(path.join(release, "package.json"), "utf8"))
					.version;
		if (typeof version === "string" && VERSION_PATTERN.test(version))
			return { status: "resolved", version, cliPath };
	} catch {
		/* Unknown shims must remain untouched. */
	}
	return { status: "unparsable", version: null };
}

function validateBinding({ cliPath, version }) {
	const root = path.dirname(path.dirname(cliPath));
	const manifest = path.join(root, "package.json");
	if (
		!fs.lstatSync(root).isDirectory() ||
		!fs.lstatSync(path.dirname(cliPath)).isDirectory() ||
		!fs.lstatSync(manifest).isFile() ||
		!fs.lstatSync(cliPath).isFile()
	)
		throw Error("invalid Axstack package files");
	const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
	const entry = manifestEntry(pkg);
	if (
		pkg.name !== "axstack" ||
		typeof pkg.version !== "string" ||
		!VERSION_PATTERN.test(pkg.version) ||
		(version !== undefined && pkg.version !== version) ||
		!entry ||
		path.join(root, entry) !== cliPath
	)
		throw Error(BIN_MISMATCH);
	return pkg.version;
}

async function verifyPackage(release, { runner, home, bunPath }) {
	validateBinding(release);
	const { cliPath, version, shimPath } = release;
	const args = shimPath ? ["--version"] : [cliPath, "--version"];
	const result = await runner(shimPath ?? bunPath, args, {
		env: { ...process.env, HOME: home },
		timeout: 15000,
	});
	if (result.exitCode !== 0) throw Error(commandReason(result));
	const output = result.stdout?.trim() ?? "";
	if (output.replace(/^(?:axstack )?v?/i, "") !== version)
		throw Error(
			`expected Axstack package version ${version}, got ${output || "no output"}`,
		);
	return output;
}

function compareVersions(left, right) {
	const numericParts = (version) =>
		version
			.split("-", 1)[0]
			.split(".")
			.map((part) => Number.parseInt(part, 10));
	const a = numericParts(left);
	const b = numericParts(right);
	for (let i = 0; i < 3; i += 1) {
		const difference = a[i] - b[i];
		if (difference !== 0) return Math.sign(difference);
	}
	return 0;
}

function shellQuote(value) {
	return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function atomicWriteShim(shimPath, content) {
	fs.mkdirSync(path.dirname(shimPath), { recursive: true });
	const temporary = path.join(
		path.dirname(shimPath),
		`.axstack-${process.pid}-${crypto.randomUUID()}`,
	);
	try {
		fs.writeFileSync(temporary, content, { mode: 0o755 });
		fs.chmodSync(temporary, 0o755);
		fs.renameSync(temporary, shimPath);
	} finally {
		fs.rmSync(temporary, { force: true });
	}
}

function failedResult(reason, action = "kept", version = null) {
	recordNextStep(
		"axstack",
		`Axstack package setup incomplete: ${reason}. Resolve this prerequisite, then run haoshoku --axstack.`,
	);
	return {
		reason,
		ok: false,
		release: { action, version },
	};
}

async function installRelease({
	latest,
	releaseRoot,
	fetcher,
	extractor,
	verifyCandidate,
	tempDir,
}) {
	const downloadDir = fs.mkdtempSync(path.join(tempDir, "haoshoku-axstack-"));
	try {
		const response = await fetcher(latest.tarball);
		if (!response?.ok) {
			throw new Error(`download failed (${response?.status ?? "no response"})`);
		}
		const archive = Buffer.from(await response.arrayBuffer());
		const actual = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
		if (actual !== latest.integrity) {
			throw new Error(
				`integrity mismatch: expected ${latest.integrity}, got ${actual}`,
			);
		}

		const archivePath = path.join(downloadDir, "axstack.tgz");
		fs.writeFileSync(archivePath, archive);
		const releasesDir = path.dirname(releaseRoot);
		const stagingPrefix = `.${latest.version}-`;
		fs.mkdirSync(releasesDir, { recursive: true });
		for (const entry of fs.readdirSync(releasesDir, {
			withFileTypes: true,
		})) {
			if (entry.isDirectory() && entry.name.startsWith(stagingPrefix)) {
				fs.rmSync(path.join(releasesDir, entry.name), {
					force: true,
					recursive: true,
				});
			}
		}
		const staging = fs.mkdtempSync(path.join(releasesDir, stagingPrefix));
		try {
			await extractor(archivePath, staging);
			await verifyCandidate(staging);
			fs.renameSync(staging, releaseRoot);
			fs.chmodSync(releaseRoot, 0o755);
		} finally {
			fs.rmSync(staging, { force: true, recursive: true });
		}
	} finally {
		fs.rmSync(downloadDir, { force: true, recursive: true });
	}
}

export async function configureAxstack(options = {}) {
	const home = options.home ?? homedir();
	const dataDir = options.dataDir ?? path.join(home, ".local/share/axstack");
	const binDir = options.binDir ?? path.join(home, ".local/bin");
	const fetcher = options.fetcher ?? fetch;
	const extractor = options.extractor ?? defaultExtractor;
	const runner = options.runner ?? defaultRunner;
	const shimPath = path.join(binDir, "axstack");
	const installed = releaseFromShim(shimPath, home);
	const installedVersion = installed.version;
	if (installed.reason) {
		const reason = `Axstack package shim: ${installed.status}. ${installed.reason}`;
		log.warning(`${reason}.`);
		return failedResult(reason);
	}
	const bunPath = options.bunPath ?? (options.which ?? Bun.which)("bun");
	if (!bunPath) {
		const reason =
			"Bun required for Axstack (>= 1.3.14); install Bun and add it to PATH";
		log.error(`Axstack package setup failed: ${reason}`);
		return failedResult(reason, "kept", installedVersion);
	}

	if (installed.status === "unparsable") {
		const reason = "existing Axstack shim or version is unparsable";
		log.warning(`Axstack package: ${reason}; keeping it unchanged.`);
		return failedResult(reason, "kept", installedVersion ?? "unresolved");
	}

	let latest;
	try {
		latest = await latestRelease(fetcher);
	} catch (error) {
		const reason = error?.message ?? String(error);
		log.error(`Axstack package setup failed: ${reason}`);
		return failedResult(reason, "kept", installedVersion);
	}
	const { version: latestVersion } = latest;
	// Bun owns prerelease ordering for its global packages. Literal shims
	// retain the existing same-version custom build policy.
	const compare = installed.bunGlobal ? Bun.semver.order : compareVersions;
	const comparison = installedVersion
		? compare(installedVersion, latestVersion)
		: -1;
	if (comparison >= 0 || installed.bunGlobal) {
		const report = await checkAxstack({ home, binDir, runner });
		if (!report.ok)
			return failedResult(report.version.reason, "kept", installedVersion);
		if (report.shim.version !== installedVersion)
			return failedResult(
				"Axstack changed during verification",
				"kept",
				installedVersion,
			);
		if (comparison < 0) {
			const reason = `Bun global Axstack ${installedVersion} is older than ${latestVersion}. Upgrade with bun add -g axstack@latest, then run haoshoku --axstack-check.`;
			log.warning(reason);
			return failedResult(reason, "kept", installedVersion);
		}
		const action =
			comparison > 0
				? "kept-newer"
				: installedVersion.includes("-")
					? "kept-user-managed"
					: "kept";
		log.success(`Axstack package ${installedVersion} ${action}.`);
		return { ok: true, release: { action, version: installedVersion } };
	}
	const releaseRoot = path.join(dataDir, "releases", latestVersion);
	const entryOf = (root) => packageEntry(path.join(root, "package"));
	const verifyCandidate = (root) =>
		verifyPackage(
			{ cliPath: entryOf(root), version: latestVersion },
			{ runner, home, bunPath },
		);
	let releaseAction = "kept";
	try {
		// A stale directory label must never authorize a downgrade.
		if (installedVersion && fs.existsSync(installed.cliPath))
			validateBinding(installed);
		if (fs.existsSync(releaseRoot)) {
			await verifyCandidate(releaseRoot);
		} else {
			await installRelease({
				latest,
				releaseRoot,
				fetcher,
				extractor,
				verifyCandidate,
				tempDir: options.tempDir ?? tmpdir(),
			});
			releaseAction = "installed";
		}
		const cliPath = entryOf(releaseRoot);
		atomicWriteShim(
			shimPath,
			`#!/bin/sh\nexec ${shellQuote(bunPath)} ${shellQuote(cliPath)} "$@"\n`,
		);
	} catch (error) {
		const reason = error?.message ?? String(error);
		log.error(`Axstack package setup failed: ${reason}`);
		return failedResult(reason, "kept", latestVersion);
	}
	log.success(`Axstack package ${latestVersion} ${releaseAction}.`);
	return {
		ok: true,
		release: { action: releaseAction, version: latestVersion },
	};
}

export async function checkAxstack(options = {}) {
	const home = options.home ?? homedir();
	const shimPath = path.join(
		options.binDir ?? path.join(home, ".local/bin"),
		"axstack",
	);
	const release = releaseFromShim(shimPath, home);
	const shim = {
		path: shimPath,
		present: release.status === "unknown" ? null : release.status !== "missing",
		version: release.version,
	};
	let version;
	try {
		if (release.status !== "resolved")
			throw Error(release.reason ?? `shim ${release.status}`);
		const reason = await verifyPackage(
			{ ...release, shimPath },
			{ runner: options.runner ?? defaultRunner, home },
		);
		version = { ok: true, reason };
	} catch (error) {
		version = { ok: false, reason: error?.message ?? String(error) };
	}
	const presence =
		shim.present === null ? "unknown" : shim.present ? "present" : "missing";
	const lines = [
		`Axstack package shim: ${presence}; version: ${shim.version ?? "unresolved"}`,
		release.reason
			? `Skipped axstack --version. ${release.reason}.`
			: `axstack --version: ${version.ok ? version.reason : `failed — ${version.reason}`}`,
	];
	for (const line of lines) log.info(line);
	return { ok: version.ok, shim, version, lines };
}

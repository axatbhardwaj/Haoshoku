import { spawnSync } from "node:child_process";
import { createHash, randomBytes, verify } from "node:crypto";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export const DARKLINE_SERVICE_ORIGIN = "https://anoma.ly";
export const DARKLINE_RELEASE_PREFIX = "/release/darkline";
export const DARKLINE_SIGNING_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAmpUV0EfUHr0MfRWP2jcQznYHtNvpBcGA5i7Mj9r4Qa8=
-----END PUBLIC KEY-----`;
export const DARKLINE_APP_ID = "anomaly.darkline";
export const DARKLINE_INSTALLER_MARKER = "X-Reader-Installer=install.sh";

const DESKTOP_FILE = `${DARKLINE_APP_ID}.desktop`;
const FILES_PREFIX = `${DARKLINE_RELEASE_PREFIX}/files/`;

export function isSafeUnquotedExecPath(command) {
	return /^\/[A-Za-z0-9._+@/-]+$/.test(command);
}

export function verifyDarklineSignature(
	sha256sumsBuf,
	sigBuf,
	publicKeyPem = DARKLINE_SIGNING_KEY_PEM,
) {
	try {
		return (
			sigBuf.length === 64 && verify(null, sha256sumsBuf, publicKeyPem, sigBuf)
		);
	} catch {
		return false;
	}
}

export function parseSha256Sums(text) {
	const entries = new Map();
	for (const line of text.split(/\r?\n/)) {
		if (!line) continue;
		const match = /^([a-fA-F0-9]{64}) {2}([A-Za-z0-9._+-]+)$/.exec(line);
		if (!match || match[2].includes("..") || entries.has(match[2])) {
			throw new Error("invalid-checksums");
		}
		entries.set(match[2], match[1].toLowerCase());
	}
	return entries;
}

function resolveDataHome(home, dataHome) {
	if (dataHome !== undefined) return path.resolve(dataHome);
	const xdg = process.env.XDG_DATA_HOME;
	if (home === undefined && xdg && path.isAbsolute(xdg)) return xdg;
	return path.resolve(home ?? homedir(), ".local", "share");
}

function stopBoundary(homeDir, targetDir) {
	const rel = path.relative(homeDir, targetDir);
	if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return homeDir;
	return path.dirname(targetDir);
}

/** Verify each path component below `stopAt` before inspecting the final component. */
function inspectTarget(fsImpl, target, type, stopAt) {
	const parent = path.dirname(target);
	if (parent !== target && target !== stopAt && parent !== stopAt) {
		inspectTarget(fsImpl, parent, "directory", stopAt);
	}
	const info = fsImpl.lstatSync(target, { throwIfNoEntry: false });
	if (info && !(type === "directory" ? info.isDirectory() : info.isFile())) {
		throw new Error("unsafe-target");
	}
	return info;
}

function writeAtomic(fsImpl, dest, content, mode, stopAt) {
	const dir = path.dirname(dest);
	inspectTarget(fsImpl, dest, "file", stopAt);
	fsImpl.mkdirSync(dir, { recursive: true });
	const temp = path.join(
		dir,
		`.${path.basename(dest)}.${randomBytes(6).toString("hex")}.tmp`,
	);
	let created = false;
	try {
		const fd = fsImpl.openSync(temp, "wx", mode);
		created = true;
		try {
			fsImpl.writeFileSync(fd, content);
		} finally {
			fsImpl.closeSync(fd);
		}
		fsImpl.chmodSync(temp, mode);
		fsImpl.renameSync(temp, dest);
	} catch (error) {
		if (created) {
			try {
				fsImpl.rmSync(temp, { force: true });
			} catch {
				// Keep the original write error.
			}
		}
		throw error;
	}
}

export function fixDarklineDesktopExec({ home, dataHome, fsImpl = fs } = {}) {
	const dir = resolveDataHome(home, dataHome);
	const stop = stopBoundary(path.resolve(home ?? homedir()), dir);
	const desktopPath = path.join(dir, "applications", DESKTOP_FILE);
	try {
		const info = inspectTarget(fsImpl, desktopPath, "file", stop);
		if (!info) return { ok: true, changed: false, reason: "missing" };

		const lines = fsImpl.readFileSync(desktopPath, "utf8").split("\n");
		const index = lines.findIndex((line) => line.startsWith("Exec="));
		const match = /^Exec="(\/[A-Za-z0-9._+@/-]+)"((?:[ \t][^\n]*)?\r?)$/.exec(
			lines[index] ?? "",
		);
		if (!match) return { ok: true, changed: false, reason: "unchanged" };

		lines[index] = `Exec=${match[1]}${match[2]}`;
		writeAtomic(
			fsImpl,
			desktopPath,
			lines.join("\n"),
			info.mode & 0o7777,
			stop,
		);
		return { ok: true, changed: true, reason: "unquoted" };
	} catch (error) {
		return {
			ok: false,
			changed: false,
			reason: error?.message ?? String(error),
		};
	}
}

function checksumUrl(relativeUrl, filename) {
	const match =
		typeof relativeUrl === "string" && relativeUrl.startsWith(FILES_PREFIX)
			? /^([a-f0-9]{64})\/([A-Za-z0-9.]+)$/.exec(
					relativeUrl.slice(FILES_PREFIX.length),
				)
			: null;
	if (!match || match[2] !== filename) throw new Error("invalid-release-url");
	return DARKLINE_SERVICE_ORIGIN + relativeUrl;
}

async function downloadRelease({ arch, cliOnly, fetchImpl, publicKeyPem }) {
	const request = (url) =>
		fetchImpl(url, {
			redirect: "error",
			signal: AbortSignal.timeout(60_000),
		});
	const manifestUrl = (channel) =>
		`${DARKLINE_SERVICE_ORIGIN}${DARKLINE_RELEASE_PREFIX}/cli/${channel}.json`;
	const download = async (url) => {
		const response = await request(url);
		if (!response.ok) throw new Error(`download-http-${response.status}`);
		return Buffer.from(await response.arrayBuffer());
	};

	let channel = "stable";
	let response = await request(manifestUrl(channel));
	if (response.status === 404) {
		channel = "dev";
		response = await request(manifestUrl(channel));
	}
	if (!response.ok) throw new Error(`manifest-http-${response.status}`);

	const manifest = await response.json();
	const targets = manifest?.release?.targets;
	const sumsUrl = checksumUrl(targets?.sha256sums?.url, "SHA256SUMS");
	const sigUrl = checksumUrl(
		targets?.["sha256sums-sig"]?.url,
		"SHA256SUMS.sig",
	);
	const sums = await download(sumsUrl);
	const signature = await download(sigUrl);
	if (!verifyDarklineSignature(sums, signature, publicKeyPem)) {
		throw new Error("invalid-signature");
	}

	const platformToken = `linux-${arch}${cliOnly ? "-musl" : ""}`;
	const artifact = new RegExp(`^darkline-.+-${platformToken}\\.tar\\.gz$`);
	const entries = parseSha256Sums(
		new TextDecoder("utf-8", { fatal: true }).decode(sums),
	);
	const matches = [...entries].filter(([filename]) => artifact.test(filename));
	if (matches.length !== 1) throw new Error("ambiguous-release-artifact");

	const [[filename, digest]] = matches;
	const tarball = await download(
		`${DARKLINE_SERVICE_ORIGIN}${FILES_PREFIX}${digest}/${filename}`,
	);
	if (createHash("sha256").update(tarball).digest("hex") !== digest) {
		throw new Error("checksum-mismatch");
	}
	return { channel, tarball };
}

function unpackRelease(fsImpl, spawnSyncImpl, scratch, tarball) {
	const archive = path.join(scratch, "release.tar.gz");
	fsImpl.writeFileSync(archive, tarball, { flag: "wx", mode: 0o600 });
	const tar = (args, reason) => {
		const result = spawnSyncImpl("tar", args, {
			encoding: "utf8",
			env: { ...process.env, TAR_OPTIONS: "", LC_ALL: "C" },
			cwd: scratch,
		});
		if (result.status !== 0) throw new Error(reason);
		return result.stdout.replace(/\n$/, "").split("\n");
	};
	// Preserve absolute names in the listing so they can be rejected. Escape
	// quoting exposes embedded line breaks and control bytes as backslashes.
	const listingOptions = [
		archive,
		"--absolute-names",
		"--quoting-style=escape",
	];
	const names = tar(["-tzf", ...listingOptions], "unsafe-archive");
	const details = tar(["-tvzf", ...listingOptions], "unsafe-archive");
	if (
		names.length !== details.length ||
		names.some(
			(name) =>
				!/^[ -~]+$/.test(name) ||
				name.startsWith("/") ||
				name.includes("..") ||
				name.includes("\\"),
		) ||
		details.some((line) => !/^[d-]/.test(line))
	) {
		throw new Error("unsafe-archive");
	}
	// Only plain files and directories reach extraction. In particular, tar
	// cannot create a symlink ancestor, hardlink, FIFO or device here.
	const unpacked = path.join(scratch, "unpacked");
	fsImpl.mkdirSync(unpacked, { mode: 0o700 });
	tar(
		[
			"-xzf",
			archive,
			"-C",
			unpacked,
			"--no-same-owner",
			"--no-same-permissions",
		],
		"extraction-failed",
	);
	return unpacked;
}

function requireFile(fsImpl, root, name) {
	const file = path.join(root, name);
	if (!inspectTarget(fsImpl, file, "file", root))
		throw new Error("missing-release-file");
	return file;
}

function planIcons(fsImpl, source, dest, destStop, sourceStop = source) {
	if (!inspectTarget(fsImpl, source, "directory", sourceStop)) return [];
	inspectTarget(fsImpl, dest, "directory", destStop);
	return fsImpl
		.readdirSync(source, { withFileTypes: true })
		.flatMap((entry) => {
			const from = path.join(source, entry.name);
			const to = path.join(dest, entry.name);
			if (entry.isDirectory())
				return planIcons(fsImpl, from, to, destStop, sourceStop);
			requireFile(fsImpl, source, entry.name);
			inspectTarget(fsImpl, to, "file", destStop);
			return [{ from, to }];
		});
}

function withDesktopExec(content, desktopBin) {
	const lines = content.split("\n");
	const index = lines.findIndex((line) => line.startsWith("Exec="));
	const match = /^Exec=(?:"[^"]+"|[^"\s]+)([^\n]*)$/.exec(lines[index] ?? "");
	if (!match) throw new Error("missing-desktop-exec");
	// Exec parsing follows Desktop Entry string unescaping. Escape each layer.
	const quoted = () => {
		if (
			Array.from(desktopBin).some(
				(char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
			)
		) {
			throw new Error("unsafe-exec-path");
		}
		return `"${desktopBin
			.replace(/["`$\\]/g, "\\$&")
			.replaceAll("\\", "\\\\")
			.replaceAll("%", "%%")}"`;
	};
	const command = isSafeUnquotedExecPath(desktopBin) ? desktopBin : quoted();
	lines[index] = `Exec=${command}${match[1]}`;
	const output = lines.join("\n");
	if (lines.some((line) => line.trimEnd() === DARKLINE_INSTALLER_MARKER))
		return output;
	return `${output}${output.endsWith("\n") ? "" : "\n"}${DARKLINE_INSTALLER_MARKER}\n`;
}

function installDesktop({
	fsImpl,
	spawnSyncImpl,
	unpacked,
	desktopBin,
	desktopPath,
	desktopInfo,
	receipt,
	dataHome,
	binDir,
	binStop,
	dataStop,
	channel,
}) {
	const binary = requireFile(fsImpl, unpacked, "darkline-desktop");
	const launcher = requireFile(fsImpl, unpacked, DESKTOP_FILE);
	const managed =
		!desktopInfo ||
		fsImpl
			.readFileSync(desktopPath, "utf8")
			.split(/\r?\n/)
			.includes(DARKLINE_INSTALLER_MARKER);
	const desktopContent = managed
		? withDesktopExec(fsImpl.readFileSync(launcher, "utf8"), desktopBin)
		: null;
	const iconDir = path.join(dataHome, "icons");
	const icons = planIcons(
		fsImpl,
		path.join(unpacked, "icons"),
		iconDir,
		dataStop,
	);
	const hicolor = path.join(iconDir, "hicolor");
	inspectTarget(fsImpl, hicolor, "directory", dataStop);

	for (const { from, to } of icons) {
		writeAtomic(fsImpl, to, fsImpl.readFileSync(from), 0o644, dataStop);
	}
	writeAtomic(fsImpl, desktopBin, fsImpl.readFileSync(binary), 0o755, binStop);
	if (desktopContent !== null)
		writeAtomic(fsImpl, desktopPath, desktopContent, 0o644, dataStop);
	const updater = {
		app: "darkline",
		artifact: "desktop",
		channel,
		method: "direct",
		root: fsImpl.realpathSync(binDir),
	};
	writeAtomic(fsImpl, receipt, `${JSON.stringify(updater)}\n`, 0o644, dataStop);
	try {
		spawnSyncImpl("update-desktop-database", [path.dirname(desktopPath)], {
			stdio: "ignore",
		});
	} catch {
		// The desktop entry works without a cache refresh.
	}
	try {
		if (inspectTarget(fsImpl, hicolor, "directory", dataStop)) {
			const now = new Date();
			fsImpl.utimesSync(hicolor, now, now);
		}
	} catch {
		// Icon cache refresh is best-effort.
	}
}

export async function configureDarkline({
	cliOnly = false,
	force = false,
	home,
	dataHome,
	binDir = path.join(home ?? homedir(), ".local", "bin"),
	arch = process.arch,
	platform = process.platform,
	fetchImpl = fetch,
	fsImpl = fs,
	spawnSyncImpl = spawnSync,
	publicKeyPem = DARKLINE_SIGNING_KEY_PEM,
} = {}) {
	if (platform !== "linux" || !["x64", "arm64"].includes(arch)) {
		return { ok: false, reason: "unsupported-platform" };
	}
	const homeDir = path.resolve(home ?? homedir());
	binDir = path.resolve(binDir);
	dataHome = resolveDataHome(home, dataHome);
	const binStop = stopBoundary(homeDir, binDir);
	const dataStop = stopBoundary(homeDir, dataHome);
	const check = (target, type, stop) =>
		inspectTarget(fsImpl, target, type, stop);
	const cli = path.join(binDir, "darkline");
	const desktopBin = path.join(binDir, "darkline-desktop");
	const desktopPath = path.join(dataHome, "applications", DESKTOP_FILE);
	const receipt = path.join(dataHome, DARKLINE_APP_ID, "install.json");
	const hicolor = path.join(dataHome, "icons", "hicolor");

	try {
		const cliInfo = check(cli, "file", binStop);
		const desktopBinInfo = cliOnly
			? undefined
			: check(desktopBin, "file", binStop);
		const desktopInfo = cliOnly
			? undefined
			: check(desktopPath, "file", dataStop);
		const executable = (file, info) => {
			if (!info) return false;
			try {
				fsImpl.accessSync(file, fs.constants.X_OK);
				return true;
			} catch {
				return false;
			}
		};
		if (
			!force &&
			executable(cli, cliInfo) &&
			(cliOnly || (executable(desktopBin, desktopBinInfo) && desktopInfo))
		) {
			if (!cliOnly) {
				const repair = fixDarklineDesktopExec({ home, dataHome, fsImpl });
				if (!repair.ok) return { ok: false, reason: repair.reason };
			}
			return { ok: true, installed: false, reason: "already-installed" };
		}
		if (!cliOnly) {
			check(receipt, "file", dataStop);
			check(hicolor, "directory", dataStop);
		}

		const { channel, tarball } = await downloadRelease({
			arch,
			cliOnly,
			fetchImpl,
			publicKeyPem,
		});
		const scratch = fsImpl.mkdtempSync(
			path.join(fsImpl.realpathSync(tmpdir()), "haoshoku-darkline-"),
		);
		try {
			fsImpl.chmodSync(scratch, 0o700);
			const unpacked = unpackRelease(fsImpl, spawnSyncImpl, scratch, tarball);
			const binary = requireFile(fsImpl, unpacked, "darkline");
			check(cli, "file", binStop);
			if (!cliOnly) {
				// Recheck after the downloads to respect a launcher created in the meantime.
				const currentDesktop = check(desktopPath, "file", dataStop);
				check(desktopBin, "file", binStop);
				check(receipt, "file", dataStop);
				installDesktop({
					fsImpl,
					spawnSyncImpl,
					unpacked,
					desktopBin,
					desktopPath,
					desktopInfo: currentDesktop,
					receipt,
					dataHome,
					binDir,
					binStop,
					dataStop,
					channel,
				});
			}
			writeAtomic(fsImpl, cli, fsImpl.readFileSync(binary), 0o755, binStop);
		} finally {
			fsImpl.rmSync(scratch, { recursive: true, force: true });
		}
		return { ok: true, installed: true, reason: "installed" };
	} catch (error) {
		return { ok: false, reason: error?.message ?? String(error) };
	}
}

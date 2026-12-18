import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	configureDarkline,
	fixDarklineDesktopExec,
	isSafeUnquotedExecPath,
	parseSha256Sums,
	verifyDarklineSignature,
} from "../src/helpers/configure_darkline.js";

const origin = "https://anoma.ly";
const releases = "/release/darkline";
const desktopName = "anomaly.darkline.desktop";
const desktopEntry =
	"[Desktop Entry]\nType=Application\nName=Darkline\nExec=darkline-desktop %F\nIcon=anomaly.darkline\nMimeType=application/pdf;\n";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
const cliBytes = "#!/bin/sh\nexit 0\n";
const icon = "icons/hicolor/48x48/apps/anomaly.darkline.png";

let scratch;
let home;
let binDir;
let dataHome;
let desktop;

beforeEach(() => {
	scratch = fs.mkdtempSync(path.join(tmpdir(), "haoshoku-darkline-"));
	home = path.join(scratch, "home");
	binDir = path.join(home, ".local", "bin");
	dataHome = path.join(home, ".local", "share");
	desktop = path.join(dataHome, "applications", desktopName);
	fs.mkdirSync(home);
});

afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

function writeFile(file, content, mode) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content, { mode });
}

function archive({ cliOnly, traversal, specialEntry }) {
	const unpacked = path.join(scratch, "fixture");
	writeFile(path.join(unpacked, "darkline"), cliBytes);
	const entries = ["darkline"];
	if (!cliOnly) {
		writeFile(path.join(unpacked, "darkline-desktop"), cliBytes);
		writeFile(path.join(unpacked, desktopName), desktopEntry);
		writeFile(path.join(unpacked, icon), "fixture icon");
		entries.push("darkline-desktop", desktopName, "icons");
	}
	if (specialEntry) {
		const link = path.join(unpacked, "linked");
		if (specialEntry === "symlink") fs.symlinkSync(home, link);
		else fs.linkSync(path.join(unpacked, "darkline"), link);
		entries.push("linked");
	}

	const file = path.join(scratch, "fixture.tar.gz");
	const transform = traversal ? ["--transform=s|^darkline$|../escape|"] : [];
	const proc = Bun.spawnSync([
		"tar",
		"-czf",
		file,
		"-C",
		unpacked,
		...transform,
		...entries,
	]);
	expect(proc.exitCode, proc.stderr.toString()).toBe(0);
	return fs.readFileSync(file);
}

function release({
	cliOnly = false,
	arch = "x64",
	channel = "dev",
	tampered = false,
	wrongDigest = false,
	sumsUrl,
	traversal = false,
	specialEntry,
} = {}) {
	const tarball = archive({ cliOnly, traversal, specialEntry });
	const digest = createHash("sha256").update(tarball).digest("hex");
	const signedDigest = wrongDigest ? "0".repeat(64) : digest;
	const name = `darkline-0.0.0-dev-288-linux-${arch}${cliOnly ? "-musl" : ""}.tar.gz`;
	const sums = Buffer.from(`${signedDigest}  ${name}\n`);
	const signature = sign(null, sums, privateKey);
	const sumsPath = `${releases}/files/${"1".repeat(64)}/SHA256SUMS`;
	const signaturePath = `${releases}/files/${"2".repeat(64)}/SHA256SUMS.sig`;
	const tarballPath = `${releases}/files/${signedDigest}/${name}`;
	const manifest = {
		release: {
			targets: {
				sha256sums: { url: sumsUrl ?? sumsPath },
				"sha256sums-sig": { url: signaturePath },
			},
		},
	};
	const requests = [];
	const fetchImpl = async (url, options) => {
		expect(options.redirect).toBe("error");
		requests.push(url);
		if (url === `${origin}${releases}/cli/${channel}.json`)
			return Response.json(manifest);
		if (url === `${origin}${releases}/cli/stable.json`)
			return new Response(null, { status: 404 });
		if (url === origin + sumsPath)
			return new Response(
				tampered ? Buffer.concat([sums, Buffer.from("\n")]) : sums,
			);
		if (url === origin + signaturePath) return new Response(signature);
		if (url === origin + tarballPath) return new Response(tarball);
		throw new Error(`Unexpected fixture request ${url}`);
	};
	return {
		requests,
		install: (overrides = {}) =>
			configureDarkline({
				home,
				arch,
				cliOnly,
				platform: "linux",
				fetchImpl,
				publicKeyPem,
				...overrides,
			}),
	};
}

describe("verified Darkline installation", () => {
	it("falls back to dev and installs the desktop, icons and updater receipt", async () => {
		const { install, requests } = release();
		expect(await install()).toEqual({
			ok: true,
			installed: true,
			reason: "installed",
		});
		expect(requests.slice(0, 2)).toEqual([
			`${origin}${releases}/cli/stable.json`,
			`${origin}${releases}/cli/dev.json`,
		]);
		const desktopBin = path.join(binDir, "darkline-desktop");
		for (const binary of [path.join(binDir, "darkline"), desktopBin]) {
			expect(fs.readFileSync(binary, "utf8")).toBe(cliBytes);
			expect(fs.statSync(binary).mode & 0o777).toBe(0o755);
		}
		expect(fs.readFileSync(path.join(dataHome, icon), "utf8")).toBe(
			"fixture icon",
		);
		expect(fs.statSync(path.join(dataHome, icon)).mode & 0o777).toBe(0o644);
		expect(fs.readFileSync(desktop, "utf8")).toBe(
			desktopEntry.replace("Exec=darkline-desktop", `Exec=${desktopBin}`) +
				"X-Reader-Installer=install.sh\n",
		);
		expect(
			JSON.parse(
				fs.readFileSync(
					path.join(dataHome, "anomaly.darkline", "install.json"),
					"utf8",
				),
			),
		).toEqual({
			app: "darkline",
			artifact: "desktop",
			channel: "dev",
			method: "direct",
			root: fs.realpathSync(binDir),
		});
		const validator = Bun.which("desktop-file-validate");
		if (validator) {
			const proc = Bun.spawnSync([validator, desktop]);
			expect(
				proc.exitCode,
				proc.stdout.toString() + proc.stderr.toString(),
			).toBe(0);
		}
	});

	it.each([
		"x64",
		"arm64",
	])("installs only the stable static CLI on %s", async (arch) => {
		const { install, requests } = release({
			arch,
			cliOnly: true,
			channel: "stable",
		});
		expect(await install()).toMatchObject({ ok: true, installed: true });
		expect(requests.some((url) => url.endsWith("/dev.json"))).toBe(false);
		expect(requests.at(-1)).toEndWith(`linux-${arch}-musl.tar.gz`);
		expect(fs.readdirSync(binDir)).toEqual(["darkline"]);
		expect(fs.existsSync(dataHome)).toBe(false);
	});

	it.each([
		[{ tampered: true }, "invalid-signature", 4],
		[{ wrongDigest: true }, "checksum-mismatch", 5],
		[
			{ sumsUrl: "https://elsewhere.test/SHA256SUMS" },
			"invalid-release-url",
			2,
		],
		[
			{ sumsUrl: "/release/darkline/files/a/%2e%2e/SHA256SUMS" },
			"invalid-release-url",
			2,
		],
		[{ traversal: true }, "unsafe-archive", 5],
		[{ specialEntry: "symlink" }, "unsafe-archive", 5],
		[{ specialEntry: "hardlink" }, "unsafe-archive", 5],
	])("rejects %j before writing any install files", async (options, reason, requestCount) => {
		const { install, requests } = release(options);
		expect(await install()).toEqual({ ok: false, reason });
		expect(requests).toHaveLength(requestCount);
		expect(fs.readdirSync(home)).toEqual([]);
	});

	it.each([
		"ancestor",
		"bin",
		"desktop",
		"icon",
	])("refuses a symlinked %s target", async (target) => {
		const { install, requests } = release();
		const elsewhere = path.join(scratch, "elsewhere");
		fs.mkdirSync(elsewhere);
		const destinations = {
			ancestor: path.join(home, ".local"),
			bin: binDir,
			desktop,
			icon: path.join(dataHome, icon),
		};
		const link = destinations[target];
		fs.mkdirSync(path.dirname(link), { recursive: true });
		fs.symlinkSync(elsewhere, link);
		expect(await install()).toEqual({ ok: false, reason: "unsafe-target" });
		if (target !== "icon") expect(requests).toHaveLength(0);
		expect(fs.readdirSync(elsewhere)).toEqual([]);
		expect(fs.existsSync(path.join(binDir, "darkline"))).toBe(false);
		expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
	});

	it("preserves an existing user launcher on a forced install", async () => {
		const { install } = release();
		const custom = desktopEntry.replace(
			"Exec=darkline-desktop",
			'Exec="/opt/Custom Reader/darkline"',
		);
		writeFile(desktop, custom, 0o600);
		expect(await install({ force: true })).toMatchObject({
			ok: true,
			installed: true,
		});
		expect(fs.readFileSync(desktop, "utf8")).toBe(custom);
		expect(fs.statSync(desktop).mode & 0o777).toBe(0o600);
	});

	it("repairs an updater's quoted Exec without making any new requests", async () => {
		const { install, requests } = release();
		expect(await install()).toMatchObject({ ok: true });
		const installed = fs.readFileSync(desktop, "utf8");
		const exec = path.join(binDir, "darkline-desktop");
		fs.writeFileSync(
			desktop,
			installed.replace(`Exec=${exec}`, `Exec="${exec}"`),
		);
		const requestCount = requests.length;
		expect(await install()).toEqual({
			ok: true,
			installed: false,
			reason: "already-installed",
		});
		expect(requests).toHaveLength(requestCount);
		expect(fs.readFileSync(desktop, "utf8")).toBe(installed);
	});

	it("keeps a space-containing install path quoted", async () => {
		const { install } = release();
		const customBin = path.join(home, "bin with spaces");
		expect(await install({ binDir: customBin })).toMatchObject({ ok: true });
		expect(fs.readFileSync(desktop, "utf8")).toContain(
			`Exec="${customBin}/darkline-desktop" %F\n`,
		);
	});

	it("succeeds when TMPDIR or an OS ancestor above home is a symlink", async () => {
		const { install } = release();
		const link = (real, name) => {
			fs.mkdirSync(path.join(scratch, real), { recursive: true });
			fs.symlinkSync(path.join(scratch, real), path.join(scratch, name));
			return path.join(scratch, name);
		};
		const linkedTmp = link("real-tmp", "linked-tmp");
		const linkedHome = path.join(link("var-home", "home-link"), "alice");
		const target = `${linkedHome}/.local/share/applications/anomaly.darkline.desktop`;
		const prevTmpdir = process.env.TMPDIR;
		process.env.TMPDIR = linkedTmp;
		try {
			const opts = { home: linkedHome, binDir: undefined, dataHome: undefined };
			expect(await install(opts)).toMatchObject({ ok: true, installed: true });
			const bin = `${linkedHome}/.local/bin/darkline-desktop`;
			const content = fs.readFileSync(target, "utf8");
			fs.writeFileSync(target, content.replace(`Exec=${bin}`, `Exec="${bin}"`));
			expect(fixDarklineDesktopExec({ home: linkedHome })).toMatchObject({
				ok: true,
				changed: true,
				reason: "unquoted",
			});
		} finally {
			if (prevTmpdir === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = prevTmpdir;
		}
	});
});

describe("Darkline desktop Exec repair", () => {
	it("unquotes the first safe Exec, preserving its arguments, CRLF and mode", () => {
		const original =
			'[Desktop Entry]\r\nExec="/tmp/darkline-desktop" %F\r\n[Desktop Action Other]\r\nExec="/opt/other"\r\n';
		writeFile(desktop, original, 0o640);
		expect(fixDarklineDesktopExec({ home })).toEqual({
			ok: true,
			changed: true,
			reason: "unquoted",
		});
		expect(fs.readFileSync(desktop, "utf8")).toBe(
			original.replace('"/tmp/darkline-desktop"', "/tmp/darkline-desktop"),
		);
		expect(fs.statSync(desktop).mode & 0o777).toBe(0o640);
	});

	it.each([
		'[Desktop Entry]\nExec="/opt/My Viewer/darkline" %F\n',
		'[Desktop Entry]\nExec="/opt/viewer[1]/darkline" %F\n',
		'[Desktop Entry]\nExec="/opt/$viewer" %F\n',
		'[Desktop Entry]\nExec="/opt/darkline"foo %F\n',
		'[Desktop Entry]\nExec="/opt/darkline"" %F"\n',
	])("preserves unsafe or malformed Exec line %j", (original) => {
		writeFile(desktop, original);
		expect(fixDarklineDesktopExec({ dataHome })).toEqual({
			ok: true,
			changed: false,
			reason: "unchanged",
		});
		expect(fs.readFileSync(desktop, "utf8")).toBe(original);
	});

	it("refuses a symlinked launcher without changing its referent", () => {
		const elsewhere = path.join(scratch, "elsewhere.desktop");
		const original = 'Exec="/usr/bin/true"\n';
		writeFile(elsewhere, original);
		fs.mkdirSync(path.dirname(desktop), { recursive: true });
		fs.symlinkSync(elsewhere, desktop);
		expect(fixDarklineDesktopExec({ home })).toEqual({
			ok: false,
			changed: false,
			reason: "unsafe-target",
		});
		expect(fs.readFileSync(elsewhere, "utf8")).toBe(original);
	});
});

it("checks signature length, signed bytes and key validity", () => {
	const contents = Buffer.from("signed bytes");
	const signature = sign(null, contents, privateKey);
	expect(verifyDarklineSignature(contents, signature, publicKeyPem)).toBe(true);
	expect(
		verifyDarklineSignature(contents, signature.subarray(1), publicKeyPem),
	).toBe(false);
	expect(verifyDarklineSignature(contents, signature, "invalid key")).toBe(
		false,
	);
	expect(
		verifyDarklineSignature(Buffer.from("different"), signature, publicKeyPem),
	).toBe(false);
});

it("accepts only safe unquoted paths and checksum basenames", () => {
	const hash = "a".repeat(64);
	expect(isSafeUnquotedExecPath("/tmp/app+1@dev")).toBe(true);
	expect(isSafeUnquotedExecPath("/tmp/unsafe path")).toBe(false);
	expect(parseSha256Sums(`${hash}  file.tar.gz\n`)).toEqual(
		new Map([["file.tar.gz", hash]]),
	);
	for (const name of ["../escape", "file..tar", "a/b", "a\\b"]) {
		expect(() => parseSha256Sums(`${hash}  ${name}\n`)).toThrow();
	}
});

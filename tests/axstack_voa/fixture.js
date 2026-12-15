import { afterEach } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import fleet from "../../configs/fleet-routing.json";

export const release = {
	version: 1,
	desktopVersion: "0.1.16",
	revision: "8b1a6d597f0d5672faa614149f13d587ba643a49",
	sha256: "111e909540f6d3f819e9bd853371f02bf9a2ecd63dc20cdfc66ffc5bd1ec5be9",
};
const appDigest =
	"a2ac3008b3335247ec097d3e09d08caf43ce7187fd40f46f930f0d4e4313c8de";
const homes = [];
afterEach(() => {
	for (const home of homes.splice(0))
		fs.rmSync(home, { recursive: true, force: true });
});

export function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

export function desktop({
	host = "io",
	installed = "2.3.0",
	latest = "2.3.0",
} = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "voa home-"));
	homes.push(home);
	const binDir = path.join(home, "custom bin");
	const shim = path.join(binDir, "axstack");
	if (installed) {
		const cli = path.join(
			home,
			"releases",
			installed,
			"package/bin/axstack.js",
		);
		write(shim, `exec bun "${cli}" "$@"\n`);
	}
	const app = path.join(home, ".local/share/t3code/T3-Code.AppImage");
	const identity = path.join(home, ".t3/userdata/environment-id");
	const settings = path.join(home, ".t3/userdata/desktop-settings.json");
	const root = path.join(home, ".local/share/axstack-now/0.1.16");
	const legacy = path.join(root, "1090929fba0c");
	const target = path.join(root, release.revision);
	write(app, "desktop");
	write(
		identity,
		`${fleet.hosts.find((h) => h.id === host)?.environmentId ?? host}\n`,
	);
	write(settings, '{"other":true}');
	function bind(directory) {
		write(
			settings,
			JSON.stringify({ other: true, customFrontend: { directory } }),
		);
	}
	function tree(directory) {
		write(path.join(directory, "index.html"), "fixture");
	}
	const calls = [];
	const fake = { release, digest: appDigest };
	const archive = "fixture";
	const options = {
		home,
		binDir,
		bunPath: "/fake/bun",
		detectOS: () => "debian-server",
		fetcher: async (url) =>
			url.endsWith("/latest")
				? Response.json({
						version: latest,
						dist: {
							tarball: "https://example.invalid/fixture.tgz",
							integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
						},
					})
				: new Response(archive),
		extractor: async (_, dir) =>
			write(path.join(dir, "package/bin/axstack.js"), "cli"),
		runner: async (exe, args, opts) => {
			const action = args[0] === "voa" ? args[1] : exe;
			if (exe === "/fake/bun" || ["check", "--version"].includes(args[0])) {
				return { exitCode: 0, stdout: "ok" };
			}
			calls.push({ action, exe, args, opts });
			if (fake.failure === action)
				return { exitCode: 1, stderr: "private details" };
			if (action === "sha256sum")
				return { exitCode: 0, stdout: `${fake.digest}  ${app}\n` };
			if (action === "release")
				return { exitCode: 0, stdout: JSON.stringify(fake.release) };
			if (action === "rsync") {
				tree(args.at(-1));
				fake.onCopy?.(args.at(-1));
				return { exitCode: 0 };
			}
			const directory = args[3];
			if (
				["verify", "install"].includes(action) &&
				fs.readFileSync(path.join(directory, "index.html"), "utf8") ===
					"fixture"
			) {
				if (action === "install") bind(directory);
				return { exitCode: 0 };
			}
			return { exitCode: 1 };
		},
	};
	return {
		home,
		shim,
		identity,
		settings,
		app,
		root,
		target,
		legacy,
		fake,
		options,
		calls,
		actions: () => calls.map((c) => c.action),
		bind,
		tree,
	};
}

import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
	checkAxstack,
	configureAxstack,
} from "../../src/helpers/configure_axstack.js";
import { desktop, release, write } from "./fixture.js";

test.each([
	[null, "installed"],
	["2.3.0", "kept"],
	["2.4.0", "kept-newer"],
])("stages, verifies and binds through the %s shim", async (installed, action) => {
	const f = desktop({ installed, host: "iobook" });
	let mode;
	f.fake.onCopy = (directory) => {
		mode = fs.statSync(directory).mode & 0o777;
	};
	const result = await configureAxstack(f.options);
	expect(result.release.action).toBe(action);
	expect(result.ok).toBe(true);
	expect(f.actions()).toEqual([
		"sha256sum",
		"release",
		"rsync",
		"verify",
		"install",
	]);
	expect(mode).toBe(0o700);
	const [, meta, fetch, verify, install] = f.calls;
	for (const call of [meta, verify, install]) {
		expect(call.exe).toBe(f.shim);
		expect(call.opts.env.HOME).toBe(f.home);
	}
	const staging = fetch.args.at(-1);
	expect(path.dirname(staging)).toBe(f.root);
	expect(staging).not.toBe(f.target);
	expect(fetch.args.at(-2)).toBe(
		`axat-vps:/root/.local/share/axstack/now-releases/${release.revision}/dist/`,
	);
	const transport = fetch.args.join(" ");
	for (const option of [
		"BatchMode=yes",
		"StrictHostKeyChecking=yes",
		"ConnectTimeout=",
		"--timeout=",
	]) {
		expect(transport).toContain(option);
	}
	expect(fetch.opts.timeout).toBeGreaterThan(0);
	expect(fetch.opts.timeout).toBeLessThanOrEqual(120000);
	expect(verify.args).toEqual(["voa", "verify", "--frontend", staging]);
	expect(install.args).toEqual([
		"voa",
		"install",
		"--frontend",
		f.target,
		"--settings",
		f.settings,
	]);
	expect(fs.readdirSync(f.root)).toEqual([release.revision]);
	expect(JSON.parse(fs.readFileSync(f.settings))).toEqual({
		other: true,
		customFrontend: { directory: f.target },
	});
	f.calls.length = 0;
	expect((await checkAxstack(f.options)).ok).toBe(true);
	expect(f.actions()).toEqual(["sha256sum", "release", "verify"]);
});

test.each([
	"io",
	"iobook",
])("preserves the verified legacy binding on %s without a receipt", async (host) => {
	const f = desktop({ host });
	f.tree(f.legacy);
	f.bind(f.legacy);
	const original = fs.statSync(f.settings, { bigint: true });
	const result = await configureAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(f.actions()).toEqual(["sha256sum", "release", "verify"]);
	expect(f.calls.at(-1).args.at(-1)).toBe(f.legacy);
	expect(fs.statSync(f.settings, { bigint: true }).ctimeNs).toBe(
		original.ctimeNs,
	);
	expect(fs.readdirSync(f.root)).toEqual(["1090929fba0c"]);
});

test("reuses a verified cached release and delegates prior ownership to Axstack", async () => {
	const f = desktop();
	f.tree(f.target);
	f.bind(path.join(f.home, ".local/share/axstack-now/0.1.15/abc123abc123"));
	const result = await configureAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(f.actions()).toEqual(["sha256sum", "release", "verify", "install"]);
	expect(f.calls.at(-1).args[3]).toBe(f.target);
});

test.each([
	["headless", { host: "axat-vps" }, () => {}],
	["missing ID", {}, (f) => fs.unlinkSync(f.identity)],
	["missing settings", {}, (f) => fs.unlinkSync(f.settings)],
	[
		"unsupported app",
		{},
		(f) => {
			f.fake.digest = "0".repeat(64);
		},
	],
	["older release", { latest: "2.2.1", installed: "2.2.1" }, () => {}],
	["prerelease", { installed: "2.3.0-rc.1" }, () => {}],
])("configuration skips %s", async (_, options, setup) => {
	const f = desktop(options);
	setup(f);
	const result = await configureAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(result.voa?.action).toBe("skipped");
	expect(f.actions().filter((a) => a !== "sha256sum")).toEqual([]);
	expect(fs.existsSync(f.root)).toBe(false);
});

test.each([
	"release",
	"rsync",
	"verify",
	"install",
])("contains %s failure and cleans staging", async (action) => {
	const f = desktop();
	f.fake.failure = action;
	const result = await configureAxstack(f.options);
	expect(result.ok).toBe(false);
	expect(f.actions().at(-1)).toBe(action);
	expect(result.voa.reason).toContain("--axstack");
	expect(result.voa.reason).not.toContain("private details");
	expect(fs.readFileSync(f.settings, "utf8")).toBe('{"other":true}');
	expect(fs.existsSync(f.root) ? fs.readdirSync(f.root) : []).toEqual(
		action === "install" ? [release.revision] : [],
	);
});

test.each([
	{ revision: "x".repeat(40) },
	{ revision: `${release.revision};echo x` },
	{ revision: [release.revision] },
	{ desktopVersion: "../elsewhere" },
	{ sha256: null },
	{ version: 2 },
])("rejects malformed release %j before transfer", async (patch) => {
	const f = desktop();
	f.fake.release = { ...release, ...patch };
	expect((await configureAxstack(f.options)).ok).toBe(false);
	expect(f.actions()).toEqual(["sha256sum", "release"]);
	expect(fs.existsSync(f.root)).toBe(false);
});

test.each([
	["file", (f) => write(f.target, "mine")],
	["unexpected tree", (f) => write(path.join(f.target, "index.html"), "mine")],
	[
		"dangling link",
		(f) => {
			fs.mkdirSync(f.root, { recursive: true });
			fs.symlinkSync("/missing", f.target);
		},
	],
	["parent link", (f) => fs.symlinkSync(f.home, path.dirname(f.root))],
	[
		"redirected settings",
		(f) => {
			fs.renameSync(f.settings, `${f.settings}.old`);
			fs.symlinkSync(`${f.settings}.old`, f.settings);
		},
	],
	["broken settings", (f) => write(f.settings, "{")],
])("protects existing files on %s", async (_, setup) => {
	const f = desktop();
	setup(f);
	const before = fs.readFileSync(f.settings);
	expect((await configureAxstack(f.options)).ok).toBe(false);
	expect(f.actions()).not.toContain("install");
	expect(f.actions()).not.toContain("rsync");
	expect(fs.readFileSync(f.settings)).toEqual(before);
});

test("does not replace a destination created during transfer", async () => {
	const f = desktop();
	f.fake.onCopy = () => fs.mkdirSync(f.target);
	expect((await configureAxstack(f.options)).ok).toBe(false);
	expect(fs.readdirSync(f.target)).toEqual([]);
	expect(fs.readdirSync(f.root)).toEqual([release.revision]);
	expect(f.actions()).not.toContain("install");
});

test("leaves an unrelated custom frontend in place when Axstack refuses ownership", async () => {
	const f = desktop();
	f.bind("/custom");
	const before = fs.readFileSync(f.settings);
	f.fake.failure = "install";
	expect((await configureAxstack(f.options)).ok).toBe(false);
	expect(fs.readFileSync(f.settings)).toEqual(before);
});

test.each([
	"file",
	"symlink",
])("refuses a settings %s changed during transfer", async (kind) => {
	const f = desktop();
	f.fake.onCopy = () => {
		f.bind("/custom");
		if (kind === "symlink") {
			fs.renameSync(f.settings, `${f.settings}.old`);
			fs.symlinkSync(`${f.settings}.old`, f.settings);
		}
	};
	expect((await configureAxstack(f.options)).ok).toBe(false);
	expect(f.actions()).not.toContain("install");
	expect(JSON.parse(fs.readFileSync(f.settings)).customFrontend.directory).toBe(
		"/custom",
	);
});

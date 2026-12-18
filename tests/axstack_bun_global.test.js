import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const cli = path.resolve(import.meta.dir, "../haoshoku.js");
const entryFor = (bin) => `../install/global/node_modules/axstack/${bin}`;
const entry = entryFor("bin/axstack.js");
const roots = [];

afterEach(() => {
	for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true });
});

function fixture(overrides = {}, link = entry) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "bun global-"));
	roots.push(root);
	const home = path.join(root, "home");
	const shim = path.join(home, ".local/bin/axstack");
	const globalBin = path.join(home, ".bun/bin/axstack");
	const file = path.resolve(path.dirname(globalBin), link);
	const manifest = path.join(path.dirname(file), "../package.json");
	const pkg = {
		name: "axstack",
		version: "3.0.0",
		bin: { axstack: "./bin/axstack.js" },
		...overrides,
	};
	for (const target of [shim, globalBin, file])
		fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.symlinkSync(globalBin, shim);
	fs.symlinkSync(link, globalBin);
	fs.writeFileSync(manifest, JSON.stringify(pkg));
	fs.writeFileSync(
		file,
		'#!/usr/bin/env bun\nconsole.log("axstack " + process.env.REPORT);\n',
		{ mode: 0o755 },
	);

	const preload = path.join(root, "guard.js");
	fs.writeFileSync(
		preload,
		`
		import fs from "node:fs";
		const record = s => fs.appendFileSync(process.env.TRACE, s + "\\n");
		const read = fs.readFileSync;
		fs.readFileSync = (p, ...args) => {
			if (String(p).startsWith(process.env.HOME)) record("read " + p);
			return read(p, ...args);
		};
		const parent = process.env.BLOCKED_PARENT;
		if (parent) {
			for (const op of ["lstatSync", "statSync", "existsSync", "realpathSync", "readlinkSync", "accessSync", "readdirSync"]) {
				const original = fs[op];
				fs[op] = (p, ...args) => {
					if (String(p).startsWith(parent + "/") || (p === parent && op !== "lstatSync"))
						record(op + " " + p);
					return original(p, ...args);
				};
			}
			const which = Bun.which;
			Bun.which = (name, ...args) => {
				if (name === "bun") record("lookup bun");
				return which(name, ...args);
			};
		}
		const spawn = Bun.spawnSync;
		Bun.spawnSync = (args, opts) => {
			record("exec " + args.join(" "));
			return spawn(args, opts);
		};
		globalThis.fetch = async url => {
			record("fetch " + url);
			if (url !== "https://registry.npmjs.org/axstack/latest") throw Error("unexpected download");
			return Response.json({ name: "axstack", version: "3.0.0", dist: {
				tarball: "https://fixture.invalid/release.tgz",
				integrity: "sha512-" + Buffer.alloc(64).toString("base64"),
			}});
		};
		`,
	);
	const snapshot = () =>
		fs
			.readdirSync(home, { recursive: true })
			.sort()
			.map((name) => {
				const p = path.join(home, name);
				const stat = fs.lstatSync(p, { bigint: true });
				return [
					name,
					stat.ino,
					stat.ctimeNs,
					stat.mode,
					stat.isSymbolicLink()
						? fs.readlinkSync(p)
						: stat.isFile() && fs.readFileSync(p, "utf8"),
				];
			});

	function run(flag, expected, report = pkg.version, blockedParent = "") {
		const trace = path.join(root, "trace");
		fs.writeFileSync(trace, "");
		const before = snapshot();
		const result = Bun.spawnSync(
			[process.execPath, "--preload", preload, cli, flag],
			{
				env: {
					HOME: home,
					TMPDIR: root,
					PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
					BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
					BUN_INSTALL_CACHE_DIR: path.join(root, "cache"),
					REPORT: report,
					TRACE: trace,
					BLOCKED_PARENT: blockedParent,
				},
				timeout: 5000,
			},
		);
		const output = result.stdout.toString() + result.stderr.toString();
		expect(result.exitCode, output).toBe(expected);
		expect(snapshot()).toEqual(before);
		const calls = fs.readFileSync(trace, "utf8").split("\n").filter(Boolean);
		return { calls, output };
	}
	return { home, shim, file, manifest, globalBin, run };
}

const check = "--axstack-check";
const setup = "--axstack";
test.each([
	"3.0.0",
	"3.1.0",
	"2.9.9",
	"3.0.0-rc.1",
])("verifies the Bun global shim for %s without replacing it", (version) => {
	const { run, shim } = fixture({ version });
	for (const flag of [check, setup, setup]) {
		const held = flag === setup && ["2.9.9", "3.0.0-rc.1"].includes(version);
		const { calls, output } = run(flag, held ? 1 : 0);
		expect(calls.filter((s) => s.startsWith("exec "))).toEqual([
			`exec ${shim} --version`,
		]);
		expect(calls.filter((s) => s.startsWith("fetch "))).toEqual(
			flag === setup ? ["fetch https://registry.npmjs.org/axstack/latest"] : [],
		);
		if (held) expect(output).toContain("bun add -g axstack@latest");
	}
});

test.each([
	{ name: "other" },
	{ version: "invalid" },
	{ bin: { axstack: "other.js" } },
])("rejects an invalid global binding %j before execution", (bad) => {
	const { run } = fixture(bad);
	for (const flag of [check, setup])
		expect(run(flag, 1).calls.filter((s) => s.startsWith("exec "))).toEqual([]);
});

test("rejects a working global executable reporting a different version", () => {
	const { run, shim } = fixture();
	for (const flag of [check, setup]) {
		const { calls, output } = run(flag, 1, "3.0.01");
		expect(calls).toContain(`exec ${shim} --version`);
		expect(output).toContain("expected Axstack package version");
	}
});

test.each([
	"shim",
	"globalBin",
	"manifest",
	"file",
	"ancestor",
	"localBin",
])("holds redirected %s without reading targets or running anything", (key) => {
	const f = fixture();
	const target = {
		...f,
		ancestor: path.join(f.home, ".bun/install"),
		localBin: path.dirname(f.shim),
	}[key];
	const other = path.join(path.dirname(f.home), "other");
	fs.renameSync(target, other);
	fs.symlinkSync(other, target);
	for (const flag of [check, setup]) expect(f.run(flag, 1).calls).toEqual([]);
});

for (const dir of [".local", ".local/bin"]) {
	for (const kind of ["missing", "working"]) {
		test.each([
			check,
			setup,
		])(`%s holds a ${kind} shim under redirected ~/${dir} without probing it`, (flag) => {
			const { home, shim, file, run } = fixture();
			fs.unlinkSync(shim);
			if (kind === "working") {
				const pkg = path.join(
					home,
					".local/share/axstack/releases/3.0.0/package",
				);
				fs.mkdirSync(path.dirname(pkg), { recursive: true });
				fs.renameSync(path.dirname(path.dirname(file)), pkg);
				fs.writeFileSync(
					shim,
					`#!/bin/sh\nexec '${process.execPath}' '${pkg}/bin/axstack.js' "$@"\n`,
					{ mode: 0o755 },
				);
				expect(run(check, 0).calls).toContain(`exec ${shim} --version`);
			}

			// Keep the target inside the snapshot so identical rewrites fail too.
			const parent = path.join(home, dir);
			const target = path.join(home, "redirected");
			fs.renameSync(parent, target);
			fs.symlinkSync(target, parent);
			const { output, calls } = run(flag, 1, undefined, parent);
			expect(output).toContain("shim: unknown");
			expect(output).toContain(`~/${dir}`);
			expect(output).toContain("real directory");
			expect(output).not.toMatch(/shim: (present|missing)|unparsable/);
			expect(calls).toEqual([]);
		});
	}
}

test.each([
	check,
	setup,
])("%s explains which shim links are supported", (flag) => {
	const { shim, run } = fixture();
	fs.unlinkSync(shim);
	fs.symlinkSync("../../.bun/bin/axstack", shim);
	const { output, calls } = run(flag, 1);
	expect(calls).toEqual([]);
	expect(output).toContain("Bun global");
	expect(output).toContain("~/.bun/bin/axstack");
	expect(output).not.toContain("unparsable");
});

test("verifies a Bun global link to the manifest's bin/axstack-entry.js", () => {
	const bin = "bin/axstack-entry.js";
	const { run, shim } = fixture({ bin: { axstack: bin } }, entryFor(bin));
	for (const flag of [check, setup]) {
		const { calls, output } = run(flag, 0);
		expect(
			calls.filter((s) => s.startsWith("exec ")),
			output,
		).toEqual([`exec ${shim} --version`]);
	}
});

test.each([
	["bin/axstack-entry.js", "bin/axstack.js"],
	["bin/axstack.js", "bin/axstack-entry.js"],
	["bin/other.js", "bin/other.js"],
])("rejects a global manifest naming %s when the link targets %s", (named, linked) => {
	const { run } = fixture({ bin: { axstack: named } }, entryFor(linked));
	for (const flag of [check, setup])
		expect(run(flag, 1).calls.filter((s) => s.startsWith("exec "))).toEqual([]);
});

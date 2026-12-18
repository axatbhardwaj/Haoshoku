import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startRunLog } from "../src/common/run_log.js";
import {
	checkAxstack,
	configureAxstack as runConfigureAxstack,
} from "../src/helpers/configure_axstack.js";

const LATEST_VERSION = "0.24.7";
const REGISTRY_URL = "https://registry.npmjs.org/axstack/latest";
const homes = [];

function configureAxstack(options) {
	return runConfigureAxstack({
		bunPath: "/test/bin/bun",
		fetcher: registryFetcher(),
		extractor: makeExtractor([]),
		runner: async () => ({ exitCode: 0, stdout: LATEST_VERSION }),
		...options,
	});
}
const ENTRY_BIN = "bin/axstack-entry.js";
const manifest = (version, bin = "bin/axstack.js") => ({
	name: "axstack",
	version,
	bin: { axstack: bin },
});
function seed(home, version, bin) {
	const target = releasePaths(home, version, bin);
	fs.mkdirSync(path.dirname(target.cli), { recursive: true });
	fs.mkdirSync(target.binDir, { recursive: true });
	fs.writeFileSync(target.cli, "custom cli");
	fs.writeFileSync(
		path.join(target.release, "package.json"),
		JSON.stringify(manifest(version, bin)),
	);
	fs.writeFileSync(target.shim, `#!/bin/sh\nexec bun "${target.cli}" "$@"\n`, {
		mode: 0o755,
	});
	return target;
}
function registryFetcher(downloaded = fixture(), requests = []) {
	return async (url) => {
		requests.push(url);
		if (url === REGISTRY_URL) return Response.json(downloaded.metadata);
		if (url === downloaded.metadata.dist.tarball)
			return new Response(downloaded.archive);
		throw new Error(`unexpected URL: ${url}`);
	};
}

function makeHome() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-axstack-"));
	homes.push(home);
	return home;
}

function fixture(bytes = "fixture axstack archive") {
	const archive = Buffer.from(bytes);
	return {
		archive,
		metadata: {
			name: "axstack",
			version: LATEST_VERSION,
			dist: {
				tarball: `https://registry.npmjs.org/axstack/-/axstack-${LATEST_VERSION}.tgz`,
				integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
			},
		},
	};
}

function paths(home) {
	return {
		binDir: path.join(home, ".local", "bin"),
		dataDir: path.join(home, ".local", "share", "axstack"),
	};
}

function makeExtractor(calls, bin) {
	return async (_archivePath, destination) => {
		calls.push(destination);
		const packageRoot = path.join(destination, "package");
		fs.mkdirSync(path.join(packageRoot, "bin"), { recursive: true });
		fs.writeFileSync(path.join(packageRoot, "bin", "axstack.js"), "cli");
		fs.writeFileSync(path.join(packageRoot, ENTRY_BIN), "entry");
		fs.writeFileSync(
			path.join(packageRoot, "package.json"),
			JSON.stringify(manifest(LATEST_VERSION, bin)),
		);
	};
}

function releasePaths(home, version = LATEST_VERSION, bin = "bin/axstack.js") {
	const target = paths(home);
	const release = path.join(target.dataDir, "releases", version, "package");
	return {
		...target,
		cli: path.join(release, bin),
		release,
		shim: path.join(target.binDir, "axstack"),
	};
}

afterEach(() => {
	for (const home of homes.splice(0)) {
		fs.rmSync(home, { force: true, recursive: true });
	}
});

describe("configureAxstack", () => {
	it.each([
		false,
		true,
	])("requires Bun before changing releases or shims (existing=%s)", async (existing) => {
		const home = makeHome();
		const target = releasePaths(home);
		const original = `#!/bin/sh\nexec bun '${target.cli}' "$@"\n`;
		if (existing) {
			fs.mkdirSync(target.binDir, { recursive: true });
			fs.writeFileSync(target.shim, original);
		}
		const requests = [];
		const invocations = [];
		const run = startRunLog({ env: { HOME: home, XDG_STATE_HOME: home } });
		const result = await configureAxstack({
			...target,
			home,
			bunPath: undefined,
			which: () => null,
			fetcher: registryFetcher(fixture(), requests),
			extractor: makeExtractor([]),
			runner: async (...args) => {
				invocations.push(args);
				return { exitCode: 0, stderr: "", stdout: LATEST_VERSION };
			},
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toContain("Bun required for Axstack");
		expect(requests).toEqual([]);
		expect(invocations).toEqual([]);
		expect(fs.existsSync(target.dataDir)).toBe(false);
		if (existing) expect(fs.readFileSync(target.shim, "utf8")).toBe(original);
		else expect(fs.existsSync(target.shim)).toBe(false);
		const summary = [];
		run.finish(0, (line) => summary.push(line));
		expect(summary.at(-1)).toContain("Bun required");
		expect(summary.at(-1)).toContain("haoshoku --axstack");
	});

	it.each([
		null,
		{},
		{ ...fixture().metadata, name: "other" },
		{ ...fixture().metadata, version: "../unsafe" },
		{
			...fixture().metadata,
			dist: {
				...fixture().metadata.dist,
				tarball: "http://example.com/archive",
			},
		},
		{
			...fixture().metadata,
			dist: { ...fixture().metadata.dist, integrity: "sha256-abcd" },
		},
		{
			...fixture().metadata,
			dist: { ...fixture().metadata.dist, integrity: "sha512-invalid" },
		},
	])("rejects malformed registry metadata %j without touching an existing shim", async (metadata) => {
		const home = makeHome();
		const target = releasePaths(home, "0.7.0");
		fs.mkdirSync(target.binDir, { recursive: true });
		fs.writeFileSync(target.shim, `exec bun "${target.cli}" "$@"\n`);
		const before = fs.readFileSync(target.shim);
		const requests = [];
		const result = await configureAxstack({
			...target,
			home,
			fetcher: async (url) => {
				requests.push(url);
				return Response.json(metadata);
			},
			extractor: async () => {
				throw new Error("must not extract");
			},
			runner: async () => {
				throw new Error("must not run");
			},
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toContain("metadata");
		expect(requests).toEqual([REGISTRY_URL]);
		expect(fs.readFileSync(target.shim)).toEqual(before);
		expect(fs.existsSync(target.dataDir)).toBe(false);
	});

	it.each([
		"unreachable",
		"http",
		"json",
		"tarball",
	])("keeps an installed shim when the registry or tarball fails: %s", async (failure) => {
		const home = makeHome();
		const target = releasePaths(home, "0.7.0");
		fs.mkdirSync(target.binDir, { recursive: true });
		fs.writeFileSync(target.shim, `exec bun "${target.cli}" "$@"\n`);
		const before = fs.readFileSync(target.shim);
		const result = await configureAxstack({
			...target,
			home,
			fetcher: async (url) => {
				if (failure === "unreachable") throw new Error("registry unreachable");
				if (failure === "http") return new Response("", { status: 503 });
				if (failure === "json") return new Response("invalid json");
				return url === REGISTRY_URL
					? Response.json(fixture().metadata)
					: new Response("", { status: 404 });
			},
		});
		expect(result.ok).toBe(false);
		expect(fs.readFileSync(target.shim)).toEqual(before);
		expect(fs.existsSync(target.dataDir)).toBe(false);
	});

	it("rejects an integrity mismatch before writing the release or shim", async () => {
		const home = makeHome();
		const target = releasePaths(home, "0.7.0");
		const shimPath = target.shim;
		fs.mkdirSync(target.binDir, { recursive: true });
		fs.writeFileSync(
			shimPath,
			`#!/bin/sh\nexec bun ${JSON.stringify(target.cli)} "$@"\n`,
			{ mode: 0o755 },
		);
		const shimBefore = fs.readFileSync(shimPath);
		const result = await configureAxstack({
			...target,
			fetcher: registryFetcher({
				...fixture(),
				archive: Buffer.from("wrong archive"),
			}),
			extractor: async () => {
				throw new Error("must not extract");
			},
			home,
		});

		expect(result.ok).toBe(false);
		expect(result.release.version).toBe(LATEST_VERSION);
		expect(result.release.action).toBe("kept");
		expect(result.reason).toContain("integrity");
		expect(fs.existsSync(target.dataDir)).toBe(false);
		expect(fs.readFileSync(shimPath)).toEqual(shimBefore);
	});

	it("reports a download failure without writing the release or shim", async () => {
		const home = makeHome();
		const target = paths(home);
		const result = await configureAxstack({
			...target,
			fetcher: async () => {
				throw new Error("network unavailable");
			},
			home,
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toBe("network unavailable");
		expect(fs.existsSync(target.dataDir)).toBe(false);
		expect(fs.existsSync(path.join(target.binDir, "axstack"))).toBe(false);
	});

	it("installs the verified release and only probes its version", async () => {
		const home = makeHome();
		const target = releasePaths(home);
		const downloaded = fixture();
		const requests = [];
		const extracted = [];
		const invocations = [];
		const result = await configureAxstack({
			...target,
			bunPath: "/test/bin/bun",
			extractor: makeExtractor(extracted),
			fetcher: registryFetcher(downloaded, requests),
			home,
			runner: async (executable, args) => {
				invocations.push([executable, ...args]);
				return { exitCode: 0, stderr: "", stdout: LATEST_VERSION };
			},
		});

		expect(result.ok).toBe(true);
		expect(result.release).toEqual({
			action: "installed",
			version: LATEST_VERSION,
		});
		expect(requests).toEqual([REGISTRY_URL, downloaded.metadata.dist.tarball]);
		expect(extracted).toHaveLength(1);
		expect(fs.existsSync(target.cli)).toBe(true);
		expect(fs.statSync(target.shim).mode & 0o777).toBe(0o755);
		expect(fs.readFileSync(target.shim, "utf8")).toBe(
			`#!/bin/sh\nexec '/test/bin/bun' '${target.cli}' "$@"\n`,
		);

		expect(invocations).toHaveLength(1);
		expect(invocations[0][0]).toBe("/test/bin/bun");
		expect(invocations[0][1]).toEndWith("/package/bin/axstack.js");
		expect(invocations[0].slice(2)).toEqual(["--version"]);
	});
	it("removes stale staging directories and makes the release traversable", async () => {
		const home = makeHome();
		const target = releasePaths(home);
		const releasesDir = path.dirname(path.dirname(target.release));
		const stale = path.join(releasesDir, `.${LATEST_VERSION}-stale`);
		fs.mkdirSync(stale, { recursive: true });
		fs.writeFileSync(path.join(stale, "partial"), "interrupted");
		const downloaded = fixture();
		const result = await configureAxstack({
			...target,
			extractor: makeExtractor([]),
			fetcher: registryFetcher(downloaded),
			home,
			runner: async () => ({ exitCode: 0, stderr: "", stdout: LATEST_VERSION }),
		});

		expect(result.ok).toBe(true);
		expect(fs.existsSync(stale)).toBe(false);
		expect(fs.statSync(path.dirname(target.release)).mode & 0o777).toBe(0o755);
	});

	it("keeps an unparsable existing shim and reports a failure", async () => {
		const home = makeHome();
		const target = releasePaths(home, "development");
		fs.mkdirSync(path.dirname(target.cli), { recursive: true });
		fs.mkdirSync(target.binDir, { recursive: true });
		fs.writeFileSync(
			path.join(target.release, "package.json"),
			JSON.stringify({ version: "development" }),
		);
		fs.writeFileSync(
			target.shim,
			`#!/bin/sh\nexec bun ${JSON.stringify(target.cli)} "$@"\n`,
		);
		const before = fs.readFileSync(target.shim);
		const requests = [];
		const result = await configureAxstack({
			...target,
			fetcher: registryFetcher(fixture(), requests),
			home,
		});

		expect(result.ok).toBe(false);
		expect(result.release.action).toBe("kept");
		expect(result.reason).toContain("unparsable");
		expect(requests).toEqual([]);
		expect(fs.readFileSync(target.shim)).toEqual(before);
	});

	it.each([
		["0.25.0", "kept-newer"],
		["0.24.8-abc123", "kept-newer"],
		[LATEST_VERSION, "kept"],
		[`${LATEST_VERSION}-abc123`, "kept-user-managed"],
	])("checks retained %s without replacing or downloading", async (version, action) => {
		const home = makeHome(),
			target = seed(home, version),
			requests = [],
			calls = [];
		const before = fs.readFileSync(target.shim);
		const result = await configureAxstack({
			home,
			fetcher: registryFetcher(fixture(), requests),
			runner: async (exe, args) => {
				calls.push([exe, ...args]);
				return { exitCode: 0, stdout: version };
			},
		});
		expect(result.ok).toBe(true);
		expect(result.release).toEqual({ version, action });
		expect(requests).toEqual([REGISTRY_URL]);
		expect(calls).toEqual([[target.shim, "--version"]]);
		expect(fs.readFileSync(target.shim)).toEqual(before);
		expect(fs.readFileSync(target.cli, "utf8")).toBe("custom cli");
	});
	it.each([
		"name",
		"bin",
		"version",
		"missing CLI",
		"probe",
		"exit",
		"throw",
		"extract",
		"cached",
	])("keeps a working shim on invalid upgrade: %s", async (kind) => {
		const home = makeHome(),
			old = seed(home, "0.1.0"),
			target = releasePaths(home);
		const before = fs.readFileSync(old.shim),
			calls = [];
		if (kind === "cached") {
			fs.mkdirSync(path.dirname(target.cli), { recursive: true });
			fs.writeFileSync(target.cli, "bad cache");
		}
		const result = await configureAxstack({
			home,
			extractor: async (file, dir) => {
				if (kind === "extract") throw Error("failed");
				await makeExtractor([])(file, dir);
				if (kind === "missing CLI")
					fs.unlinkSync(path.join(dir, "package/bin/axstack.js"));
				if (["name", "bin", "version"].includes(kind))
					fs.writeFileSync(
						path.join(dir, "package/package.json"),
						JSON.stringify({ ...manifest(LATEST_VERSION), [kind]: "wrong" }),
					);
			},
			runner: async (_exe, args) => {
				calls.push(args);
				if (kind === "throw") throw Error("failed");
				return {
					exitCode: kind === "exit" ? 1 : 0,
					stdout: kind === "probe" ? `${LATEST_VERSION}0` : LATEST_VERSION,
				};
			},
		});
		expect(result.ok).toBe(false);
		expect(fs.readFileSync(old.shim)).toEqual(before);
		expect(fs.readFileSync(old.cli, "utf8")).toBe("custom cli");
		if (kind !== "cached") expect(fs.existsSync(target.release)).toBe(false);
		if (!["probe", "exit", "throw"].includes(kind)) expect(calls).toEqual([]);
	});
	it("upgrades without preparing T3, deploying routing or compiling tools", async () => {
		const home = makeHome(),
			old = seed(home, "0.1.0"),
			target = releasePaths(home),
			calls = [];
		const result = await configureAxstack({
			home,
			detectOS: () => {
				calls.push("OS");
				return "arch";
			},
			captureCommandImpl: async (cmd) => {
				calls.push(cmd);
				return { exitCode: 1 };
			},
			latestStableImpl: async () => {
				throw Error("unexpected lookup");
			},
			extractor: async (file, dir) => {
				await makeExtractor([])(file, dir);
				const tools = path.join(dir, "package/tools/axnet-load");
				fs.mkdirSync(tools, { recursive: true });
				fs.writeFileSync(path.join(tools, "axnet-load.js"), "fixture");
			},
			runner: async (_exe, args) => {
				calls.push(args.slice(1));
				return { exitCode: 0, stdout: LATEST_VERSION };
			},
		});
		expect(calls).toEqual([["--version"]]);
		expect(result.ok).toBe(true);
		expect(fs.readFileSync(target.shim, "utf8")).toContain(target.cli);
		expect(fs.readFileSync(old.cli, "utf8")).toBe("custom cli");
		expect(fs.readdirSync(home)).toEqual([".local"]);
	});
});
describe("checkAxstack", () => {
	it("distinguishes unverified shim presence from missing and present", async () => {
		const home = makeHome();
		expect((await checkAxstack({ home })).shim.present).toBe(false);
		const { binDir } = seed(home, LATEST_VERSION);
		const runner = async () => ({ exitCode: 0, stdout: LATEST_VERSION });
		expect((await checkAxstack({ home, runner })).shim.present).toBe(true);
		const target = path.join(home, "redirected");
		fs.renameSync(binDir, target);
		fs.symlinkSync(target, binDir);
		const result = await checkAxstack({ home, runner });
		expect(result.ok).toBe(false);
		expect(result.shim.present).toBeNull();
		expect(result.shim.version).toBeNull();
	});

	it.each([
		"missing",
		"unparsable",
		"wrong bin",
		"wrong version",
		"missing cli",
		"decoy",
	])("skips commands for %s", async (kind) => {
		const home = makeHome(),
			target = releasePaths(home),
			calls = [];
		if (kind !== "missing") {
			seed(home, LATEST_VERSION);
			if (kind === "unparsable") fs.writeFileSync(target.shim, "exit 7");
			if (kind === "decoy")
				fs.writeFileSync(
					target.shim,
					`#!/bin/sh\n# ${target.cli}\necho ${LATEST_VERSION}\n`,
				);
			if (kind === "missing cli") fs.unlinkSync(target.cli);
			if (kind.startsWith("wrong"))
				fs.writeFileSync(
					path.join(target.release, "package.json"),
					JSON.stringify({
						...manifest(LATEST_VERSION),
						[kind.split(" ")[1]]: "wrong",
					}),
				);
		}
		const runner = async (...args) => {
			calls.push(args);
			return { exitCode: 0, stdout: LATEST_VERSION };
		};
		expect((await checkAxstack({ home, runner })).ok).toBe(false);
		if (kind !== "missing")
			expect((await configureAxstack({ home, runner })).ok).toBe(false);
		expect(calls).toEqual([]);
	});
	it.each([
		"",
		"3.0.0",
		"0.24.70",
		"0.24.7\nother",
		"0.24.7-dev",
	])("rejects misleading output %j even with exit zero", async (stdout) => {
		const home = makeHome();
		seed(home, LATEST_VERSION);
		const runner = async () => ({ exitCode: 0, stdout });
		expect((await checkAxstack({ home, runner })).ok).toBe(false);
		expect((await configureAxstack({ home, runner })).ok).toBe(false);
	});
});

it("refuses an upgrade when a stale path hides a newer package", async () => {
	const home = makeHome(),
		target = seed(home, "0.1.0");
	const before = fs.readFileSync(target.shim);
	fs.writeFileSync(
		path.join(target.release, "package.json"),
		JSON.stringify(manifest("5.0.0")),
	);
	expect((await configureAxstack({ home })).ok).toBe(false);
	expect(fs.readFileSync(target.shim)).toEqual(before);
});

it("retains a custom package outside releases with an absolute Bun command", async () => {
	const home = makeHome(),
		target = seed(home, LATEST_VERSION);
	const custom = path.join(home, "my build/package");
	fs.mkdirSync(path.dirname(custom));
	fs.renameSync(target.release, custom);
	const original = `#!/bin/sh\nexec /usr/bin/bun "${custom}/bin/axstack.js" "$@"\n`;
	fs.writeFileSync(target.shim, original);
	expect((await configureAxstack({ home })).ok).toBe(true);
	expect(fs.readFileSync(target.shim, "utf8")).toBe(original);
});

describe("Axstack entry bin from the package manifest", () => {
	const runner = (calls) => async (executable, args) => {
		calls.push([executable, ...args]);
		return { exitCode: 0, stderr: "", stdout: LATEST_VERSION };
	};

	it("installs a release whose manifest names bin/axstack-entry.js", async () => {
		const home = makeHome();
		const target = releasePaths(home, LATEST_VERSION, ENTRY_BIN);
		const calls = [];
		const result = await configureAxstack({
			...target,
			home,
			extractor: makeExtractor([], ENTRY_BIN),
			runner: runner(calls),
		});
		expect(result.reason).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(fs.readFileSync(target.shim, "utf8")).toBe(
			`#!/bin/sh\nexec '/test/bin/bun' '${target.cli}' "$@"\n`,
		);
		expect(calls).toHaveLength(1);
		expect(calls[0][1]).toEndWith("/package/bin/axstack-entry.js");
		expect((await checkAxstack({ home, runner: runner([]) })).ok).toBe(true);
	});

	it("upgrades an older bin/axstack.js shim to the entry shim", async () => {
		const home = makeHome();
		seed(home, "0.24.6");
		const target = releasePaths(home, LATEST_VERSION, ENTRY_BIN);
		const result = await configureAxstack({
			...target,
			home,
			extractor: makeExtractor([], ENTRY_BIN),
			runner: runner([]),
		});
		expect(result.ok).toBe(true);
		expect(result.release).toEqual({
			action: "installed",
			version: LATEST_VERSION,
		});
		expect(fs.readFileSync(target.shim, "utf8")).toContain(
			`/releases/${LATEST_VERSION}/package/bin/axstack-entry.js'`,
		);
	});

	it.each([
		"./bin/axstack-entry.js",
		"./bin/axstack.js",
	])("accepts the ./ form %s", async (bin) => {
		const home = makeHome();
		const target = releasePaths(home, LATEST_VERSION, bin.slice(2));
		const result = await configureAxstack({
			...target,
			home,
			extractor: makeExtractor([], bin),
			runner: runner([]),
		});
		expect(result.ok).toBe(true);
		expect(fs.readFileSync(target.shim, "utf8")).toContain(`'${target.cli}'`);
	});

	it.each([
		"bin/evil.js",
		"../x.js",
		"bin/../bin/axstack-entry.js",
		"/bin/axstack-entry.js",
		"bin/axstack-entry.js/",
		"",
	])("fails closed on a disallowed manifest bin %j", async (bin) => {
		const home = makeHome();
		const target = releasePaths(home);
		const calls = [];
		const result = await configureAxstack({
			...target,
			home,
			extractor: makeExtractor([], bin),
			runner: runner(calls),
		});
		expect(result.ok).toBe(false);
		expect(result.reason).toContain("bin mismatch");
		expect(fs.existsSync(target.shim)).toBe(false);
		expect(calls).toEqual([]);
	});

	it.each([
		["bin/axstack-entry.js", "bin/axstack.js"],
		["bin/axstack.js", "bin/axstack-entry.js"],
	])("fails closed when the manifest names %s but the shim runs %s", async (named, shimmed) => {
		const home = makeHome();
		const target = seed(home, LATEST_VERSION, shimmed);
		const other = path.join(target.release, named);
		fs.writeFileSync(other, "other");
		fs.writeFileSync(
			path.join(target.release, "package.json"),
			JSON.stringify(manifest(LATEST_VERSION, named)),
		);
		const before = fs.readFileSync(target.shim, "utf8");
		const calls = [];
		expect((await checkAxstack({ home, runner: runner(calls) })).ok).toBe(
			false,
		);
		expect((await configureAxstack({ home, runner: runner(calls) })).ok).toBe(
			false,
		);
		expect(calls).toEqual([]);
		expect(fs.readFileSync(target.shim, "utf8")).toBe(before);
	});
});

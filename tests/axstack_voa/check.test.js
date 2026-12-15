import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { checkAxstack } from "../../src/helpers/configure_axstack.js";
import { desktop, release, write } from "./fixture.js";

test.each([
	"io",
	"iobook",
])("checks the bound directory on %s without needing a receipt", async (host) => {
	const f = desktop({ host });
	f.bind(f.legacy);
	f.tree(f.legacy);
	const before = fs.readFileSync(f.settings);
	const result = await checkAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(f.actions()).toEqual(["sha256sum", "release", "verify"]);
	expect(f.calls[0].args.at(-1)).toBe(f.app);
	expect(f.calls[1].args).toEqual(["voa", "release", "--json"]);
	expect(f.calls[2].args).toEqual(["voa", "verify", "--frontend", f.legacy]);
	for (const { exe, opts } of f.calls.slice(1)) {
		expect(exe).toBe(f.shim);
		expect(opts.env.HOME).toBe(f.home);
	}
	expect(result.lines.join("\n")).toMatch(/VOA.*verified/);
	expect(fs.readFileSync(f.settings)).toEqual(before);
	expect(fs.readdirSync(f.root)).toEqual(["1090929fba0c"]);
});

test.each([
	"iobox",
	"iosatellite",
	"axat-vps",
	"unknown",
])("ignores %s even with a spoofed deployed policy", async (host) => {
	const f = desktop({ host });
	write(
		path.join(f.home, ".config/haoshoku/fleet-routing.json"),
		JSON.stringify({
			hosts: [
				{ id: "io", environmentId: fs.readFileSync(f.identity, "utf8").trim() },
			],
		}),
	);
	const result = await checkAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(result.voa?.action).toBe("skipped");
	expect(f.actions()).toEqual([]);
});

test.each([
	["missing ID", (f) => fs.unlinkSync(f.identity), /start T3/i],
	["missing desktop", (f) => fs.unlinkSync(f.app), /AppImage/],
	["uninitialized", (f) => fs.unlinkSync(f.settings), /start T3/i],
	[
		"different desktop",
		(f) => {
			f.fake.digest = "0".repeat(64);
		},
		/unsupported.*0\.1\.16/i,
	],
	["older release", () => {}, /2\.3\.0/],
])("explains safe skip for %s", async (scenario, setup, reason) => {
	const f = desktop({
		installed: scenario === "older release" ? "2.2.9" : "2.3.0",
	});
	setup(f);
	const result = await checkAxstack(f.options);
	expect(result.ok).toBe(true);
	expect(result.lines.join("\n")).toMatch(reason);
	expect(result.voa?.action).toBe("skipped");
	expect(f.actions().filter((a) => a !== "sha256sum")).toEqual([]);
	expect(fs.existsSync(f.root)).toBe(false);
});

test.each([
	["unbound", () => {}],
	["unrelated", (f) => f.bind("/custom")],
	[
		"server",
		(f) =>
			write(
				f.settings,
				'{"customFrontend":{"server":"https://example.invalid"}}',
			),
	],
	["malformed", (f) => write(f.settings, "{")],
	["missing tree", (f) => f.bind(f.target)],
	[
		"tampered",
		(f) => {
			f.bind(f.legacy);
			write(path.join(f.legacy, "index.html"), "drift");
		},
	],
	[
		"alias",
		(f) => {
			f.bind(f.target);
			f.tree(f.legacy);
			fs.symlinkSync(f.legacy, f.target);
		},
	],
	["noncanonical", (f) => f.bind(`${f.legacy}/../1090929fba0c`)],
	[
		"broken release",
		(f) => {
			f.fake.release = { ...release, version: 3 };
		},
	],
])("read-only check fails for %s", async (_, setup) => {
	const f = desktop();
	setup(f);
	const before = fs.readFileSync(f.settings);
	const paths = fs.readdirSync(f.home, { recursive: true });
	const result = await checkAxstack(f.options);
	expect(result.ok).toBe(false);
	expect(result.lines.join("\n")).toMatch(/VOA.*failed.*--axstack/);
	expect(
		f.actions().every((a) => ["sha256sum", "release", "verify"].includes(a)),
	).toBe(true);
	expect(fs.readFileSync(f.settings)).toEqual(before);
	expect(fs.readdirSync(f.home, { recursive: true })).toEqual(paths);
});

test("a server and directory together are not a managed directory", async () => {
	const f = desktop();
	f.tree(f.target);
	write(
		f.settings,
		JSON.stringify({
			customFrontend: {
				directory: f.target,
				server: "https://example.invalid",
			},
		}),
	);
	expect((await checkAxstack(f.options)).ok).toBe(false);
	expect(f.actions()).not.toContain("verify");
});

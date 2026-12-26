import { beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const settings = ".config/vicinae/settings.json";
const desktop = ".local/share/applications/vicinae.desktop";
const service = ".config/systemd/user/vicinae.service";
const theme = ".config/omarchy/themed/vicinae.toml.tpl";
const executable = ".local/bin/vicinae";
let home;
const preload = path.join(homedir(), "host-vicinae.js");
const file = (name) => path.join(home, name);
const read = (name) => fs.readFileSync(file(name), "utf8");

function put(name, data = '#!/bin/sh\necho called >> "$HOME/calls"\n') {
	fs.mkdirSync(path.dirname(file(name)), { recursive: true });
	fs.writeFileSync(file(name), data, { mode: 0o700 });
}

beforeEach(() => {
	home = fs.mkdtempSync(path.join(homedir(), "desktop "));
	put(executable);
	put(".local/bin/omarchy");
	fs.writeFileSync(
		preload,
		`import os from "node:os";
import {mock} from "bun:test";
mock.module("node:os", () => ({...os, default:os, hostname:()=>process.env.TEST_HOST}));`,
	);
});

function run(host = "iobook", ...args) {
	const result = Bun.spawnSync(
		[
			process.execPath,
			"--preload",
			preload,
			"haoshoku.js",
			"--vicinae",
			...args,
		],
		{
			env: {
				BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
				HOME: home,
				PATH: file(".local/bin"),
				TEST_HOST: host,
			},
		},
	);
	return {
		code: result.exitCode,
		output: result.stdout.toString() + result.stderr.toString(),
	};
}

test("standalone mode appears in help and conflicts with other modes", () => {
	expect(run("io", "--help").output).toMatch(/--vicinae\s+Restore/);
	expect(run("io", "--audio").code).toBe(2);
});

test("restores only stock files and quotes every action for this home", () => {
	expect(run().code).toBe(0);
	expect(read(desktop).match(/^Exec=.*$/gm)).toEqual(
		["toggle", "open", "close", "toggle"].map(
			(action) => `Exec="${file(executable)}" ${action}`,
		),
	);
	expect(read(service)).toContain("ExecStart=%h/.local/bin/vicinae server");
	expect(read(theme)).toContain("{{ background }}");
	expect(JSON.parse(read(settings)).providers.ai.preferences).toEqual({
		enableTools: false,
	});
	expect(fs.readdirSync(file(".config"), { recursive: true }).sort()).toEqual([
		"omarchy",
		"omarchy/themed",
		"omarchy/themed/vicinae.toml.tpl",
		"systemd",
		"systemd/user",
		"systemd/user/vicinae.service",
		"vicinae",
		"vicinae/settings.json",
	]);
	expect(fs.existsSync(file("calls"))).toBe(false);
});

test("escapes desktop string and Exec quoting separately", () => {
	const old = home;
	home += ' "$`';
	fs.renameSync(old, home);
	expect(run()).toMatchObject({ code: 0 });
	const escaped = `${old} ${['"', "$", "`"].map((c) => `\\\\${c}`).join("")}`;
	expect(read(desktop)).toContain(
		`Exec="${escaped}/.local/bin/vicinae" toggle`,
	);
});

test.each([
	"io",
	"iobook",
	"new-pc",
])("only io with existing OpenCode gets Quick AI on %s", (host) => {
	put(".local/bin/opencode");
	expect(run(host).code).toBe(0);
	const profile = JSON.parse(read(settings));
	expect(profile.providers.ai.preferences).toEqual(
		host === "io"
			? {
					enableTools: false,
					providers: { opencode: { type: "opencode", fields: {} } },
					defaultModel: "opencode:opencode/deepseek-v4.1-flash-free",
				}
			: { enableTools: false },
	);
	expect(profile.providers.clipboard.preferences.monitoring).toBe(false);
	expect(profile.providers.files.preferences.autoIndexing).toBe(false);
	expect(profile.telemetry.system_info).toBe(false);
	expect(fs.existsSync(file("calls"))).toBe(false);
});

test("io without OpenCode uses the portable profile", () => {
	expect(run("io").code).toBe(0);
	expect(JSON.parse(read(settings)).providers.ai.preferences).toEqual({
		enableTools: false,
	});
});

test("preserves every existing file on rerun and fills gaps", () => {
	put(settings, "private");
	expect(run().code).toBe(0);
	expect(read(settings)).toBe("private");
	for (const name of [desktop, service, theme]) put(name, "mine");
	expect(run().code).toBe(0);
	expect([settings, desktop, service, theme].map(read)).toEqual([
		"private",
		"mine",
		"mine",
		"mine",
	]);
});

test.each(["iobox", "iosatellite", "axat-vps"])("rejects %s", (host) => {
	expect(run(host).output).toContain("Omarchy desktop");
	expect(fs.existsSync(file(".config"))).toBe(false);
});

test("rejects a stored worker role, missing Omarchy and non-executable launcher", () => {
	put(".haoshoku.json", JSON.stringify({ deviceType: "iosatellite" }));
	expect(run().output).toContain("Omarchy desktop");
	fs.unlinkSync(file(".haoshoku.json"));
	fs.unlinkSync(file(".local/bin/omarchy"));
	expect(run().output).toContain("Omarchy desktop");
	put(".local/bin/omarchy");
	fs.chmodSync(file(executable), 0o600);
	expect(run().output).toContain(".local/bin/vicinae");
	fs.unlinkSync(file(executable));
	expect(run().output).toContain(".local/bin/vicinae");
	expect(fs.existsSync(file(".config"))).toBe(false);
});

test.each([
	".haoshoku.json",
	".config",
	".local/share",
	settings,
	desktop,
])("refuses symlinks at %s before writing", (name) => {
	const outside = fs.mkdtempSync(path.join(homedir(), "outside"));
	fs.mkdirSync(path.dirname(file(name)), { recursive: true });
	fs.symlinkSync(outside, file(name));
	expect(run().output).toContain("symlink");
	expect(fs.readdirSync(outside)).toEqual([]);
	expect(fs.existsSync(file(service))).toBe(false);
});

test.each([
	"\n",
	"\\",
	"%",
	"%f",
	"=",
])("refuses %j in HOME before writing", (suffix) => {
	const old = home;
	home += `${suffix}user`;
	fs.renameSync(old, home);
	const before = fs.readdirSync(home, { recursive: true }).sort();
	const result = run();
	expect(result.output).toContain("Invalid home");
	expect(result.code).toBe(1);
	expect(fs.readdirSync(home, { recursive: true }).sort()).toEqual(before);
});

test("uses the stable launcher symlink without running or resolving it in Exec", () => {
	const target = file(".local/share/vicinae-app/AppRun");
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.renameSync(file(executable), target);
	fs.symlinkSync(target, file(executable));
	expect(run()).toMatchObject({ code: 0 });
	expect(read(desktop)).toContain(`Exec="${file(executable)}" toggle`);
	expect(fs.readlinkSync(file(executable))).toBe(target);
	expect(fs.existsSync(file("calls"))).toBe(false);
});

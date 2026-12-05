import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLI = path.resolve(import.meta.dir, "..", "haoshoku.js");
const PROJECT_ROOT = path.resolve(import.meta.dir, "..");

let tmpHome;
let tmpProjectRoot;

const hyprDir = () => path.join(tmpHome, ".config", "hypr");

beforeEach(() => {
	tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-workspaces-home-"));
	tmpProjectRoot = fs.mkdtempSync(
		path.join(os.tmpdir(), "haoshoku-workspaces-root-"),
	);
	fs.mkdirSync(hyprDir(), { recursive: true });
});

afterEach(() => {
	fs.rmSync(tmpHome, { recursive: true, force: true });
	fs.rmSync(tmpProjectRoot, { recursive: true, force: true });
});

describe("--workspaces CLI mode", () => {
	it("describes every side effect in CLI help", () => {
		const result = Bun.spawnSync([CLI, "--help"], { stdout: "pipe" });

		expect(result.exitCode).toBe(0);
		const help = result.stdout.toString().replace(/\s+/g, " ");
		expect(help).toContain(
			"--workspaces Deploy the Omarchy binding and workspace overlays plus the gaming helper, register the overlay requires in ~/.config/hypr/hyprland.lua, and back up then retire legacy workspace files once nothing uses them",
		);
		expect(help).not.toContain("monitors.conf");
		expect(help).not.toContain("hyprland.conf");
		expect(help).not.toContain("source =");
		expect(help).not.toContain("primary-app");
		expect(help).toContain(
			"--gaming-omakade-autostart <state> Set Omakade login autostart; it opens on gaming slot 4 (enabled or disabled)",
		);
		expect(help).not.toContain("on workspace 2");
	});

	it("deploys workspace configuration through the real CLI wiring", () => {
		fs.writeFileSync(
			path.join(hyprDir(), "hyprland.lua"),
			'dofile("/usr/share/omarchy/default/hypr/bootstrap.lua")\n',
		);
		const fakeBin = path.join(tmpHome, "bin");
		fs.mkdirSync(fakeBin, { recursive: true });
		const fakeOmarchy = path.join(fakeBin, "omarchy");
		fs.writeFileSync(fakeOmarchy, "#!/bin/sh\necho 'Omarchy 4.6.0-1'\n");
		fs.chmodSync(fakeOmarchy, 0o755);
		for (const name of [
			"omarchy-launch-files",
			"omarchy-launch-files-cwd",
			"folio",
		]) {
			fs.writeFileSync(path.join(fakeBin, name), "#!/bin/sh\n");
			fs.chmodSync(path.join(fakeBin, name), 0o755);
		}
		fs.cpSync(
			path.join(PROJECT_ROOT, "src"),
			path.join(tmpProjectRoot, "src"),
			{ recursive: true },
		);
		fs.cpSync(
			path.join(PROJECT_ROOT, "configs", "omarchy"),
			path.join(tmpProjectRoot, "configs", "omarchy"),
			{ recursive: true },
		);
		fs.copyFileSync(
			path.join(PROJECT_ROOT, "configs", "fleet.json"),
			path.join(tmpProjectRoot, "configs", "fleet.json"),
		);
		fs.mkdirSync(path.join(tmpProjectRoot, "configs", "scripts"), {
			recursive: true,
		});
		fs.copyFileSync(
			path.join(
				PROJECT_ROOT,
				"configs",
				"scripts",
				"haoshoku-gaming-workspace",
			),
			path.join(
				tmpProjectRoot,
				"configs",
				"scripts",
				"haoshoku-gaming-workspace",
			),
		);

		fs.copyFileSync(CLI, path.join(tmpProjectRoot, "haoshoku.js"));
		fs.symlinkSync(
			path.join(PROJECT_ROOT, "node_modules"),
			path.join(tmpProjectRoot, "node_modules"),
			"dir",
		);
		const { HYPRLAND_INSTANCE_SIGNATURE: _session, ...isolatedEnv } =
			process.env;

		const result = Bun.spawnSync(
			[path.join(tmpProjectRoot, "haoshoku.js"), "--workspaces"],
			{
				env: {
					...isolatedEnv,
					HOME: tmpHome,
					PATH: `${fakeBin}:${isolatedEnv.PATH}`,
					XDG_RUNTIME_DIR: path.join(tmpHome, "run"),
				},
				stderr: "pipe",
				stdout: "pipe",
			},
		);

		const destination = path.join(hyprDir(), "haoshoku", "workspaces.lua");
		expect(result.exitCode).toBe(0);
		expect(fs.readFileSync(destination, "utf8")).toBe(
			fs.readFileSync(
				path.join(
					PROJECT_ROOT,
					"configs",
					"omarchy",
					"haoshoku",
					"workspaces.lua",
				),
				"utf8",
			),
		);
		expect(
			fs.readFileSync(path.join(hyprDir(), "hyprland.lua"), "utf8"),
		).toContain('require("hypr.haoshoku.workspaces")');
	});

	it.each([
		["--workspaces", "4.5.2"],
		["--omarchy-bar", "3.8.5"],
	])("exits non-zero when %s refuses Omarchy %s", (flag, version) => {
		fs.writeFileSync(path.join(hyprDir(), "hyprland.lua"), "return {}\n");
		const fakeBin = path.join(tmpHome, "bin");
		fs.mkdirSync(fakeBin, { recursive: true });
		fs.writeFileSync(
			path.join(fakeBin, "omarchy"),
			`#!/bin/sh\necho 'Omarchy ${version}'\n`,
		);
		fs.chmodSync(path.join(fakeBin, "omarchy"), 0o755);
		const { HYPRLAND_INSTANCE_SIGNATURE: _session, ...isolatedEnv } =
			process.env;

		const result = Bun.spawnSync([CLI, flag], {
			env: {
				...isolatedEnv,
				HOME: tmpHome,
				PATH: `${fakeBin}:${isolatedEnv.PATH}`,
			},
			stderr: "pipe",
			stdout: "pipe",
		});

		expect(result.exitCode).toBe(1);
		expect(fs.existsSync(path.join(hyprDir(), "haoshoku"))).toBe(false);
		expect(fs.readFileSync(path.join(hyprDir(), "hyprland.lua"), "utf8")).toBe(
			"return {}\n",
		);
	});

	it.each([
		"pc",
		"laptop",
		"iobox",
	])("sets %s through the standalone CLI mode preserving other keys", (deviceType) => {
		fs.writeFileSync(
			path.join(tmpHome, ".haoshoku.json"),
			`${JSON.stringify({ deviceType: "pc", preserved: true })}\n`,
		);
		const result = Bun.spawnSync([CLI, "--device-type", deviceType], {
			env: { ...process.env, HOME: tmpHome },
			stderr: "pipe",
			stdout: "pipe",
		});

		expect(result.exitCode).toBe(0);
		expect(
			JSON.parse(fs.readFileSync(path.join(tmpHome, ".haoshoku.json"), "utf8")),
		).toEqual({ deviceType, preserved: true });
	});

	it("rejects an unroutable standalone deviceType", () => {
		const result = Bun.spawnSync([CLI, "--device-type", "tablet"], {
			env: { ...process.env, HOME: tmpHome },
			stderr: "pipe",
			stdout: "pipe",
		});

		expect(result.exitCode).toBe(2);
		expect(result.stderr.toString()).toContain(
			"Device type must be pc, laptop, iobox or iosatellite",
		);
		expect(fs.existsSync(path.join(tmpHome, ".haoshoku.json"))).toBe(false);
	});

	it("rejects an explicitly empty standalone deviceType instead of entering setup", () => {
		const result = Bun.spawnSync(
			[CLI, "--device-type", "", "--os", "unsupported"],
			{
				env: { ...process.env, HOME: tmpHome },
				stderr: "pipe",
				stdout: "pipe",
			},
		);

		expect(result.exitCode).toBe(2);
		expect(result.stderr.toString()).toContain(
			"Device type must be pc, laptop, iobox or iosatellite",
		);
		expect(fs.existsSync(path.join(tmpHome, ".haoshoku.json"))).toBe(false);
	});
});

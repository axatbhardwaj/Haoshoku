import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Command } from "commander";

const projectRoot = path.resolve(import.meta.dir, "..");
const cli = path.join(projectRoot, "haoshoku.js");
const pluginsHelper = path.join(
	projectRoot,
	"src/helpers/configure_omarchy_plugins.js",
);
const kdeConnectHelper = path.join(
	projectRoot,
	"src/helpers/configure_kde_connect.js",
);
const appearanceHelper = path.join(
	projectRoot,
	"src/helpers/configure_omarchy_appearance.js",
);
const discordHelper = path.join(
	projectRoot,
	"src/helpers/configure_discord_theme.js",
);
const migrationHelper = path.join(
	projectRoot,
	"src/helpers/migrate_omarchy_3_to_4.js",
);

function runCliMode({
	flag,
	helperPath,
	helperExport,
	marker,
	migrationStatus = "completed",
	migrationResult,
}) {
	const helperExports =
		helperPath === pluginsHelper
			? ["configureOmarchyPlugins"]
			: helperPath === kdeConnectHelper
				? ["configureKdeConnectCommands"]
				: helperPath === appearanceHelper
					? ["configureOmarchyAppearance", "configureGtkIconTheme"]
					: helperPath === discordHelper
						? ["configureDiscordTheme"]
						: ["migrateOmarchy3To4"];
	const childScript = `
		import { mock } from "bun:test";
		mock.module(${JSON.stringify(helperPath)}, () => ({
			${helperExports
				.map(
					(exportName) =>
						`${exportName}: async () => { ${exportName === helperExport ? `console.log(${JSON.stringify(marker)}); ${exportName === "migrateOmarchy3To4" ? `return ${JSON.stringify(migrationResult ?? { status: migrationStatus })};` : exportName === "configureOmarchyAppearance" || exportName === "configureDiscordTheme" ? 'return { status: "configured" };' : exportName === "configureKdeConnectCommands" ? "return { failed: [] };" : ""}` : ""} }`,
				)
				.join(",\n\t\t\t")}
		}));
		process.argv = [process.execPath, ${JSON.stringify(cli)}, ${JSON.stringify(flag)}];
		await import(${JSON.stringify(cli)} + "?cli-mode=" + ${JSON.stringify(flag)});
	`;
	const child = Bun.spawnSync([process.execPath, "--eval", childScript], {
		stderr: "pipe",
		stdout: "pipe",
	});
	return {
		exitCode: child.exitCode,
		output: `${new TextDecoder().decode(child.stdout)}\n${new TextDecoder().decode(child.stderr)}`,
	};
}

describe("Omarchy one-shot CLI modes", () => {
	it("maps --3-4-migrate to Commander's 34Migrate option key", () => {
		const command = new Command().option("--3-4-migrate");
		command.parse(["bun", "haoshoku", "--3-4-migrate"]);

		expect(command.opts()["34Migrate"]).toBe(true);
	});

	it("routes each mode through its isolated helper seam", () => {
		for (const mode of [
			{
				flag: "--omarchy-plugins",
				helperPath: pluginsHelper,
				helperExport: "configureOmarchyPlugins",
				marker: "OMARCHY_PLUGINS_CONFIGURED",
			},
			{
				flag: "--kde-connect-commands",
				helperPath: kdeConnectHelper,
				helperExport: "configureKdeConnectCommands",
				marker: "KDE_CONNECT_COMMANDS_CONFIGURED",
			},
			{
				flag: "--omarchy-appearance",
				helperPath: appearanceHelper,
				helperExport: "configureOmarchyAppearance",
				marker: "OMARCHY_APPEARANCE_CONFIGURED",
			},
			{
				flag: "--discord-theme",
				helperPath: discordHelper,
				helperExport: "configureDiscordTheme",
				marker: "DISCORD_THEME_CONFIGURED",
			},
			{
				flag: "--3-4-migrate",
				helperPath: migrationHelper,
				helperExport: "migrateOmarchy3To4",
				marker: "OMARCHY_3_TO_4_MIGRATED",
			},
		]) {
			const result = runCliMode(mode);
			expect(result.exitCode, result.output).toBe(0);
			expect(result.output).toContain(mode.marker);
		}
	});

	for (const status of [
		"completed",
		"refused",
		"failed",
		"deferred",
		"manual attention",
	]) {
		it(`reports migration CLI status and exits appropriately for ${status}`, () => {
			const result = runCliMode({
				flag: "--3-4-migrate",
				helperPath: migrationHelper,
				helperExport: "migrateOmarchy3To4",
				marker: `MIGRATION_RESULT_${status}`,
				migrationStatus: status,
			});

			expect(result.output).toContain(
				`Omarchy 3→4 migration status: ${status}`,
			);
			expect(result.exitCode).toBe(status === "completed" ? 0 : 1);
		});
	}

	it("prints migration steps, backup paths, and follow-up checklists", () => {
		const result = runCliMode({
			flag: "--3-4-migrate",
			helperPath: migrationHelper,
			helperExport: "migrateOmarchy3To4",
			marker: "MIGRATION_DETAILS",
			migrationResult: {
				status: "manual attention",
				steps: [
					{ name: "version gate", status: "clean" },
					{
						name: "orphan cleanup",
						status: "applied",
						files: [
							{
								path: "/tmp/monitors.conf",
								status: "applied",
								backup: "/tmp/monitors.conf.bak.42",
							},
						],
					},
					{
						name: "native monitors.lua",
						status: "manual attention",
						restoredFrom: "/tmp/monitors.lua.bak.42",
					},
				],
				manualAuthChecklist: [{ id: "weather", requirement: "sign in" }],
				recoveryInstruction: "restore monitors.lua from backup",
			},
		});

		expect(result.output).toContain("version gate: clean");
		expect(result.output).toContain("orphan cleanup: applied");
		expect(result.output).toContain("/tmp/monitors.conf.bak.42");
		expect(result.output).toContain("/tmp/monitors.lua.bak.42");
		expect(result.output).toContain("weather: sign in");
		expect(result.output).not.toContain("hyprmoncfg");
		expect(result.output).toContain("restore monitors.lua from backup");
	});

	it("describes the Omarchy 4 destinations without legacy v3 artifacts", () => {
		const result = Bun.spawnSync([cli, "--help"], { stdout: "pipe" });
		const help = result.stdout.toString().replace(/\s+/g, " ");

		expect(result.exitCode).toBe(0);
		expect(help).not.toContain("hyprmoncfg");
		expect(help).toContain(
			"--omarchy-plugins Configure the Omarchy plugins declared in common/omarchy-plugins.json",
		);
		expect(help).toContain(
			"--kde-connect-commands Add Haoshoku remote commands to every paired KDE Connect device",
		);
		expect(help).toContain(
			"--omarchy-appearance Apply the Omarchy theme, background, font, and optional GTK icon theme from configs/omarchy/appearance.json",
		);
		expect(help).toContain(
			"--discord-theme Deploy the Omarchy theme's Vencord CSS into Vesktop/Vencord from configs/discord/theme.json",
		);
		expect(help).toContain(
			"--3-4-migrate Migrate an Omarchy 3 configuration to Omarchy 4",
		);
		expect(help).not.toContain("monitors.conf");
		expect(help).not.toContain("hyprland.conf");
		expect(help).not.toContain("source =");
	});
});

/** Every file (and directory) under `root` with its size, mtime and bytes. */
function treeSnapshot(root) {
	const entries = new Map();
	const visit = (dir) => {
		for (const name of fs.readdirSync(dir)) {
			const file = path.join(dir, name);
			const stat = fs.lstatSync(file);
			entries.set(
				file,
				stat.isDirectory()
					? `dir ${stat.mtimeMs}`
					: `${stat.size} ${stat.mtimeMs} ${fs.readFileSync(file, "base64")}`,
			);
			if (stat.isDirectory()) visit(file);
		}
	};
	visit(root);
	return entries;
}

/** An isolated HOME/XDG tree and a PATH holding only fake Omarchy binaries. */
function doctorSandbox({ version = "4.6.0-1", deviceType } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-doctor-cli-"));
	const home = path.join(root, "home");
	const bin = path.join(root, "bin");
	for (const dir of [
		home,
		bin,
		...["config", "cache", "state", "data", "runtime"].map((d) =>
			path.join(root, d),
		),
	]) {
		fs.mkdirSync(dir, { recursive: true });
	}
	if (deviceType) {
		fs.writeFileSync(
			path.join(home, ".haoshoku.json"),
			JSON.stringify({ deviceType }),
		);
	}
	const env = {
		HOME: home,
		PATH: bin,
		XDG_CONFIG_HOME: path.join(root, "config"),
		XDG_CACHE_HOME: path.join(root, "cache"),
		XDG_STATE_HOME: path.join(root, "state"),
		XDG_DATA_HOME: path.join(root, "data"),
		XDG_RUNTIME_DIR: path.join(root, "runtime"),
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
		NO_COLOR: "1",
	};
	const fake = (name, body) => {
		const file = path.join(bin, name);
		fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
		fs.chmodSync(file, 0o755);
	};
	return {
		root,
		env,
		installOmarchy() {
			fake(
				"omarchy",
				[
					`case "$1 $2" in`,
					`  "version ") echo ${version} ;;`,
					`  "icons list") echo Papercraft ;;`,
					`  "icons current") echo Papercraft ;;`,
					`  *) exit 1 ;;`,
					"esac",
				].join("\n"),
			);
			for (const name of [
				"omarchy-bar",
				"omarchy-plugin-list",
				"omarchy-plugin-disable",
				"omarchy-icons-list",
				"omarchy-icons-current",
				"omarchy-icons-set",
				"omarchy-launch-files",
				"omarchy-launch-files-cwd",
				"folio",
				"omarchy-hyprland-monitor-scaling",
				"omarchy-hyprland-monitor-resolution",
				"omarchy-hyprland-monitor-rotate",
				"omarchy-hyprland-monitor-layout",
			])
				fake(name, "exit 0");
		},
		run(...flags) {
			const before = treeSnapshot(root);
			const child = Bun.spawnSync([process.execPath, cli, ...flags], {
				env,
				stdout: "pipe",
				stderr: "pipe",
			});
			const after = treeSnapshot(root);
			const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
				(file) => before.get(file) !== after.get(file),
			);
			return {
				exitCode: child.exitCode,
				output: `${child.stdout.toString()}\n${child.stderr.toString()}`,
				changed,
			};
		},
		cleanup() {
			fs.rmSync(root, { recursive: true, force: true });
		},
	};
}

// Each case spawns a full CLI; allow for a busy host.
const CLI_TIMEOUT = 60_000;

describe("--omarchy-doctor CLI", () => {
	it(
		"skips a non-Omarchy host with exit 0 and touches no file",
		() => {
			const sandbox = doctorSandbox();
			try {
				const result = sandbox.run("--omarchy-doctor");
				expect(result.exitCode, result.output).toBe(0);
				expect(result.changed).toEqual([]);
			} finally {
				sandbox.cleanup();
			}
		},
		CLI_TIMEOUT,
	);

	it(
		"exits 0 on a healthy engineering worker and touches no file",
		() => {
			const sandbox = doctorSandbox({ deviceType: "iobox" });
			sandbox.installOmarchy();
			try {
				const result = sandbox.run("--omarchy-doctor");
				expect(result.exitCode, result.output).toBe(0);
				expect(result.changed).toEqual([]);
			} finally {
				sandbox.cleanup();
			}
		},
		CLI_TIMEOUT,
	);

	it(
		"exits 1 only on a broken finding and still touches no file",
		() => {
			const sandbox = doctorSandbox({
				version: "4.5.0",
				deviceType: "iosatellite",
			});
			sandbox.installOmarchy();
			try {
				const result = sandbox.run("--omarchy-doctor");
				expect(result.exitCode, result.output).toBe(1);
				expect(result.output).toContain("broken");
				expect(result.changed).toEqual([]);
			} finally {
				sandbox.cleanup();
			}
		},
		CLI_TIMEOUT,
	);

	it(
		"keeps mode flags exclusive before any file is written",
		() => {
			const sandbox = doctorSandbox();
			try {
				const result = sandbox.run("--omarchy-doctor", "--omarchy-bar");
				expect(result.exitCode, result.output).toBe(2);
				expect(result.changed).toEqual([]);
			} finally {
				sandbox.cleanup();
			}
		},
		CLI_TIMEOUT,
	);

	for (const argv of [
		["--omarchy-doctor=1"],
		["--omarchy-doctor", "--bogus"],
		["--omarchy-doctor", "extra"],
	]) {
		it(
			`rejects ${argv.join(" ")} before running or logging anything`,
			() => {
				const sandbox = doctorSandbox();
				try {
					const result = sandbox.run(...argv);
					expect(result.exitCode, result.output).not.toBe(0);
					expect(result.output).not.toContain("Omarchy doctor:");
					expect(result.changed).toEqual([]);
				} finally {
					sandbox.cleanup();
				}
			},
			CLI_TIMEOUT,
		);
	}

	// Bun drops a `--` placed directly after the script path, so only a later
	// `--` reaches the CLI.
	it(
		"treats --omarchy-doctor after -- as an operand, not the doctor",
		() => {
			const sandbox = doctorSandbox();
			try {
				const result = sandbox.run("--os", "arch", "--", "--omarchy-doctor");
				expect(result.exitCode, result.output).not.toBe(0);
				expect(result.output).not.toContain("Omarchy doctor:");
			} finally {
				sandbox.cleanup();
			}
		},
		CLI_TIMEOUT,
	);

	it(
		"documents the read-only doctor in --help",
		() => {
			const help = Bun.spawnSync([cli, "--help"], { stdout: "pipe" })
				.stdout.toString()
				.replace(/\s+/g, " ");
			expect(help).toContain("--omarchy-doctor");
		},
		CLI_TIMEOUT,
	);
});

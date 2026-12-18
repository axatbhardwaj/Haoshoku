import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { log } from "../src/common/utils.js";
import * as mimeapps from "../src/helpers/configure_mimeapps.js";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CONFIGS_MIMEAPPS_DIR = path.join(PROJECT_ROOT, "configs", "mimeapps");

let tmpHome;
let tmpProjectRoot;

beforeEach(() => {
	tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-mimeapps-home-"));
	tmpProjectRoot = fs.mkdtempSync(
		path.join(os.tmpdir(), "haoshoku-mimeapps-root-"),
	);
	// Seed the repo directory skeleton
	fs.mkdirSync(path.join(tmpProjectRoot, "configs", "mimeapps"), {
		recursive: true,
	});
});

afterEach(() => {
	fs.rmSync(tmpHome, { recursive: true, force: true });
	fs.rmSync(tmpProjectRoot, { recursive: true, force: true });
});

const FIXTURE_CONTENT = "[Default Applications]\ntext/plain=zed.desktop\n";
const CLAUDE_HANDLER_DESKTOP = `[Desktop Entry]
Name=Claude Code URL Handler
Comment=Handle claude-cli:// deep links for Claude Code
Exec=claude --handle-uri %u
Type=Application
NoDisplay=true
MimeType=x-scheme-handler/claude-cli;
`;

/** Seed a mimeapps.list in the repo configs dir. */
function seedRepoMimeapps() {
	fs.writeFileSync(
		path.join(tmpProjectRoot, "configs", "mimeapps", "mimeapps.list"),
		FIXTURE_CONTENT,
	);
}

function seedRepoDesktopHandlers() {
	const applicationsDir = path.join(
		tmpProjectRoot,
		"configs",
		"mimeapps",
		"applications",
	);
	fs.mkdirSync(applicationsDir, { recursive: true });
	fs.writeFileSync(
		path.join(applicationsDir, "claude-code-url-handler.desktop"),
		CLAUDE_HANDLER_DESKTOP,
	);
}

/** Seed a mimeapps.list in the live ~/.config dir. */
function seedLiveMimeapps() {
	fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
	fs.writeFileSync(
		path.join(tmpHome, ".config", "mimeapps.list"),
		FIXTURE_CONTENT,
	);
}

// ---------------------------------------------------------------------------
// Module shape
// ---------------------------------------------------------------------------

describe("configure_mimeapps module shape", () => {
	it("exports syncMimeappsConfig, backupMimeappsConfig, configureMimeapps", () => {
		expect(typeof mimeapps.syncMimeappsConfig).toBe("function");
		expect(typeof mimeapps.backupMimeappsConfig).toBe("function");
		expect(typeof mimeapps.configureMimeapps).toBe("function");
	});
});

// ---------------------------------------------------------------------------
// syncMimeappsConfig — repo → live
// ---------------------------------------------------------------------------

describe("syncMimeappsConfig — deploys mimeapps.list to ~/.config/", () => {
	it("copies configs/mimeapps/mimeapps.list to ~/.config/mimeapps.list", async () => {
		seedRepoMimeapps();
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		const dest = path.join(tmpHome, ".config", "mimeapps.list");
		expect(fs.existsSync(dest)).toBe(true);
		expect(fs.readFileSync(dest, "utf8")).toBe(FIXTURE_CONTENT);
	});

	it("creates ~/.config/ if it does not exist", async () => {
		seedRepoMimeapps();
		expect(fs.existsSync(path.join(tmpHome, ".config"))).toBe(false);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		expect(fs.existsSync(path.join(tmpHome, ".config"))).toBe(true);
	});

	it("skips gracefully when repo source file is missing", async () => {
		// No seedRepoMimeapps — configs/mimeapps/ dir exists but file is absent
		await expect(
			mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
			}),
		).resolves.toBeUndefined();

		// Nothing deployed to live
		expect(fs.existsSync(path.join(tmpHome, ".config", "mimeapps.list"))).toBe(
			false,
		);
	});

	it("is idempotent (running twice yields the same file)", async () => {
		seedRepoMimeapps();
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		expect(
			fs.readFileSync(path.join(tmpHome, ".config", "mimeapps.list"), "utf8"),
		).toBe(FIXTURE_CONTENT);
	});

	it("deploys managed .desktop handlers to ~/.local/share/applications/", async () => {
		seedRepoMimeapps();
		seedRepoDesktopHandlers();
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		const handler = path.join(
			tmpHome,
			".local",
			"share",
			"applications",
			"claude-code-url-handler.desktop",
		);
		expect(fs.existsSync(handler)).toBe(true);
		expect(fs.readFileSync(handler, "utf8")).toContain(
			"MimeType=x-scheme-handler/claude-cli;",
		);
	});

	it("warns without failing when a bare desktop command is missing from ~/.local/bin", async () => {
		seedRepoMimeapps();
		const applicationsDir = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"applications",
		);
		fs.mkdirSync(applicationsDir, { recursive: true });
		fs.writeFileSync(
			path.join(applicationsDir, "chromium.desktop"),
			"[Desktop Entry]\nExec=haoshoku-chromium-flux %U\n",
		);
		const scriptsDir = path.join(tmpProjectRoot, "configs", "scripts");
		fs.mkdirSync(scriptsDir, { recursive: true });
		fs.writeFileSync(path.join(scriptsDir, "haoshoku-chromium-flux"), "");
		const warnings = [];
		const originalWarning = log.warning;
		log.warning = (message) => warnings.push(message);

		try {
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
			});
		} finally {
			log.warning = originalWarning;
		}

		expect(
			fs.existsSync(
				path.join(
					tmpHome,
					".local",
					"share",
					"applications",
					"chromium.desktop",
				),
			),
		).toBe(true);
		expect(
			fs.existsSync(
				path.join(tmpHome, ".local", "bin", "haoshoku-chromium-flux"),
			),
		).toBe(false);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("haoshoku-chromium-flux");
		expect(warnings[0]).toContain("haoshoku --scripts");
	});

	it("removes retired streaming desktop entries from ~/.local/share/applications/", async () => {
		seedRepoMimeapps();
		const liveApplicationsDir = path.join(
			tmpHome,
			".local",
			"share",
			"applications",
		);
		fs.mkdirSync(liveApplicationsDir, { recursive: true });
		for (const desktop of [
			"zee5-hd.desktop",
			"crunchyroll-hd.desktop",
			"jiohotstar-hd.desktop",
			"primevideo-hd.desktop",
		]) {
			fs.writeFileSync(
				path.join(liveApplicationsDir, desktop),
				"[Desktop Entry]\n",
			);
		}

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		for (const desktop of [
			"zee5-hd.desktop",
			"crunchyroll-hd.desktop",
			"jiohotstar-hd.desktop",
			"primevideo-hd.desktop",
		]) {
			expect(fs.existsSync(path.join(liveApplicationsDir, desktop))).toBe(
				false,
			);
		}
	});
});

// ---------------------------------------------------------------------------
// backupMimeappsConfig — live → repo
// ---------------------------------------------------------------------------

describe("backupMimeappsConfig — snapshots ~/.config/mimeapps.list into repo", () => {
	it("copies ~/.config/mimeapps.list to configs/mimeapps/mimeapps.list", async () => {
		seedLiveMimeapps();
		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		const dest = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		expect(fs.existsSync(dest)).toBe(true);
		expect(fs.readFileSync(dest, "utf8")).toBe(FIXTURE_CONTENT);
	});

	it("creates configs/mimeapps/ dir if it does not exist", async () => {
		seedLiveMimeapps();
		// Remove the pre-seeded dir
		fs.rmSync(path.join(tmpProjectRoot, "configs", "mimeapps"), {
			recursive: true,
			force: true,
		});
		expect(
			fs.existsSync(path.join(tmpProjectRoot, "configs", "mimeapps")),
		).toBe(false);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		expect(
			fs.existsSync(path.join(tmpProjectRoot, "configs", "mimeapps")),
		).toBe(true);
	});

	it("skips gracefully when live file is missing", async () => {
		// No seedLiveMimeapps — ~/.config/mimeapps.list absent
		await expect(
			mimeapps.backupMimeappsConfig({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
			}),
		).resolves.toBeUndefined();

		// Nothing written to repo
		expect(
			fs.existsSync(
				path.join(tmpProjectRoot, "configs", "mimeapps", "mimeapps.list"),
			),
		).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Round-trip
// ---------------------------------------------------------------------------

describe("sync / backup round-trip", () => {
	it("backup then sync restores identical content", async () => {
		const originalContent = "[Default Applications]\nvideo/mp4=vlc.desktop\n";

		// Seed live with original content
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			path.join(tmpHome, ".config", "mimeapps.list"),
			originalContent,
		);

		// Backup to repo
		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		// Overwrite live with something else
		fs.writeFileSync(
			path.join(tmpHome, ".config", "mimeapps.list"),
			"[Default Applications]\ntext/plain=other.desktop\n",
		);

		// Sync back from repo
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		expect(
			fs.readFileSync(path.join(tmpHome, ".config", "mimeapps.list"), "utf8"),
		).toBe(originalContent);
	});
});

// ---------------------------------------------------------------------------
// safeCopyFile integration — .bak preservation across runs
// ---------------------------------------------------------------------------

describe("syncMimeappsConfig — .bak backup behavior", () => {
	it("creates a .bak of the live file on first sync (file had different content)", async () => {
		// Seed a pre-existing live file with different content than repo
		const ORIGINAL_LIVE = "[Default Applications]\ntext/html=firefox.desktop\n";
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			path.join(tmpHome, ".config", "mimeapps.list"),
			ORIGINAL_LIVE,
		);
		seedRepoMimeapps();

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		const bakPath = path.join(tmpHome, ".config", "mimeapps.list.bak");
		expect(fs.existsSync(bakPath)).toBe(true);
		expect(fs.readFileSync(bakPath, "utf8")).toBe(ORIGINAL_LIVE);
		// live file is now the repo version
		expect(
			fs.readFileSync(path.join(tmpHome, ".config", "mimeapps.list"), "utf8"),
		).toBe(FIXTURE_CONTENT);
	});

	it("preserves original .bak across two syncs (second run is no-op when content unchanged)", async () => {
		const ORIGINAL_LIVE = "[Default Applications]\ntext/html=firefox.desktop\n";
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			path.join(tmpHome, ".config", "mimeapps.list"),
			ORIGINAL_LIVE,
		);
		seedRepoMimeapps();

		// First sync: writes FIXTURE_CONTENT, backs up ORIGINAL_LIVE → .bak
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		// Second sync: live already matches repo → no-op; .bak still holds the original
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		const bakPath = path.join(tmpHome, ".config", "mimeapps.list.bak");
		expect(fs.existsSync(bakPath)).toBe(true);
		// .bak must still be the ORIGINAL — not overwritten with FIXTURE_CONTENT
		expect(fs.readFileSync(bakPath, "utf8")).toBe(ORIGINAL_LIVE);
	});
});

// ---------------------------------------------------------------------------
// configureMimeapps — alias for syncMimeappsConfig
// ---------------------------------------------------------------------------

describe("configureMimeapps — alias for syncMimeappsConfig", () => {
	it("deploys mimeapps.list (same as syncMimeappsConfig)", async () => {
		seedRepoMimeapps();
		await mimeapps.configureMimeapps({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
		});

		expect(fs.existsSync(path.join(tmpHome, ".config", "mimeapps.list"))).toBe(
			true,
		);
		expect(
			fs.readFileSync(path.join(tmpHome, ".config", "mimeapps.list"), "utf8"),
		).toBe(FIXTURE_CONTENT);
	});
});

// ---------------------------------------------------------------------------
// Seeded configs/mimeapps/ (in-tree static file — real path, no injection)
// ---------------------------------------------------------------------------

describe("seeded configs/mimeapps/ (in-tree static config)", () => {
	it("ships mimeapps.list under configs/mimeapps/", () => {
		expect(
			fs.existsSync(path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list")),
		).toBe(true);
	});

	it("seeded mimeapps.list is non-empty", () => {
		const content = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		expect(content.length).toBeGreaterThan(0);
	});

	it("ships the Claude URL handler referenced by mimeapps.list", () => {
		const content = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		expect(content).toContain(
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
		);
		expect(
			fs.existsSync(
				path.join(
					CONFIGS_MIMEAPPS_DIR,
					"applications",
					"claude-code-url-handler.desktop",
				),
			),
		).toBe(true);
	});

	it("does not ship deprecated streaming desktop entries", () => {
		for (const desktop of [
			"zee5-hd.desktop",
			"crunchyroll-hd.desktop",
			"jiohotstar-hd.desktop",
			"primevideo-hd.desktop",
		]) {
			expect(
				fs.existsSync(path.join(CONFIGS_MIMEAPPS_DIR, "applications", desktop)),
			).toBe(false);
		}
	});

	it("ships a WhatsApp desktop entry in the shared Flux profile", () => {
		const desktop = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "applications", "whatsapp-web.desktop"),
			"utf8",
		);

		expect(desktop).toContain("Name=WhatsApp Web");
		expect(desktop).toContain(
			`Exec=haoshoku-chromium-flux --app=https://web.whatsapp.com/`,
		);
		expect(desktop).toContain("Type=Application");
		expect(desktop).toContain(
			"StartupWMClass=brave-web.whatsapp.com__-Default",
		);
	});

	it.each([
		["whatsapp-web.desktop", "https://web.whatsapp.com/"],
	])("launches deployed %s through Flux without global GPU flags", async (desktop, url) => {
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});
		const bin = path.join(tmpHome, ".local", "bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.copyFileSync(
			path.join(PROJECT_ROOT, "configs/scripts/haoshoku-chromium-flux"),
			path.join(bin, "haoshoku-chromium-flux"),
		);
		const capture = path.join(tmpHome, "browser-argv");
		fs.writeFileSync(
			path.join(bin, "brave-origin"),
			'#!/bin/bash\nprintf "%s\\0" "$@" > "$CAPTURE"\n',
			{ mode: 0o755 },
		);
		const content = fs.readFileSync(
			path.join(tmpHome, ".local/share/applications", desktop),
			"utf8",
		);
		const exec = content.split("\n").find((line) => line.startsWith("Exec="));
		expect(exec).toBe(`Exec=${bin}/haoshoku-chromium-flux --app=${url}`);
		const process = Bun.spawn(exec.slice(5).split(" "), {
			env: {
				...globalThis.process.env,
				HOME: tmpHome,
				PATH: `${bin}:${globalThis.process.env.PATH}`,
				CAPTURE: capture,
			},
		});
		expect(await process.exited).toBe(0);
		expect(
			fs.readFileSync(capture, "utf8").split("\0").filter(Boolean),
		).toEqual([
			`--user-data-dir=${tmpHome}/.config/brave-haoshoku/flux`,
			"--class=chromium-flux",
			`--app=${url}`,
		]);
	});

	it("retires the Twitch launcher that called the special-workspace helper", async () => {
		const applications = path.join(tmpHome, ".local", "share", "applications");
		fs.mkdirSync(applications, { recursive: true });
		fs.writeFileSync(
			path.join(applications, "twitch.desktop"),
			"[Desktop Entry]\nExec=haoshoku-special-workspace twitch\n",
		);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});

		expect(fs.existsSync(path.join(applications, "twitch.desktop"))).toBe(
			false,
		);
		const execLines = fs.readdirSync(applications).flatMap((file) =>
			fs
				.readFileSync(path.join(applications, file), "utf8")
				.split("\n")
				.filter((line) => line.startsWith("Exec=")),
		);
		expect(
			execLines.filter((line) => line.includes("special-workspace")),
		).toEqual([]);
	});

	it("restores the working WhatsApp Exec on every later mimeapps sync", async () => {
		const liveApplications = path.join(
			tmpHome,
			".local",
			"share",
			"applications",
		);
		fs.mkdirSync(liveApplications, { recursive: true });
		fs.writeFileSync(
			path.join(liveApplications, "whatsapp-web.desktop"),
			"[Desktop Entry]\nExec=caelestia toggle communication\n",
		);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});

		const deployed = fs.readFileSync(
			path.join(liveApplications, "whatsapp-web.desktop"),
			"utf8",
		);
		expect(deployed).toContain(
			`Exec=${tmpHome}/.local/bin/haoshoku-chromium-flux --app=https://web.whatsapp.com/`,
		);
		expect(deployed).not.toContain("Exec=caelestia toggle communication");
	});

	// Mutation caught: copying only mimeapps.list or retaining Chromium's desktop
	// ID bypasses the focused-profile router for ordinary browser URLs.
	it("deploys the Haoshoku Browser handler as every web default on repeat sync", async () => {
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});

		const handler = fs.readFileSync(
			path.join(
				tmpHome,
				".local",
				"share",
				"applications",
				"haoshoku-browser.desktop",
			),
			"utf8",
		);
		const deployedMimeapps = fs.readFileSync(
			path.join(tmpHome, ".config", "mimeapps.list"),
			"utf8",
		);

		expect(handler).toContain(
			"Comment=Open links in Ardia (with Brave Origin Flux fallback)",
		);
		expect(handler).toContain("Icon=ardia");
		// A StartupWMClass lets omarchy-launch-browser race the router's
		// focused-monitor overlay reveal with omarchy-hyprland-focus-app.
		expect(handler).not.toContain("StartupWMClass");
		expect(handler).not.toContain("Chromium");
		expect(handler).toContain(`Exec=${tmpHome}/.local/bin/haoshoku-browser %U`);
		expect(handler).toContain(
			"MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/about;x-scheme-handler/unknown;",
		);
		for (const association of [
			"text/html=haoshoku-browser.desktop",
			"x-scheme-handler/http=haoshoku-browser.desktop",
			"x-scheme-handler/https=haoshoku-browser.desktop",
			"x-scheme-handler/about=haoshoku-browser.desktop",
			"x-scheme-handler/unknown=haoshoku-browser.desktop",
		]) {
			expect(deployedMimeapps).toContain(association);
		}
	});

	// Mutation caught: omarchy-launch-webapp falls back to google-chrome.desktop
	// before chromium.desktop for haoshoku-browser, so without a user-level
	// shadow /usr/share/applications/google-chrome.desktop opens real Chrome.
	it("shadows google-chrome.desktop so Omarchy web apps open Brave Origin", async () => {
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});

		const shadow = fs
			.readFileSync(
				path.join(
					tmpHome,
					".local",
					"share",
					"applications",
					"google-chrome.desktop",
				),
				"utf8",
			)
			.split("\n");

		const fluxExec = `Exec=${tmpHome}/.local/bin/haoshoku-chromium-flux %U`;
		expect(shadow).toContain(fluxExec);
		expect(shadow).toContain("NoDisplay=true");
		expect(shadow).toContain("Name=Brave Origin");
		expect(shadow).toContain("Icon=brave-origin");
		expect(shadow.filter((line) => line.startsWith("Exec="))).toEqual([
			fluxExec,
		]);
	});

	const omarchyLaunchWebapp = "/usr/share/omarchy/bin/omarchy-launch-webapp";
	it.skipIf(!fs.existsSync(omarchyLaunchWebapp))(
		"makes omarchy-launch-webapp pick Brave Origin over system Chrome",
		async () => {
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: PROJECT_ROOT,
			});
			const systemData = path.join(tmpHome, "system-share");
			fs.mkdirSync(path.join(systemData, "applications"), {
				recursive: true,
			});
			fs.writeFileSync(
				path.join(systemData, "applications", "google-chrome.desktop"),
				"[Desktop Entry]\nExec=/usr/bin/google-chrome-stable %U\n",
			);
			const bin = path.join(tmpHome, "bin");
			const handoff = path.join(tmpHome, "handoff.log");
			fs.mkdirSync(bin);
			fs.symlinkSync(Bun.which("bash"), path.join(bin, "bash"));
			fs.writeFileSync(
				path.join(bin, "omarchy-cmd-default-browser"),
				"#!/usr/bin/env bash\necho haoshoku-browser.desktop\n",
				{ mode: 0o755 },
			);
			fs.writeFileSync(
				path.join(bin, "omarchy-cmd-browser-handoff"),
				`#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(handoff)}\n`,
				{ mode: 0o755 },
			);

			const proc = Bun.spawnSync(
				["bash", omarchyLaunchWebapp, "https://app.example.test/"],
				{
					env: {
						HOME: tmpHome,
						PATH: bin,
						XDG_DATA_HOME: path.join(tmpHome, ".local", "share"),
						XDG_DATA_DIRS: systemData,
					},
				},
			);

			expect(proc.exitCode).toBe(0);
			expect(fs.readFileSync(handoff, "utf8").trim().split("\n")).toEqual([
				`${tmpHome}/.local/bin/haoshoku-chromium-flux`,
				"--app=https://app.example.test/",
			]);
		},
	);

	it("sets Omarchy's Files app as the XDG default for directories", () => {
		const content = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);

		expect(content).toContain("inode/directory=folio.desktop");
		expect(content).not.toContain("Nautilus");
	});

	it("routes notion:// links to Notion Desktop and retires the Flux web-app launcher", async () => {
		const content = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		const applications = path.join(tmpHome, ".local", "share", "applications");
		fs.mkdirSync(applications, { recursive: true });
		fs.writeFileSync(
			path.join(applications, "notion-chromium.desktop"),
			"[Desktop Entry]\nExec=haoshoku-chromium-flux --app=https://www.notion.so/\n",
		);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
		});

		expect(content).toContain(
			"x-scheme-handler/notion=com.notion.app.desktop.notion.desktop",
		);
		expect(content).not.toContain("x-scheme-handler/notion=cohesion.desktop");
		expect(content).not.toContain(
			"x-scheme-handler/notion=notion-chromium.desktop",
		);
		expect(
			fs.existsSync(
				path.join(
					CONFIGS_MIMEAPPS_DIR,
					"applications",
					"notion-chromium.desktop",
				),
			),
		).toBe(false);
		expect(
			fs.existsSync(path.join(applications, "notion-chromium.desktop")),
		).toBe(false);
	});

	it("covers every managed desktop entry with either a deployed handler or installed package", () => {
		const mimeapps = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		const packageLists = [
			fs.readFileSync(
				path.join(PROJECT_ROOT, "common", "paru_applist.txt"),
				"utf8",
			),
			fs.readFileSync(
				path.join(PROJECT_ROOT, "common", "flatpacks_arch.txt"),
				"utf8",
			),
		].join("\n");
		const deployedHandlersDir = path.join(CONFIGS_MIMEAPPS_DIR, "applications");
		const deployedHandlers = fs.existsSync(deployedHandlersDir)
			? new Set(fs.readdirSync(deployedHandlersDir))
			: new Set();
		const referenced = [
			...new Set(
				[...mimeapps.matchAll(/=([^\n;]+\.desktop)/g)].map((match) => match[1]),
			),
		];

		const providerAliases = {
			"chatgpt.desktop": "openai-codex-desktop",
			"chromium.desktop": "chromium",
			"com.anthropic.Claude.desktop": "claude-desktop",
			"com.notion.app.desktop.notion.desktop": "notion-desktop",
			"com.t3tools.T3Code.desktop": "t3code-bin",
			"dev.zed.Zed.desktop": "zed",
		};
		// Shipped by Omarchy itself; deployed only on Omarchy hosts.
		const omarchyProvided = new Set(["folio.desktop"]);
		const installed = new Set(
			packageLists.split("\n").map((line) => line.trim()),
		);
		const uncovered = referenced.filter((desktopFile) => {
			if (deployedHandlers.has(desktopFile)) return false;
			if (omarchyProvided.has(desktopFile)) return false;
			const packageName = desktopFile.replace(/\.desktop$/, "");
			if (installed.has(packageName)) return false;
			const alias = providerAliases[desktopFile];
			return !(alias && installed.has(alias));
		});

		expect(uncovered).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// Omarchy-scoped inode/directory handler
// ---------------------------------------------------------------------------

describe("Omarchy-scoped directory handler", () => {
	const REPO =
		"[Default Applications]\ninode/directory=folio.desktop\ntext/plain=zed.desktop\n\n[Added Associations]\ninode/directory=folio.desktop;\n";
	const liveFile = () => path.join(tmpHome, ".config", "mimeapps.list");
	const repoFile = () =>
		path.join(tmpProjectRoot, "configs", "mimeapps", "mimeapps.list");
	const seed = (repo, live) => {
		fs.writeFileSync(repoFile(), repo);
		if (live !== undefined) {
			fs.mkdirSync(path.dirname(liveFile()), { recursive: true });
			fs.writeFileSync(liveFile(), live);
		}
	};
	const opts = (isOmarchy) => ({
		home: tmpHome,
		projectRoot: tmpProjectRoot,
		isOmarchy,
	});

	it("deploys folio.desktop for directories on Omarchy", async () => {
		seed(
			REPO,
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		await mimeapps.syncMimeappsConfig(opts(true));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(REPO);
	});

	it("preserves the existing directory handler on non-Omarchy desktops", async () => {
		seed(
			REPO,
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		await mimeapps.syncMimeappsConfig(opts(false));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(
			REPO.replace(
				"Applications]\ninode/directory=folio.desktop",
				"Applications]\ninode/directory=org.kde.dolphin.desktop",
			),
		);
	});

	it("leaves directories unassigned on a fresh non-Omarchy desktop", async () => {
		seed(REPO);
		await mimeapps.syncMimeappsConfig(opts(false));
		const deployed = fs.readFileSync(liveFile(), "utf8");
		expect(deployed).toBe(
			REPO.replace(
				"Applications]\ninode/directory=folio.desktop\n",
				"Applications]\n",
			),
		);
	});

	it("detects Omarchy through the injected detector when isOmarchy is omitted", async () => {
		const live =
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n";
		for (const omarchy of [true, false]) {
			seed(REPO, live);
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
				detectOmarchyImpl: async () => omarchy,
			});
			expect(fs.readFileSync(liveFile(), "utf8")).toContain(
				omarchy
					? "inode/directory=folio.desktop"
					: "inode/directory=org.kde.dolphin.desktop",
			);
		}
	});

	it("round-trips backup and deploy on non-Omarchy without leaking the local handler", async () => {
		seed(
			REPO,
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		await mimeapps.syncMimeappsConfig(opts(false));
		const deployed = fs.readFileSync(liveFile(), "utf8");
		await mimeapps.backupMimeappsConfig(opts(false));
		expect(fs.readFileSync(repoFile(), "utf8")).toBe(REPO);
		await mimeapps.syncMimeappsConfig(opts(false));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(deployed);
	});

	it("round-trips backup and deploy on Omarchy", async () => {
		seed(REPO, "[Default Applications]\ntext/plain=old.desktop\n");
		await mimeapps.syncMimeappsConfig(opts(true));
		await mimeapps.backupMimeappsConfig(opts(true));
		expect(fs.readFileSync(repoFile(), "utf8")).toBe(REPO);
		await mimeapps.syncMimeappsConfig(opts(true));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(REPO);
	});

	it("keeps the shared folio default through fresh non-Omarchy deploy, backup and Omarchy deploy", async () => {
		seed(REPO);
		await mimeapps.syncMimeappsConfig(opts(false));
		await mimeapps.backupMimeappsConfig(opts(false));
		expect(fs.readFileSync(repoFile(), "utf8")).toBe(REPO);
		await mimeapps.syncMimeappsConfig(opts(true));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(REPO);
	});

	it("keeps the live directory handler when the shared file has no directory line", async () => {
		seed(
			"[Default Applications]\ntext/plain=zed.desktop\n",
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		await mimeapps.syncMimeappsConfig(opts(false));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\ntext/plain=zed.desktop\n",
		);
	});

	it("adds a [Default Applications] section to keep the live handler when the shared file has none", async () => {
		seed(
			"[Added Associations]\ntext/markdown=zed.desktop;\n",
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		await mimeapps.syncMimeappsConfig(opts(false));
		expect(fs.readFileSync(liveFile(), "utf8")).toBe(
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n\n[Added Associations]\ntext/markdown=zed.desktop;\n",
		);
	});

	it.each([
		[
			"CRLF",
			"[Default Applications]\r\ninode/directory=org.kde.dolphin.desktop\r\n",
		],
		[
			"padded",
			"[Default Applications]  \n  inode/directory = org.kde.dolphin.desktop  \n",
		],
	])("keeps a %s live directory handler on non-Omarchy deploy", async (_label, live) => {
		seed(REPO, live);
		await mimeapps.syncMimeappsConfig(opts(false));
		const deployed = fs.readFileSync(liveFile(), "utf8");
		expect(deployed).toContain("inode/directory=org.kde.dolphin.desktop");
		expect(deployed).not.toContain("inode/directory=folio.desktop\n");
		expect(deployed).toContain(
			"[Added Associations]\ninode/directory=folio.desktop;",
		);
	});

	it("keeps the shared folio line when backing up a CRLF non-Omarchy file", async () => {
		seed(
			REPO,
			"[Default Applications]\r\ninode/directory = org.kde.dolphin.desktop\r\ntext/plain=zed.desktop\r\n",
		);
		await mimeapps.backupMimeappsConfig(opts(false));
		const backedUp = fs.readFileSync(repoFile(), "utf8");
		expect(backedUp).toContain("inode/directory=folio.desktop");
		expect(backedUp).not.toContain("dolphin");
		expect(backedUp).toContain("text/plain=zed.desktop");
	});

	it.each([
		true,
		false,
	])("standalone --mimeapps scopes folio.desktop to Omarchy (omarchy=%p)", (omarchy) => {
		const bin = path.join(tmpHome, "bin");
		fs.mkdirSync(bin, { recursive: true });
		if (omarchy)
			fs.writeFileSync(path.join(bin, "omarchy"), "#!/bin/sh\nexit 0\n", {
				mode: 0o755,
			});
		fs.mkdirSync(path.dirname(liveFile()), { recursive: true });
		fs.writeFileSync(
			liveFile(),
			"[Default Applications]\ninode/directory=org.kde.dolphin.desktop\n",
		);
		const result = Bun.spawnSync(
			[process.execPath, "haoshoku.js", "--mimeapps"],
			{
				cwd: PROJECT_ROOT,
				env: {
					...process.env,
					HOME: tmpHome,
					PATH: bin,
					XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
				},
			},
		);
		expect(result.exitCode).toBe(0);
		const deployed = fs.readFileSync(liveFile(), "utf8");
		expect(deployed).toContain(
			omarchy
				? "inode/directory=folio.desktop"
				: "inode/directory=org.kde.dolphin.desktop",
		);
		expect(deployed).not.toContain("Nautilus");
		const ardia = JSON.parse(
			fs.readFileSync(
				path.join(tmpHome, ".config", "ardia", "config.json"),
				"utf8",
			),
		);
		expect(ardia).toEqual({ settings: { openLinksInLittleArdia: false } });
	}, 30_000);
});

describe("hyprland-mimeapps.list browser overrides", () => {
	const hyprlandFile = () =>
		path.join(tmpHome, ".config", "hyprland-mimeapps.list");
	const seedHyprland = (content) => {
		fs.mkdirSync(path.dirname(hyprlandFile()), { recursive: true });
		fs.writeFileSync(hyprlandFile(), content);
	};
	const sync = () =>
		mimeapps.syncMimeappsConfig({ home: tmpHome, projectRoot: PROJECT_ROOT });
	const STALE = [
		"# Kept comment",
		"[Default Applications]",
		"text/html=old-browser.desktop",
		"x-scheme-handler/http=brave-origin.desktop;chromium.desktop",
		"x-scheme-handler/https=chromium.desktop\r",
		"x-scheme-handler/about=old-browser.desktop",
		"x-scheme-handler/unknown=old-browser.desktop",
		"x-scheme-handler/mailto=thunderbird.desktop",
		"image/png=imv.desktop",
		"",
		"[Added Associations]",
		"text/html=old-browser.desktop;",
		"",
	].join("\n");

	// Mutation caught: Hyprland's xdg-mime reads this list before mimeapps.list,
	// so a stale browser here silently bypasses haoshoku-browser.desktop.
	it("routes stale browser defaults and keeps every other line", async () => {
		seedHyprland(STALE);
		await sync();
		expect(fs.readFileSync(hyprlandFile(), "utf8")).toBe(
			STALE.replace(
				"text/html=old-browser.desktop\n",
				"text/html=haoshoku-browser.desktop\n",
			)
				.replace(
					"http=brave-origin.desktop;chromium.desktop",
					"http=haoshoku-browser.desktop",
				)
				.replace("https=chromium.desktop\r", "https=haoshoku-browser.desktop\r")
				.replace("about=old-browser.desktop", "about=haoshoku-browser.desktop")
				.replace(
					"unknown=old-browser.desktop",
					"unknown=haoshoku-browser.desktop",
				),
		);
		expect(fs.existsSync(`${hyprlandFile()}.haoshoku-first-capture`)).toBe(
			true,
		);
	});

	it("leaves Omarchy's router and haoshoku-browser untouched", async () => {
		const routed =
			"[Default Applications]\nx-scheme-handler/http=omarchy-browser.desktop\nx-scheme-handler/https=omarchy-browser.desktop\ntext/html=haoshoku-browser.desktop\n";
		seedHyprland(routed);
		const before = fs.statSync(hyprlandFile()).mtimeMs;
		await sync();
		expect(fs.readFileSync(hyprlandFile(), "utf8")).toBe(routed);
		expect(fs.statSync(hyprlandFile()).mtimeMs).toBe(before);
		expect(fs.readdirSync(path.dirname(hyprlandFile()))).not.toContain(
			"hyprland-mimeapps.list.bak",
		);
	});

	it("does not create hyprland-mimeapps.list", async () => {
		await sync();
		expect(fs.existsSync(hyprlandFile())).toBe(false);
	});

	it("replaces a symlinked list instead of writing through it", async () => {
		const target = path.join(tmpHome, "shared-mimeapps.list");
		fs.writeFileSync(target, STALE);
		fs.mkdirSync(path.dirname(hyprlandFile()), { recursive: true });
		fs.symlinkSync(target, hyprlandFile());
		await sync();
		expect(fs.readFileSync(target, "utf8")).toBe(STALE);
		expect(fs.lstatSync(hyprlandFile()).isFile()).toBe(true);
		expect(fs.readFileSync(hyprlandFile(), "utf8")).toContain(
			"text/html=haoshoku-browser.desktop",
		);
	});

	const xdgMime = Bun.which("xdg-mime");
	// Real xdg-mime proves the reconciled list wins under Hyprland.
	it.skipIf(!xdgMime)(
		"makes Hyprland's xdg-mime pick haoshoku-browser",
		async () => {
			const bin = path.join(tmpHome, "bin");
			const empty = path.join(tmpHome, "empty");
			const applications = path.join(
				tmpHome,
				".local",
				"share",
				"applications",
			);
			fs.mkdirSync(bin, { recursive: true });
			fs.mkdirSync(empty, { recursive: true });
			fs.mkdirSync(applications, { recursive: true });
			const localBin = path.join(tmpHome, ".local", "bin");
			fs.mkdirSync(localBin, { recursive: true });
			fs.writeFileSync(path.join(bin, "old-browser"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			fs.writeFileSync(path.join(localBin, "haoshoku-browser"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			fs.writeFileSync(
				path.join(applications, "old-browser.desktop"),
				"[Desktop Entry]\nType=Application\nName=Old\nExec=old-browser %U\n",
			);
			const query = () =>
				Bun.spawnSync([xdgMime, "query", "default", "x-scheme-handler/https"], {
					env: {
						HOME: tmpHome,
						PATH: `${bin}:/usr/bin:/bin`,
						XDG_CURRENT_DESKTOP: "Hyprland",
						XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
						XDG_CONFIG_DIRS: empty,
						XDG_DATA_HOME: path.join(tmpHome, ".local", "share"),
						XDG_DATA_DIRS: empty,
					},
				})
					.stdout.toString()
					.trim();
			seedHyprland(
				STALE.replace("https=chromium.desktop\r", "https=old-browser.desktop"),
			);
			expect(query()).toBe("old-browser.desktop");
			await sync();
			expect(query()).toBe("haoshoku-browser.desktop");
		},
	);
});

describe("deployed desktop Exec under a minimal PATH", () => {
	const MINIMAL_PATH = "/usr/local/bin:/usr/bin:/bin";
	const applications = (home = tmpHome) =>
		path.join(home, ".local", "share", "applications");
	const minimalEnv = () => {
		const empty = path.join(tmpHome, "empty");
		fs.mkdirSync(empty, { recursive: true });
		return {
			HOME: tmpHome,
			PATH: MINIMAL_PATH,
			XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
			XDG_CONFIG_DIRS: empty,
			XDG_DATA_HOME: path.join(tmpHome, ".local", "share"),
			XDG_DATA_DIRS: empty,
		};
	};
	const seedFakeRepo = (desktops) => {
		const repoApplications = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"applications",
		);
		const scripts = path.join(tmpProjectRoot, "configs", "scripts");
		fs.mkdirSync(repoApplications, { recursive: true });
		fs.mkdirSync(scripts, { recursive: true });
		fs.writeFileSync(path.join(scripts, "haoshoku-browser"), "");
		for (const [name, content] of Object.entries(desktops))
			fs.writeFileSync(path.join(repoApplications, name), content);
		seedRepoMimeapps();
	};
	const syncCapturingWarnings = async (opts) => {
		const warnings = [];
		const originalWarning = log.warning;
		log.warning = (message) => warnings.push(message);
		try {
			await mimeapps.syncMimeappsConfig(opts);
		} finally {
			log.warning = originalWarning;
		}
		return warnings;
	};

	const xdgMime = "/usr/bin/xdg-mime";
	const omarchyDefault = "/usr/share/omarchy/bin/omarchy-cmd-default-browser";
	// Mutation caught: a bare Exec=haoshoku-browser makes both resolvers treat
	// the handler as uninstalled once ~/.local/bin is off PATH.
	it.skipIf(!fs.existsSync(xdgMime))(
		"keeps haoshoku-browser.desktop the default without ~/.local/bin on PATH",
		async () => {
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: PROJECT_ROOT,
			});
			const localBin = path.join(tmpHome, ".local", "bin");
			fs.mkdirSync(localBin, { recursive: true });
			fs.writeFileSync(path.join(localBin, "haoshoku-browser"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			const run = (argv) =>
				Bun.spawnSync(argv, { env: minimalEnv() }).stdout.toString().trim();
			const resolvers = [
				[xdgMime, "query", "default", "x-scheme-handler/https"],
			];
			if (fs.existsSync(omarchyDefault))
				resolvers.push(["bash", omarchyDefault]);

			for (const argv of resolvers)
				expect(run(argv)).toBe("haoshoku-browser.desktop");

			// Control: the old bare Exec= loses under the same environment.
			const handler = path.join(applications(), "haoshoku-browser.desktop");
			fs.writeFileSync(
				handler,
				fs
					.readFileSync(handler, "utf8")
					.replace(
						`Exec=${localBin}/haoshoku-browser`,
						"Exec=haoshoku-browser",
					),
			);
			for (const argv of resolvers)
				expect(run(argv)).not.toBe("haoshoku-browser.desktop");
		},
	);

	it("warns only for commands missing from ~/.local/bin and PATH", async () => {
		seedFakeRepo({
			"claude-code-url-handler.desktop": CLAUDE_HANDLER_DESKTOP,
			"haoshoku-browser.desktop":
				"[Desktop Entry]\r\nExec=haoshoku-browser %U\r\nName=Browser\r\n",
		});
		const agentBin = path.join(tmpHome, "agent-accounts", "bin");
		fs.mkdirSync(agentBin, { recursive: true });
		fs.writeFileSync(path.join(agentBin, "claude"), "#!/bin/sh\n", {
			mode: 0o755,
		});
		const originalPath = process.env.PATH;
		const opts = { home: tmpHome, projectRoot: tmpProjectRoot };
		let warnings;
		let missingClaude;
		try {
			process.env.PATH = `${agentBin}:${MINIMAL_PATH}`;
			warnings = await syncCapturingWarnings(opts);
			// Hosts may ship /usr/bin/claude, so use an empty PATH directory.
			process.env.PATH = path.join(tmpHome, "empty-path");
			missingClaude = await syncCapturingWarnings(opts);
		} finally {
			process.env.PATH = originalPath;
		}

		expect(warnings).toEqual([
			"applications/haoshoku-browser.desktop requires haoshoku-browser in ~/.local/bin; also run haoshoku --scripts",
		]);
		expect(missingClaude.filter((line) => line.includes("claude"))).toEqual([
			"applications/claude-code-url-handler.desktop requires claude in ~/.local/bin or on PATH",
		]);
		// CRLF and the rest of the line stay byte-identical.
		expect(
			fs.readFileSync(
				path.join(applications(), "haoshoku-browser.desktop"),
				"utf8",
			),
		).toBe(
			`[Desktop Entry]\r\nExec=${tmpHome}/.local/bin/haoshoku-browser %U\r\nName=Browser\r\n`,
		);
		expect(
			fs.readFileSync(
				path.join(applications(), "claude-code-url-handler.desktop"),
				"utf8",
			),
		).toBe(CLAUDE_HANDLER_DESKTOP);
	});

	// Unquoted Exec= tokens are parsed differently by desktop-file-validate, gio,
	// xdg-mime and Omarchy launchers, so only conservative ASCII paths expand.
	it("keeps a bare Exec command when the home path has unsafe Exec characters", async () => {
		const desktopSource =
			"[Desktop Entry]\r\nType=Application\r\nName=Browser\r\nExec=haoshoku-browser %U\r\n";
		seedFakeRepo({
			"haoshoku-browser.desktop": desktopSource,
			"claude-code-url-handler.desktop": CLAUDE_HANDLER_DESKTOP,
		});
		const unsafeHomes = [
			"with space",
			"with\ttab",
			"O'Neil",
			"user%u",
			"user%%",
			'quote"home',
			"back\\slash",
			"semi;colon",
			"dollar$home",
			"glob[a]",
			"colon:home",
			"tilde~home",
			"hash#home",
			"amp&home",
			"eq=home",
			`ctl${String.fromCharCode(1)}home`,
			`del${String.fromCharCode(127)}home`,
			"josé",
		];
		for (const segment of unsafeHomes) {
			const home = path.join(tmpHome, segment);
			fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
			fs.writeFileSync(
				path.join(home, ".local", "bin", "haoshoku-browser"),
				"#!/bin/sh\n",
				{ mode: 0o755 },
			);

			await syncCapturingWarnings({ home, projectRoot: tmpProjectRoot });

			expect(
				fs.readFileSync(
					path.join(applications(home), "haoshoku-browser.desktop"),
					"utf8",
				),
			).toBe(desktopSource);
		}

		// Positive controls: safe ASCII paths expand both managed scripts and
		// unmanaged executables already installed in ~/.local/bin.
		for (const segment of ["plain", "user+1@host._-"]) {
			const home = path.join(tmpHome, segment);
			const localBin = path.join(home, ".local", "bin");
			fs.mkdirSync(localBin, { recursive: true });
			fs.writeFileSync(path.join(localBin, "haoshoku-browser"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			fs.writeFileSync(path.join(localBin, "claude"), "#!/bin/sh\n", {
				mode: 0o755,
			});

			await syncCapturingWarnings({ home, projectRoot: tmpProjectRoot });

			expect(
				fs.readFileSync(
					path.join(applications(home), "haoshoku-browser.desktop"),
					"utf8",
				),
			).toBe(
				`[Desktop Entry]\r\nType=Application\r\nName=Browser\r\nExec=${localBin}/haoshoku-browser %U\r\n`,
			);
			expect(
				fs.readFileSync(
					path.join(applications(home), "claude-code-url-handler.desktop"),
					"utf8",
				),
			).toContain(`Exec=${localBin}/claude --handle-uri %u`);
		}
	});

	it("replaces a symlinked desktop entry instead of writing through it", async () => {
		seedFakeRepo({
			"haoshoku-browser.desktop": "[Desktop Entry]\nExec=haoshoku-browser %U\n",
		});
		const target = path.join(tmpHome, "outside.desktop");
		fs.writeFileSync(target, "untouched\n");
		fs.mkdirSync(applications(), { recursive: true });
		const deployed = path.join(applications(), "haoshoku-browser.desktop");
		fs.symlinkSync(target, deployed);

		await syncCapturingWarnings({ home: tmpHome, projectRoot: tmpProjectRoot });

		expect(fs.readFileSync(target, "utf8")).toBe("untouched\n");
		expect(fs.lstatSync(deployed).isSymbolicLink()).toBe(false);
		expect(fs.readdirSync(applications())).toEqual([
			"haoshoku-browser.desktop",
		]);
	});

	it("ignores directories on PATH and non-executable files in ~/.local/bin", async () => {
		seedFakeRepo({
			"claude-code-url-handler.desktop": CLAUDE_HANDLER_DESKTOP,
			"haoshoku-browser.desktop": "[Desktop Entry]\nExec=haoshoku-browser %U\n",
		});
		const fakePathDir = path.join(tmpHome, "path-with-dir");
		fs.mkdirSync(path.join(fakePathDir, "claude"), {
			recursive: true,
			mode: 0o755,
		});
		const localBin = path.join(tmpHome, ".local", "bin");
		fs.mkdirSync(localBin, { recursive: true });
		fs.writeFileSync(path.join(localBin, "claude"), "not executable\n", {
			mode: 0o644,
		});
		fs.writeFileSync(path.join(localBin, "haoshoku-browser"), "#!/bin/sh\n", {
			mode: 0o644,
		});

		const originalPath = process.env.PATH;
		let warnings;
		try {
			process.env.PATH = fakePathDir;
			warnings = await syncCapturingWarnings({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
			});
		} finally {
			process.env.PATH = originalPath;
		}

		expect(warnings).toContain(
			"applications/claude-code-url-handler.desktop requires claude in ~/.local/bin or on PATH",
		);
		expect(warnings).toContain(
			"applications/haoshoku-browser.desktop requires haoshoku-browser in ~/.local/bin; also run haoshoku --scripts",
		);
		// Non-executable ~/.local/bin/claude must not hijack Exec= away from PATH.
		expect(
			fs.readFileSync(
				path.join(applications(), "claude-code-url-handler.desktop"),
				"utf8",
			),
		).toBe(CLAUDE_HANDLER_DESKTOP);
	});
});

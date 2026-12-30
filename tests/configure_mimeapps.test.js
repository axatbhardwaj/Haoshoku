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

describe("retired Omarchy web apps", () => {
	let applications;
	let legacyIcons;
	let hicolorIcons;

	beforeEach(() => {
		const share = path.join(tmpHome, ".local", "share");
		applications = path.join(share, "applications");
		legacyIcons = path.join(applications, "icons");
		hicolorIcons = path.join(share, "icons", "hicolor", "256x256", "apps");
		fs.mkdirSync(legacyIcons, { recursive: true });
		fs.mkdirSync(hicolorIcons, { recursive: true });
		seedRepoMimeapps();
	});

	const sync = (projectRoot = tmpProjectRoot) =>
		mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot,
			isOmarchy: true,
		});

	const launcher = (name) => path.join(applications, `${name}.desktop`);
	const writeLauncher = (name, exec) =>
		fs.writeFileSync(launcher(name), `[Desktop Entry]\nExec=${exec}\n`);

	function writeIcons(name, slug) {
		const icons = [
			path.join(legacyIcons, `${name}.png`),
			path.join(hicolorIcons, `${name}.png`),
			path.join(hicolorIcons, `${slug}.png`),
		];
		for (const icon of icons) fs.writeFileSync(icon, "icon");
		return icons;
	}

	it("removes the retired Omarchy launchers and both forms of their icons", async () => {
		const retired = [
			"Basecamp",
			"Discord",
			"Figma",
			"Fizzy",
			"GitHub",
			"Google Contacts",
			"Google Maps",
			"Google Messages",
			"Google Photos",
			"HEY",
			"ReAnime",
			"Twitch",
			"VOA Desk",
			"X",
			"YouTube",
			"Zoom",
		];
		for (const name of retired)
			writeLauncher(name, "omarchy-launch-webapp https://example.test/");
		writeLauncher("Google Maps", "omarchy-webapp-handler-browser %u");
		writeLauncher("Other app", "omarchy-launch-webapp https://example.test/");
		const icons = writeIcons("Google Maps", "google-maps");

		await sync();
		await sync();

		for (const name of retired)
			expect(fs.existsSync(launcher(name)), name).toBe(false);
		for (const icon of icons) expect(fs.existsSync(icon), icon).toBe(false);
		expect(fs.existsSync(launcher("Other app"))).toBe(true);
	});

	it("preserves native launchers and their legacy and hicolor icons", async () => {
		writeLauncher("Discord", "/usr/bin/discord");
		fs.appendFileSync(launcher("Discord"), "Comment=omarchy-launch-webapp\n");
		const icons = writeIcons("Discord", "discord");

		await sync();

		expect(fs.readFileSync(launcher("Discord"), "utf8")).toContain(
			"Exec=/usr/bin/discord\n",
		);
		for (const icon of icons)
			expect(fs.readFileSync(icon, "utf8")).toBe("icon");
	});

	it("preserves symlinked launchers and icons even when their targets match", async () => {
		const target = path.join(tmpProjectRoot, "outside.desktop");
		const content =
			"[Desktop Entry]\nExec=omarchy-launch-webapp https://example.test/\n";
		fs.writeFileSync(target, content);
		fs.symlinkSync(target, launcher("Discord"));
		const discordIcons = writeIcons("Discord", "discord");

		writeLauncher("GitHub", "omarchy-launch-webapp https://example.test/");
		const iconLinks = [
			path.join(legacyIcons, "GitHub.png"),
			path.join(hicolorIcons, "GitHub.png"),
			path.join(hicolorIcons, "github.png"),
		];
		const missingIcon = path.join(tmpProjectRoot, "missing.png");
		const targets = [target, target, missingIcon];
		for (const [index, icon] of iconLinks.entries())
			fs.symlinkSync(targets[index], icon);

		await sync();

		expect(fs.readlinkSync(launcher("Discord"))).toBe(target);
		for (const icon of discordIcons)
			expect(fs.readFileSync(icon, "utf8")).toBe("icon");
		expect(fs.existsSync(launcher("GitHub"))).toBe(false);
		expect(iconLinks.map((icon) => fs.readlinkSync(icon))).toEqual(targets);
		expect(fs.readFileSync(target, "utf8")).toBe(content);
		expect(fs.existsSync(missingIcon)).toBe(false);
	});

	it("cleans up orphaned legacy icons and preserves matching hicolor icons", async () => {
		const [legacy, ...hicolor] = writeIcons("Twitch", "twitch");

		await sync();

		expect(fs.existsSync(legacy)).toBe(false);
		for (const icon of hicolor)
			expect(fs.readFileSync(icon, "utf8")).toBe("icon");
	});

	it("does not prune icons through symlinked directories", async () => {
		writeLauncher("Twitch", "omarchy-launch-webapp https://example.test/");
		const icons = writeIcons("Twitch", "twitch");
		for (const directory of [legacyIcons, path.dirname(hicolorIcons)]) {
			const target = path.join(tmpProjectRoot, path.basename(directory));
			fs.renameSync(directory, target);
			fs.symlinkSync(target, directory);
		}

		await sync();

		expect(fs.existsSync(launcher("Twitch"))).toBe(false);
		for (const icon of icons)
			expect(fs.readFileSync(icon, "utf8")).toBe("icon");
	});

	it("replaces the duplicate Omarchy WhatsApp launcher and keeps its icons", async () => {
		writeLauncher(
			"WhatsApp",
			"omarchy-launch-webapp https://web.whatsapp.com/",
		);
		const icons = writeIcons("WhatsApp", "whatsapp");

		await sync(PROJECT_ROOT);

		expect(fs.existsSync(launcher("WhatsApp"))).toBe(false);
		for (const icon of icons)
			expect(fs.readFileSync(icon, "utf8")).toBe("icon");
		const desktop = fs.readFileSync(launcher("whatsapp-web"), "utf8");
		expect(desktop).toContain("Name=WhatsApp\n");
		expect(desktop).toContain("Icon=whatsapp\n");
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

		expect(desktop).toContain("Name=WhatsApp\n");
		expect(desktop).toContain("Icon=whatsapp\n");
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
			"chromium.desktop": "chromium",
			"com.notion.app.desktop.notion.desktop": "notion-desktop",
			"com.t3tools.T3Code.desktop": "t3code-bin",
			"dev.zed.Zed.desktop": "zed",
		};
		// Shipped by Omarchy itself; deployed only on Omarchy hosts.
		const omarchyProvided = new Set(["folio.desktop"]);
		// Installed by configureDarkline in the default Arch path.
		const installedDirectly = new Set(["anomaly.darkline.desktop"]);
		const installed = new Set(
			packageLists.split("\n").map((line) => line.trim()),
		);
		const uncovered = referenced.filter((desktopFile) => {
			if (deployedHandlers.has(desktopFile)) return false;
			if (
				omarchyProvided.has(desktopFile) ||
				installedDirectly.has(desktopFile)
			)
				return false;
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
			fs.writeFileSync(path.join(bin, "old-browser"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			installRepoScript(
				path.join(tmpHome, ".local", "bin"),
				"haoshoku-browser",
			);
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

// Records its argv in $HOME/launched-<name> so real launchers can be checked.
const STUB_SCRIPT =
	'#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/launched-$(basename "$0")"\n';
const MINIMAL_PATH = "/usr/local/bin:/usr/bin:/bin";

/** Install the shipped `script` into `localBin` as a 0755 file. */
function installRepoScript(localBin, script) {
	fs.mkdirSync(localBin, { recursive: true });
	const dest = path.join(localBin, script);
	fs.copyFileSync(path.join(PROJECT_ROOT, "configs", "scripts", script), dest);
	fs.chmodSync(dest, 0o755);
}

describe("deployed desktop Exec under a minimal PATH", () => {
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
		// Matches the stub installs below, so they count as the current script.
		fs.writeFileSync(path.join(scripts, "haoshoku-browser"), STUB_SCRIPT);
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
			const localBin = path.join(tmpHome, ".local", "bin");
			installRepoScript(localBin, "haoshoku-browser");
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: PROJECT_ROOT,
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
	const MATRIX_DESKTOP =
		"[Desktop Entry]\r\nType=Application\r\nName=Browser\r\nExec=haoshoku-browser %U\r\n";
	const seedMatrixHome = (segment) => {
		seedFakeRepo({
			"haoshoku-browser.desktop": MATRIX_DESKTOP,
			"claude-code-url-handler.desktop": CLAUDE_HANDLER_DESKTOP,
		});
		const home = path.join(tmpHome, segment);
		const localBin = path.join(home, ".local", "bin");
		fs.mkdirSync(localBin, { recursive: true });
		fs.writeFileSync(path.join(localBin, "haoshoku-browser"), STUB_SCRIPT, {
			mode: 0o755,
		});
		return { home, localBin };
	};
	const deployedEntry = (home, name) =>
		fs.readFileSync(path.join(applications(home), name), "utf8");
	const desktopFileValidate = Bun.which("desktop-file-validate");
	// The validator rejects CRLF on its own, so it checks the LF form.
	const expectValidDesktop = (content) => {
		if (!desktopFileValidate) return;
		const file = path.join(tmpHome, "validate.desktop");
		fs.writeFileSync(file, content.replaceAll("\r\n", "\n"));
		const proc = Bun.spawnSync([desktopFileValidate, file]);
		expect(`${proc.stdout}${proc.stderr}`).toBe("");
		expect(proc.exitCode).toBe(0);
	};

	it.each([
		["single quote", "O'Neil"],
		["percent field code", "user%u"],
		["escaped percent", "user%%"],
		["double quote", 'quote"home'],
		["backslash", "back\\slash"],
		["semicolon", "semi;colon"],
		["dollar", "dollar$home"],
		["open bracket", "glob[home"],
		["close bracket", "glob]home"],
		["colon", "colon:home"],
		["tilde", "tilde~home"],
		["hash", "hash#home"],
		["ampersand", "amp&home"],
		["equals sign", "eq=home"],
		["space", "with space"],
		["tab", "with\ttab"],
		["C0 control", `ctl${String.fromCharCode(1)}home`],
		["DEL", `del${String.fromCharCode(127)}home`],
		["non-ASCII letter", "josé"],
	])("keeps a bare Exec command for a home path with a %s", async (_, segment) => {
		const { home } = seedMatrixHome(segment);

		const warnings = await syncCapturingWarnings({
			home,
			projectRoot: tmpProjectRoot,
		});

		const deployed = deployedEntry(home, "haoshoku-browser.desktop");
		expect(deployed).toBe(MATRIX_DESKTOP);
		expect(
			warnings.filter((line) => line.includes("haoshoku-browser")),
		).toEqual([]);
		expectValidDesktop(deployed);
	});

	const gio = Bun.which("gio");
	// Positive controls: safe ASCII homes expand the current managed script and
	// an unmanaged executable already installed in ~/.local/bin.
	it.each([
		"plain",
		"user+1@host._-",
	])("expands Exec to ~/.local/bin for the safe home %s", async (segment) => {
		const { home, localBin } = seedMatrixHome(segment);
		fs.writeFileSync(path.join(localBin, "claude"), STUB_SCRIPT, {
			mode: 0o755,
		});

		const warnings = await syncCapturingWarnings({
			home,
			projectRoot: tmpProjectRoot,
		});

		const browser = deployedEntry(home, "haoshoku-browser.desktop");
		const claude = deployedEntry(home, "claude-code-url-handler.desktop");
		expect(warnings).toEqual([]);
		expect(browser).toBe(
			MATRIX_DESKTOP.replace(
				"Exec=haoshoku-browser",
				`Exec=${localBin}/haoshoku-browser`,
			),
		);
		expect(claude).toBe(
			CLAUDE_HANDLER_DESKTOP.replace("Exec=claude", `Exec=${localBin}/claude`),
		);
		expectValidDesktop(browser);
		expectValidDesktop(claude);
		if (!gio) return;

		// gio parses the deployed Exec= and runs it without ~/.local/bin on PATH.
		const launches = [
			["haoshoku-browser.desktop", "https://example.test/", "haoshoku-browser"],
			["claude-code-url-handler.desktop", "claude-cli://open", "claude"],
		];
		for (const [desktop, uri, command] of launches) {
			const capture = path.join(home, `launched-${command}`);
			const proc = Bun.spawnSync(
				[gio, "launch", path.join(applications(home), desktop), uri],
				{ env: { HOME: home, PATH: MINIMAL_PATH } },
			);
			expect(proc.exitCode).toBe(0);
			for (let tries = 0; tries < 50 && !fs.existsSync(capture); tries++)
				Bun.sleepSync(100);
			const expected = command === "claude" ? ["--handle-uri", uri] : [uri];
			expect(fs.readFileSync(capture, "utf8").trim().split("\n")).toEqual(
				expected,
			);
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

	// Pre-#305 router: passes Omarchy's private flag through unchanged and needs
	// haoshoku-chromium-flux on PATH, because it never runs its sibling helper.
	const LEGACY_ROUTER = `#!/usr/bin/env bash
set -euo pipefail
if command -v ardia >/dev/null 2>&1; then
	exec ardia "$@"
fi
exec haoshoku-chromium-flux "$@"
`;
	const omarchyLaunchBrowser = "/usr/share/omarchy/bin/omarchy-launch-browser";
	const canLaunchBrowser =
		fs.existsSync(omarchyLaunchBrowser) && fs.existsSync(omarchyDefault);
	const HOST_BROWSERS = new Set(["ardia", "brave-origin"]);
	/**
	 * Mirror every MINIMAL_PATH executable into `dir` except host browsers, so
	 * the router reaches the stub brave-origin and never a real Ardia or Brave.
	 */
	const browserFreeMinimalPath = (dir) => {
		if (fs.existsSync(dir)) return dir;
		fs.mkdirSync(dir, { recursive: true });
		// Earlier PATH entries win, as they would in a real lookup.
		const seen = new Set(HOST_BROWSERS);
		for (const source of MINIMAL_PATH.split(":")) {
			if (!fs.existsSync(source)) continue;
			for (const name of fs.readdirSync(source)) {
				if (seen.has(name)) continue;
				seen.add(name);
				fs.symlinkSync(path.join(source, name), path.join(dir, name));
			}
		}
		return dir;
	};
	const PRIVATE_URL = "https://example.test/private";
	const STALE_WARNING =
		"applications/haoshoku-browser.desktop kept bare Exec= because ~/.local/bin/haoshoku-browser differs from the repo script; run haoshoku --scripts then haoshoku --mimeapps";

	/** Run the real omarchy-launch-browser --private and return brave-origin's argv. */
	const launchPrivate = (home, extraPath) => {
		const stubs = path.join(home, "stubs");
		const empty = path.join(home, "empty");
		const capture = path.join(home, "brave-argv");
		fs.mkdirSync(stubs, { recursive: true });
		fs.mkdirSync(empty, { recursive: true });
		fs.rmSync(path.join(stubs, "omarchy-cmd-default-browser"), { force: true });
		fs.symlinkSync(
			omarchyDefault,
			path.join(stubs, "omarchy-cmd-default-browser"),
		);
		fs.writeFileSync(
			path.join(stubs, "omarchy-cmd-browser-handoff"),
			'#!/bin/sh\nexec "$@"\n',
			{ mode: 0o755 },
		);
		// The launcher probes --help for Firefox; only real launches are recorded.
		fs.writeFileSync(
			path.join(stubs, "brave-origin"),
			`#!/bin/sh\nfor arg; do [ "$arg" = --help ] && exit 0; done\nprintf '%s\\n' "$@" > ${JSON.stringify(capture)}\n`,
			{ mode: 0o755 },
		);
		fs.rmSync(capture, { force: true });

		const proc = Bun.spawnSync(
			[Bun.which("bash"), omarchyLaunchBrowser, "--private", PRIVATE_URL],
			{
				env: {
					HOME: home,
					PATH: [
						stubs,
						...extraPath,
						browserFreeMinimalPath(path.join(tmpHome, "system-bin")),
					].join(":"),
					XDG_CONFIG_HOME: path.join(home, ".config"),
					XDG_CONFIG_DIRS: empty,
					XDG_DATA_HOME: path.join(home, ".local", "share"),
					XDG_DATA_DIRS: empty,
					// Never discover the host's live Hyprland session.
					XDG_RUNTIME_DIR: empty,
				},
			},
		);
		expect(proc.stderr.toString()).toBe("");
		expect(proc.exitCode).toBe(0);
		return fs.readFileSync(capture, "utf8").trim().split("\n");
	};
	const fluxPrivateArgv = (home) => [
		`--user-data-dir=${home}/.config/brave-haoshoku/flux`,
		"--class=chromium-flux",
		"--incognito",
		PRIVATE_URL,
	];

	// Mutation caught: expanding Exec= to a stale router's absolute path lets
	// Omarchy's edge/[Ll]adybird match turn --private into a flag the old router
	// never normalizes, and drops its PATH-only Flux fallback.
	it("keeps bare Exec for a stale router until haoshoku --scripts updates it", async () => {
		for (const segment of ["plain", "hedgehog", "ladybird"]) {
			const home = path.join(tmpHome, segment);
			const localBin = path.join(home, ".local", "bin");
			const handler = path.join(applications(home), "haoshoku-browser.desktop");
			fs.mkdirSync(localBin, { recursive: true });
			fs.writeFileSync(path.join(localBin, "haoshoku-browser"), LEGACY_ROUTER, {
				mode: 0o755,
			});
			installRepoScript(localBin, "haoshoku-chromium-flux");

			const stale = await syncCapturingWarnings({
				home,
				projectRoot: PROJECT_ROOT,
			});

			expect(fs.readFileSync(handler, "utf8")).toContain(
				"\nExec=haoshoku-browser %U\n",
			);
			expect(stale).toContain(STALE_WARNING);
			if (canLaunchBrowser)
				expect(launchPrivate(home, [localBin])).toEqual(fluxPrivateArgv(home));

			installRepoScript(localBin, "haoshoku-browser");
			const current = await syncCapturingWarnings({
				home,
				projectRoot: PROJECT_ROOT,
			});

			expect(fs.readFileSync(handler, "utf8")).toContain(
				`\nExec=${localBin}/haoshoku-browser %U\n`,
			);
			expect(current.filter((line) => line.includes("kept bare"))).toEqual([]);
			if (canLaunchBrowser)
				expect(launchPrivate(home, [])).toEqual(fluxPrivateArgv(home));
		}
	}, 30_000);
});

describe("Darkline PDF default", () => {
	const pdfDefault = "application/pdf=anomaly.darkline.desktop";
	const xdgMime = Bun.which("xdg-mime");

	it("ships Darkline under Default Applications", () => {
		const config = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		const defaults = config
			.split("[Default Applications]\n")[1]
			?.split(/^\[/m)[0];
		expect(defaults?.split("\n")).toContain(pdfDefault);
	});

	it.skipIf(!xdgMime)("repairs Darkline lookup on a minimal PATH", async () => {
		const bin = path.join(tmpHome, ".local", "bin");
		const dataHome = path.join(tmpHome, ".local", "share");
		const applications = path.join(dataHome, "applications");
		const configHome = path.join(tmpHome, ".config");
		const empty = path.join(tmpHome, "empty");
		for (const dir of [bin, applications, configHome, empty]) {
			fs.mkdirSync(dir, { recursive: true });
		}
		const exec = path.join(bin, "darkline-desktop");
		const desktop = path.join(applications, "anomaly.darkline.desktop");
		fs.writeFileSync(exec, "#!/bin/sh\n", { mode: 0o755 });
		fs.writeFileSync(
			desktop,
			`[Desktop Entry]\nType=Application\nName=Darkline\nExec="${exec}" %F\nMimeType=application/pdf;\n`,
		);
		fs.writeFileSync(
			path.join(applications, "org.gnome.Papers.desktop"),
			"[Desktop Entry]\nType=Application\nName=Papers\nExec=/usr/bin/true %F\nMimeType=application/pdf;\n",
		);
		// Isolate the quoting regression from the repo's default association.
		fs.writeFileSync(
			path.join(tmpProjectRoot, "configs", "mimeapps", "mimeapps.list"),
			`[Default Applications]\n${pdfDefault};org.gnome.Papers.desktop;\n`,
		);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: false,
		});

		const query = Bun.spawnSync(
			[xdgMime, "query", "default", "application/pdf"],
			{
				env: {
					HOME: tmpHome,
					PATH: "/usr/bin:/bin",
					XDG_CURRENT_DESKTOP: "Hyprland",
					XDG_CONFIG_HOME: configHome,
					XDG_CONFIG_DIRS: empty,
					XDG_DATA_HOME: dataHome,
					XDG_DATA_DIRS: empty,
				},
			},
		);
		expect(query.exitCode).toBe(0);
		expect(query.stdout.toString().trim()).toBe("anomaly.darkline.desktop");
		expect(fs.readFileSync(desktop, "utf8")).toContain(`Exec=${exec} %F\n`);
	});

	it("syncs only the PDF default for a worker without a runnable browser", async () => {
		const liveConfig = path.join(tmpHome, ".config", "mimeapps.list");
		const original =
			"[Default Applications]\ntext/html=old-browser.desktop\napplication/pdf=org.gnome.Papers.desktop\n";
		seedLiveMimeapps();
		fs.writeFileSync(liveConfig, original);
		const desktopOverride = path.join(
			tmpHome,
			".config",
			"hyprland-mimeapps.list",
		);
		fs.writeFileSync(desktopOverride, original);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			pdfOnly: true,
		});
		expect(fs.readFileSync(desktopOverride, "utf8")).toBe(
			original.replace("application/pdf=org.gnome.Papers.desktop", pdfDefault),
		);
		expect(fs.readFileSync(liveConfig, "utf8")).toBe(
			original.replace("application/pdf=org.gnome.Papers.desktop", pdfDefault),
		);
	});
});

describe("retired desktop AI assistant scheme handlers", () => {
	const liveMimeapps = () => path.join(tmpHome, ".config", "mimeapps.list");
	const hyprlandMimeapps = () =>
		path.join(tmpHome, ".config", "hyprland-mimeapps.list");

	it("omits desktop claude and codex scheme handlers from repo mimeapps while keeping claude-cli", () => {
		const content = fs.readFileSync(
			path.join(CONFIGS_MIMEAPPS_DIR, "mimeapps.list"),
			"utf8",
		);
		expect(content).toContain(
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
		);
		expect(content).not.toContain("x-scheme-handler/claude=");
		expect(content).not.toContain("x-scheme-handler/codex=");
		expect(content).not.toContain("com.anthropic.Claude.desktop");
		expect(content).not.toContain("chatgpt.desktop");
	});

	it("drops retired desktop handlers on rerun while keeping claude-cli and custom hyprland overrides", async () => {
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			liveMimeapps(),
			[
				"[Default Applications]",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop",
				"x-scheme-handler/codex=chatgpt.desktop",
				"",
			].join("\n"),
		);
		fs.writeFileSync(
			hyprlandMimeapps(),
			[
				"# Kept comment",
				"[Default Applications]",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop",
				"x-scheme-handler/codex=chatgpt.desktop\r",
				"x-scheme-handler/mailto=thunderbird.desktop",
				"",
				"[Added Associations]",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop;",
				"x-scheme-handler/codex=custom-codex.desktop;chatgpt.desktop;",
				"",
			].join("\n"),
		);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});

		const syncedLive = fs.readFileSync(liveMimeapps(), "utf8");
		expect(syncedLive).toContain(
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
		);
		expect(syncedLive).not.toContain("com.anthropic.Claude.desktop");
		expect(syncedLive).not.toContain("chatgpt.desktop");

		expect(fs.readFileSync(hyprlandMimeapps(), "utf8")).toBe(
			[
				"# Kept comment",
				"[Default Applications]",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/mailto=thunderbird.desktop",
				"",
				"[Added Associations]",
				"x-scheme-handler/codex=custom-codex.desktop;",
				"",
			].join("\n"),
		);
	});

	it("preserves custom claude and codex overrides in hyprland-mimeapps.list untouched", async () => {
		const custom = [
			"[Default Applications]",
			"x-scheme-handler/claude=custom-claude.desktop",
			"x-scheme-handler/codex=custom-codex.desktop",
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
			"",
		].join("\n");
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(hyprlandMimeapps(), custom);
		const before = fs.statSync(hyprlandMimeapps()).mtimeMs;

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});

		expect(fs.readFileSync(hyprlandMimeapps(), "utf8")).toBe(custom);
		expect(fs.statSync(hyprlandMimeapps()).mtimeMs).toBe(before);
	});

	const xdgMime = Bun.which("xdg-mime");
	it.skipIf(!xdgMime)(
		"resolves claude-cli and custom overrides via xdg-mime without retired desktop apps",
		async () => {
			const empty = path.join(tmpHome, "empty");
			const applications = path.join(
				tmpHome,
				".local",
				"share",
				"applications",
			);
			const localBin = path.join(tmpHome, ".local", "bin");
			fs.mkdirSync(empty, { recursive: true });
			fs.mkdirSync(applications, { recursive: true });
			fs.mkdirSync(localBin, { recursive: true });
			fs.writeFileSync(path.join(localBin, "claude"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			fs.writeFileSync(
				path.join(applications, "custom-claude.desktop"),
				"[Desktop Entry]\nType=Application\nName=Custom\nExec=/bin/true %u\n",
			);
			fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
			fs.writeFileSync(
				hyprlandMimeapps(),
				[
					"[Default Applications]",
					"x-scheme-handler/claude=custom-claude.desktop;com.anthropic.Claude.desktop;",
					"x-scheme-handler/codex=chatgpt.desktop",
					"",
				].join("\n"),
			);

			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: PROJECT_ROOT,
				isOmarchy: true,
			});

			const query = (scheme) =>
				Bun.spawnSync([xdgMime, "query", "default", scheme], {
					env: {
						HOME: tmpHome,
						PATH: "/usr/bin:/bin",
						XDG_CURRENT_DESKTOP: "Hyprland",
						XDG_CONFIG_HOME: path.join(tmpHome, ".config"),
						XDG_CONFIG_DIRS: empty,
						XDG_DATA_HOME: path.join(tmpHome, ".local", "share"),
						XDG_DATA_DIRS: empty,
					},
				});

			const claudeCli = query("x-scheme-handler/claude-cli");
			expect(claudeCli.exitCode).toBe(0);
			expect(claudeCli.stdout.toString().trim()).toBe(
				"claude-code-url-handler.desktop",
			);

			const claudeCustom = query("x-scheme-handler/claude");
			expect(claudeCustom.exitCode).toBe(0);
			expect(claudeCustom.stdout.toString().trim()).toBe(
				"custom-claude.desktop",
			);

			const codex = query("x-scheme-handler/codex");
			expect(codex.exitCode).toBe(0);
			expect(codex.stdout.toString().trim()).toBe("");
		},
	);

	it.each([
		["LF", "\n"],
		["CRLF", "\r\n"],
	])("prunes stale Haoshoku-generated haoshoku-claude.desktop through syncMimeappsConfig (%s)", async (_label, eol) => {
		const applications = path.join(tmpHome, ".local", "share", "applications");
		const claudeConfig = path.join(tmpHome, ".config", "Claude");
		fs.mkdirSync(applications, { recursive: true });
		fs.mkdirSync(claudeConfig, { recursive: true });
		const launcher = path.join(applications, "haoshoku-claude.desktop");
		const firstCapture = `${launcher}.haoshoku-first-capture`;
		fs.writeFileSync(
			launcher,
			[
				"[Desktop Entry]",
				"Type=Application",
				"Name=Haoshoku Claude",
				"Exec=claude-desktop",
				"X-KDE-Shortcuts=Meta+I",
				"NoDisplay=true",
				"",
			].join(eol),
		);
		fs.writeFileSync(firstCapture, "original capture\n");
		fs.writeFileSync(path.join(claudeConfig, "sentinel"), "keep user data\n");

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});

		expect(fs.existsSync(launcher)).toBe(false);
		expect(fs.readFileSync(firstCapture, "utf8")).toBe("original capture\n");
		expect(fs.readFileSync(path.join(claudeConfig, "sentinel"), "utf8")).toBe(
			"keep user data\n",
		);
	});

	it("preserves custom, symlinked, or pdfOnly haoshoku-claude.desktop in syncMimeappsConfig", async () => {
		const applications = path.join(tmpHome, ".local", "share", "applications");
		fs.mkdirSync(applications, { recursive: true });
		const launcher = path.join(applications, "haoshoku-claude.desktop");
		const generated = [
			"[Desktop Entry]",
			"Type=Application",
			"Name=Haoshoku Claude",
			"Exec=claude-desktop",
			"X-KDE-Shortcuts=Meta+I",
			"NoDisplay=true",
			"",
		].join("\n");
		fs.writeFileSync(launcher, generated);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			pdfOnly: true,
		});
		expect(fs.readFileSync(launcher, "utf8")).toBe(generated);

		const custom = generated.replace(
			"Exec=claude-desktop",
			"Exec=my-custom-assistant",
		);
		fs.writeFileSync(launcher, custom);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});
		expect(fs.readFileSync(launcher, "utf8")).toBe(custom);

		const target = path.join(tmpHome, "external-claude.desktop");
		fs.writeFileSync(target, generated);
		fs.rmSync(launcher);
		fs.symlinkSync(target, launcher);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});
		expect(fs.lstatSync(launcher).isSymbolicLink()).toBe(true);
		expect(fs.readFileSync(target, "utf8")).toBe(generated);
	});

	it.each([
		["Omarchy", true],
		["non-Omarchy", false],
	])("filters retired claude and codex handlers on backup and sync round-trip (%s)", async (_label, isOmarchy) => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		fs.writeFileSync(
			repoFile,
			[
				"[Default Applications]",
				"inode/directory=folio.desktop",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop",
				"x-scheme-handler/codex=chatgpt.desktop",
				"",
			].join("\n"),
		);
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			liveMimeapps(),
			[
				"[Default Applications]",
				"inode/directory=org.kde.dolphin.desktop",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop",
				"x-scheme-handler/codex=chatgpt.desktop",
				"",
				"[Added Associations]",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop;",
				"x-scheme-handler/codex=custom-codex.desktop;chatgpt.desktop;",
				"",
			].join("\n"),
		);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});
		const backedUp = fs.readFileSync(repoFile, "utf8");
		expect(backedUp).toContain(
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
		);
		expect(backedUp).not.toContain("com.anthropic.Claude.desktop");
		expect(backedUp).not.toContain("chatgpt.desktop");
		expect(backedUp).toContain("x-scheme-handler/codex=custom-codex.desktop;");
		expect(backedUp).toContain(
			isOmarchy
				? "inode/directory=org.kde.dolphin.desktop"
				: "inode/directory=folio.desktop",
		);

		// Even if a stale repo file still contains retired handlers, sync drops them.
		fs.writeFileSync(
			repoFile,
			[
				"[Default Applications]",
				"inode/directory=folio.desktop",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop",
				"x-scheme-handler/codex=chatgpt.desktop",
				"",
			].join("\n"),
		);
		fs.rmSync(liveMimeapps());
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});
		const synced = fs.readFileSync(liveMimeapps(), "utf8");
		expect(synced).toContain(
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
		);
		expect(synced).not.toContain("com.anthropic.Claude.desktop");
		expect(synced).not.toContain("chatgpt.desktop");
	});

	it.each([
		["Omarchy", true],
		["non-Omarchy", false],
	])("round-trips backed-up custom handlers and [Removed Associations] cleanly across syncs (%s)", async (_label, isOmarchy) => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		fs.writeFileSync(
			repoFile,
			"[Default Applications]\ninode/directory=folio.desktop\n",
		);
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			liveMimeapps(),
			[
				"[Default Applications]",
				"inode/directory=org.kde.dolphin.desktop",
				"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
				"x-scheme-handler/claude=new.desktop",
				"x-scheme-handler/codex=custom-codex.desktop;chatgpt.desktop",
				"x-scheme-handler/other=my-chatgpt.desktop",
				"",
				"[Added Associations]",
				"x-scheme-handler/claude=com.anthropic.Claude.desktop;",
				"x-scheme-handler/codex=custom-codex.desktop;chatgpt.desktop;",
				"",
				"[Removed Associations]",
				"x-scheme-handler/claude=old.desktop;com.anthropic.Claude.desktop;",
				"",
			].join("\n"),
		);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});
		const expectedRepo = [
			"[Default Applications]",
			isOmarchy
				? "inode/directory=org.kde.dolphin.desktop"
				: "inode/directory=folio.desktop",
			"x-scheme-handler/claude-cli=claude-code-url-handler.desktop",
			"x-scheme-handler/claude=new.desktop",
			"x-scheme-handler/codex=custom-codex.desktop",
			"x-scheme-handler/other=my-chatgpt.desktop",
			"",
			"[Added Associations]",
			"x-scheme-handler/codex=custom-codex.desktop;",
			"",
			"[Removed Associations]",
			"x-scheme-handler/claude=old.desktop;com.anthropic.Claude.desktop;",
			"",
		].join("\n");
		expect(fs.readFileSync(repoFile, "utf8")).toBe(expectedRepo);

		const expectedLive = isOmarchy
			? expectedRepo
			: expectedRepo.replace(
					"inode/directory=folio.desktop",
					"inode/directory=org.kde.dolphin.desktop",
				);
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});
		expect(fs.readFileSync(liveMimeapps(), "utf8")).toBe(expectedLive);

		const backupsAfterFirst = fs
			.readdirSync(path.join(tmpHome, ".config"))
			.filter((name) => name.startsWith("mimeapps.list.bak."));
		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});
		expect(fs.readFileSync(liveMimeapps(), "utf8")).toBe(expectedLive);
		const backupsAfterSecond = fs
			.readdirSync(path.join(tmpHome, ".config"))
			.filter((name) => name.startsWith("mimeapps.list.bak."));
		expect(backupsAfterSecond).toEqual(backupsAfterFirst);
	});

	it.each([
		["Omarchy", true],
		["non-Omarchy", false],
	])("replaces unbacked live edits whole without half-merging defaults over removed associations (%s)", async (_label, isOmarchy) => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		const repoContent = [
			"[Default Applications]",
			"inode/directory=folio.desktop",
			"x-scheme-handler/claude=old.desktop",
			"",
			"[Added Associations]",
			"x-scheme-handler/claude=old.desktop;",
			"",
		].join("\n");
		fs.writeFileSync(repoFile, repoContent);
		const liveBefore = [
			"[Default Applications]",
			"inode/directory=org.kde.dolphin.desktop",
			"x-scheme-handler/claude=new.desktop",
			"",
			"[Removed Associations]",
			"x-scheme-handler/claude=old.desktop;",
			"",
		].join("\n");
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(liveMimeapps(), liveBefore);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy,
		});

		const expectedLive = isOmarchy
			? repoContent
			: repoContent.replace(
					"inode/directory=folio.desktop",
					"inode/directory=org.kde.dolphin.desktop",
				);
		expect(fs.readFileSync(liveMimeapps(), "utf8")).toBe(expectedLive);
		expect(
			fs.readFileSync(
				path.join(tmpHome, ".config", "mimeapps.list.bak"),
				"utf8",
			),
		).toBe(liveBefore);
	});

	it("preserves duplicate keys and repeated sections without concatenation across backup, sync, and hyprland", async () => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		const duplicated = [
			"[Default Applications]",
			"x-scheme-handler/claude=first.desktop",
			"x-scheme-handler/claude=last.desktop",
			"x-scheme-handler/codex=keep-codex.desktop",
			"x-scheme-handler/codex=chatgpt.desktop",
			"",
			"[Default Applications]",
			"x-scheme-handler/claude=repeat.desktop",
			"",
		].join("\n");
		const expectedFiltered = [
			"[Default Applications]",
			"x-scheme-handler/claude=first.desktop",
			"x-scheme-handler/claude=last.desktop",
			"x-scheme-handler/codex=keep-codex.desktop",
			"",
			"[Default Applications]",
			"x-scheme-handler/claude=repeat.desktop",
			"",
		].join("\n");
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(liveMimeapps(), duplicated);
		fs.writeFileSync(hyprlandMimeapps(), duplicated);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: true,
		});
		expect(fs.readFileSync(repoFile, "utf8")).toBe(expectedFiltered);
		expect(fs.readFileSync(repoFile, "utf8")).not.toContain(
			"first.desktop;last.desktop",
		);

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: true,
		});
		expect(fs.readFileSync(liveMimeapps(), "utf8")).toBe(expectedFiltered);
		expect(fs.readFileSync(hyprlandMimeapps(), "utf8")).toBe(expectedFiltered);
	});

	it.each([
		["0644/0600 -> 0600", 0o644, 0o600, 0o600],
		["0600/0644 -> 0644", 0o600, 0o644, 0o644],
		["0640/0604 -> 0604", 0o640, 0o604, 0o604],
		["absent/0600 -> 0600", null, 0o600, 0o600],
	])("sets backup permissions from live source without ratcheting (%s)", async (_label, repoMode, liveMode, expectedMode) => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		if (repoMode === null) {
			fs.rmSync(repoFile, { force: true });
		} else {
			fs.writeFileSync(repoFile, "[Default Applications]\n");
			fs.chmodSync(repoFile, repoMode);
		}
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(
			liveMimeapps(),
			"[Default Applications]\nx-scheme-handler/claude=custom.desktop\n",
		);
		fs.chmodSync(liveMimeapps(), liveMode);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: true,
		});
		expect(fs.statSync(repoFile).mode & 0o777).toBe(expectedMode);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: true,
		});
		expect(fs.statSync(repoFile).mode & 0o777).toBe(expectedMode);
	});

	it("warns without traversing when a launcher ancestor is symlinked, and stays quiet when absent", async () => {
		const warnings = [];
		const originalLog = console.log;
		console.log = (...args) => warnings.push(args.join(" "));
		try {
			await mimeapps.syncMimeappsConfig({
				home: tmpHome,
				projectRoot: PROJECT_ROOT,
				isOmarchy: true,
			});
			expect(
				warnings.filter((line) => line.includes("haoshoku-claude.desktop")),
			).toEqual([]);

			const externalShare = path.join(tmpHome, "external-share");
			const externalApps = path.join(externalShare, "applications");
			fs.mkdirSync(externalApps, { recursive: true });
			const externalLauncher = path.join(
				externalApps,
				"haoshoku-claude.desktop",
			);
			const generated = [
				"[Desktop Entry]",
				"Type=Application",
				"Name=Haoshoku Claude",
				"Exec=claude-desktop",
				"X-KDE-Shortcuts=Meta+I",
				"NoDisplay=true",
				"",
			].join("\n");
			fs.writeFileSync(externalLauncher, generated);
			fs.rmSync(path.join(tmpHome, ".local", "share"), {
				recursive: true,
				force: true,
			});
			fs.mkdirSync(path.join(tmpHome, ".local"), { recursive: true });
			fs.symlinkSync(externalShare, path.join(tmpHome, ".local", "share"));

			warnings.length = 0;
			mimeapps.pruneRetiredOwnedLaunchers({
				home: tmpHome,
				liveApplicationsDir: path.join(
					tmpHome,
					".local",
					"share",
					"applications",
				),
			});
			expect(fs.readFileSync(externalLauncher, "utf8")).toBe(generated);
			expect(
				warnings.some(
					(line) =>
						line.includes("haoshoku-claude.desktop") &&
						line.includes(path.join(tmpHome, ".local", "share")),
				),
			).toBe(true);
		} finally {
			console.log = originalLog;
		}
	});

	it("replaces symlinked live mimeapps.list atomically and preserves restrictive mode on sync", async () => {
		const target = path.join(tmpHome, "external-mimeapps.list");
		const original =
			"[Default Applications]\nx-scheme-handler/claude=com.anthropic.Claude.desktop\n";
		fs.writeFileSync(target, original, { mode: 0o600 });
		fs.chmodSync(target, 0o600);
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.symlinkSync(target, liveMimeapps());

		await mimeapps.syncMimeappsConfig({
			home: tmpHome,
			projectRoot: PROJECT_ROOT,
			isOmarchy: true,
		});

		expect(fs.readFileSync(target, "utf8")).toBe(original);
		expect(fs.lstatSync(liveMimeapps()).isFile()).toBe(true);
		expect(fs.statSync(liveMimeapps()).mode & 0o777).toBe(0o600);
		expect(fs.readFileSync(liveMimeapps(), "utf8")).not.toContain(
			"com.anthropic.Claude.desktop",
		);
	});

	it("rejects aliased live/repo paths and replaces symlinked repo target atomically on backup", async () => {
		const repoFile = path.join(
			tmpProjectRoot,
			"configs",
			"mimeapps",
			"mimeapps.list",
		);
		const liveContent =
			"[Default Applications]\nx-scheme-handler/claude=com.anthropic.Claude.desktop\n";
		fs.mkdirSync(path.join(tmpHome, ".config"), { recursive: true });
		fs.writeFileSync(repoFile, liveContent, { mode: 0o600 });
		fs.chmodSync(repoFile, 0o600);
		fs.symlinkSync(repoFile, liveMimeapps());

		await expect(
			mimeapps.backupMimeappsConfig({
				home: tmpHome,
				projectRoot: tmpProjectRoot,
				isOmarchy: true,
			}),
		).rejects.toThrow(/alias|same file/i);
		expect(fs.readFileSync(repoFile, "utf8")).toBe(liveContent);

		// Separate live file and symlinked repo destination pointing elsewhere.
		fs.rmSync(liveMimeapps());
		fs.writeFileSync(liveMimeapps(), liveContent, { mode: 0o600 });
		fs.chmodSync(liveMimeapps(), 0o600);
		const outside = path.join(tmpHome, "outside-repo.list");
		fs.writeFileSync(outside, "untouched\n");
		fs.rmSync(repoFile);
		fs.symlinkSync(outside, repoFile);

		await mimeapps.backupMimeappsConfig({
			home: tmpHome,
			projectRoot: tmpProjectRoot,
			isOmarchy: true,
		});

		expect(fs.readFileSync(outside, "utf8")).toBe("untouched\n");
		expect(fs.lstatSync(repoFile).isFile()).toBe(true);
		expect(fs.statSync(repoFile).mode & 0o777).toBe(0o600);
		expect(fs.readFileSync(repoFile, "utf8")).not.toContain(
			"com.anthropic.Claude.desktop",
		);
	});
});

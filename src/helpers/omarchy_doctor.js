import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { isEngineeringWorker } from "../common/device_type.js";
import {
	OMARCHY_PATH,
	omarchyEnv,
	runOmarchy,
} from "../common/omarchy_command.js";
import {
	omarchyVersion,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { readDeviceType } from "../common/utils.js";
import {
	OMAKADE_AUTOSTART_LINE,
	STEAM_AUTOSTART_LINE,
} from "./configure_gaming.js";

/**
 * Read-only Omarchy 4.6 drift doctor. It reads files and runs only the fixed
 * read-only commands below; it never writes, and reports personal settings by
 * key name only.
 */
const DOCTOR_CLASSES = ["broken", "schema-drift", "personal", "unverified"];

const DOCTOR_COMMANDS = new Set([
	"omarchy version",
	"omarchy icons current",
	"omarchy icons list",
]);

/** Capabilities each role needs; workers only apply version and appearance. */
const REQUIRED_CAPABILITIES = {
	desktop: ["bar", "icons", "launchFiles", "hyprlandMonitor"],
	worker: ["icons"],
};
const OVERLAYS = ["bindings.lua", "workspaces.lua"];
const OVERLAY_REQUIRES = OVERLAYS.map(
	(name) => `require("hypr.haoshoku.${name.replace(/\.lua$/, "")}")`,
);
const GAMING_LINES = new Set([STEAM_AUTOSTART_LINE, OMAKADE_AUTOSTART_LINE]);
/** Overlay modules hyprland.lua may load; dictation is wired by its own helper. */
const MAIN_MODULES = new Set(["bindings", "workspaces", "dictation"]);
/** Retired overlay modules; voa_desk was retired explicitly at OM-4 approval. */
const RETIRED_MODULES = new Set([
	"voa_desk",
	"workspace_targets",
	"primary_app",
]);
const HAOSHOKU_REQUIRE =
	/^\s*require\s*\(?\s*["']hypr\.haoshoku\.([\w.-]+)["']\s*\)?\s*$/;
const LEGACY_FILES = [
	".config/hypr/haoshoku/voa_desk.lua",
	".config/hypr/haoshoku/workspace_targets.lua",
	".config/hypr/haoshoku/primary_app.lua",
	".config/haoshoku/workspace-monitors",
	".local/bin/haoshoku-special-workspace",
	".local/bin/haoshoku-workspace-target",
	".local/bin/haoshoku-primary-app",
];

function createContext({ home, fsImpl, runImpl, env }) {
	const findings = [];
	return {
		home,
		fsImpl,
		env,
		findings,
		add(cls, area, message, evidence = "") {
			findings.push({ class: cls, area, message, evidence });
		},
		read(file) {
			try {
				return fsImpl.readFileSync(file, "utf8");
			} catch {
				return null;
			}
		},
		exists: (file) => fsImpl.existsSync(file),
		runImpl,
	};
}

/** Run one allowlisted read-only command with the system OMARCHY_PATH. */
async function runDoctorCommand(ctx, argv) {
	if (!DOCTOR_COMMANDS.has(argv.join(" "))) {
		throw new Error(`omarchy doctor refuses ${argv.join(" ")}`);
	}
	try {
		return await ctx.runImpl(argv, { env: omarchyEnv(ctx.env) });
	} catch (error) {
		return { exitCode: 127, stdout: "", stderr: error?.message ?? "" };
	}
}

async function checkVersion(ctx) {
	const result = await runDoctorCommand(ctx, ["omarchy", "version"]);
	const version = omarchyVersion(result);
	if (!version) {
		ctx.add(
			"broken",
			"version",
			"Omarchy is installed but `omarchy version` failed.",
			`exit ${result.exitCode}`,
		);
	} else if (version.major < 4 || (version.major === 4 && version.minor < 6)) {
		ctx.add(
			"broken",
			"version",
			"Haoshoku needs Omarchy 4.6 or newer.",
			`${version.major}.${version.minor}`,
		);
	}
}

function checkCapabilities(ctx, capabilities, role) {
	const missing = REQUIRED_CAPABILITIES[role].flatMap(
		(name) => capabilities.missing[name],
	);
	if (missing.length > 0) {
		ctx.add(
			"broken",
			"capability",
			"Required Omarchy binaries are missing.",
			missing.join(", "),
		);
	}
}

async function checkAppearance(ctx, projectRoot, capabilities) {
	let manifest;
	try {
		manifest = JSON.parse(
			ctx.read(path.join(projectRoot, "configs", "omarchy", "appearance.json")),
		);
	} catch {
		return ctx.add(
			"unverified",
			"appearance",
			"configs/omarchy/appearance.json is unreadable.",
		);
	}
	if (!manifest?.iconSet || !capabilities.icons) return;
	const slug = (name) => name.trim().toLowerCase().replaceAll(" ", "-");
	const listed = await runDoctorCommand(ctx, ["omarchy", "icons", "list"]);
	if (listed.exitCode !== 0) {
		return ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons list` failed.",
			`exit ${listed.exitCode}`,
		);
	}
	const sets = listed.stdout.split("\n").filter((line) => line.trim());
	if (!sets.some((line) => slug(line) === slug(manifest.iconSet))) {
		return ctx.add(
			"broken",
			"appearance",
			"The manifest icon set is not offered by `omarchy icons list`.",
			"iconSet",
		);
	}
	const current = await runDoctorCommand(ctx, ["omarchy", "icons", "current"]);
	if (current.exitCode !== 0) {
		ctx.add(
			"unverified",
			"appearance",
			"`omarchy icons current` failed.",
			`exit ${current.exitCode}`,
		);
	} else if (slug(current.stdout) !== slug(manifest.iconSet)) {
		ctx.add(
			"personal",
			"appearance",
			"Live icon set differs from the manifest.",
			"iconSet",
		);
	}
}

/** A local `require("hypr.haoshoku.<module>")` the repo does not ship. */
function classifyExtraRequire(ctx, area, module) {
	const evidence = `require("hypr.haoshoku.${module}")`;
	if (RETIRED_MODULES.has(module)) {
		ctx.add(
			"schema-drift",
			area,
			"Retired overlay module is still required.",
			evidence,
		);
	} else {
		ctx.add("personal", area, "Local extra overlay module.", evidence);
	}
}

/** hyprland.lua must load both overlays; other Haoshoku modules are classified. */
function checkRequires(ctx, hypr) {
	const main = ctx.read(path.join(hypr, "hyprland.lua"));
	const lines = (main ?? "").split(/\r?\n/).map((line) => line.trim());
	for (const line of lines) {
		const module = line.match(HAOSHOKU_REQUIRE)?.[1];
		if (module && !MAIN_MODULES.has(module)) {
			classifyExtraRequire(ctx, "hyprland.lua", module);
		}
	}
	const missing = OVERLAY_REQUIRES.filter((line) => !lines.includes(line));
	if (missing.length > 0) {
		ctx.add(
			"broken",
			"hyprland.lua",
			"hyprland.lua does not load the Haoshoku overlays.",
			missing.join(", "),
		);
	}
}

/** Compare a deployed overlay with the repo, setting aside sanctioned local lines. */
function checkOverlay(ctx, name, repoText, deployedText, whichImpl) {
	if (deployedText === null) {
		return ctx.add(
			"broken",
			name,
			`${name} is not deployed.`,
			`~/.config/hypr/haoshoku/${name}`,
		);
	}
	// configure_gaming.js toggles its autostart lines on either side.
	const repoLines = repoText
		.split(/\r?\n/)
		.filter((line) => !GAMING_LINES.has(line.trim()));
	const repoModules = new Set(
		repoLines.map((line) => line.match(HAOSHOKU_REQUIRE)?.[1]).filter(Boolean),
	);
	const kept = [];
	for (const line of deployedText.split(/\r?\n/)) {
		const module = line.match(HAOSHOKU_REQUIRE)?.[1];
		if (GAMING_LINES.has(line.trim())) continue;
		if (module && !repoModules.has(module)) {
			classifyExtraRequire(ctx, name, module);
			continue;
		}
		kept.push(line);
	}
	const strip = (lines) => lines.join("\n").trimEnd();
	if (strip(kept) !== strip(repoLines)) {
		ctx.add(
			"broken",
			name,
			`Deployed ${name} differs from the repo; rerun haoshoku --workspaces.`,
			"content differs",
		);
	}
	if (
		/\bnautilus\b/.test(deployedText) &&
		!whichImpl("nautilus", { PATH: ctx.env.PATH })
	) {
		ctx.add("broken", name, `${name} launches a missing binary.`, "nautilus");
	}
}

function checkLegacyFiles(ctx) {
	for (const file of LEGACY_FILES) {
		if (ctx.exists(path.join(ctx.home, file))) {
			ctx.add(
				"schema-drift",
				"workspaces",
				"Retired pre-4.6 workspace file is still deployed.",
				`~/${file}`,
			);
		}
	}
}

/** Every swap-registry stock literal must still ship in Omarchy's default binds. */
function checkSwapRegistry(ctx, projectRoot, omarchyPath) {
	let swaps;
	try {
		swaps = JSON.parse(
			ctx.read(
				path.join(projectRoot, "configs", "omarchy", "keybinding-swaps.json"),
			),
		).swaps;
	} catch {
		return ctx.add(
			"unverified",
			"keybindings",
			"configs/omarchy/keybinding-swaps.json is unreadable.",
		);
	}
	const stockDir = path.join(omarchyPath, "default", "hypr");
	const luaText = (dir) =>
		ctx.fsImpl
			.readdirSync(dir, { withFileTypes: true })
			.map((entry) => {
				const file = path.join(dir, entry.name);
				if (entry.isDirectory()) return luaText(file);
				return entry.name.endsWith(".lua") ? (ctx.read(file) ?? "") : "";
			})
			.join("\n");
	let stock;
	try {
		stock = luaText(stockDir);
	} catch {
		return ctx.add(
			"unverified",
			"keybindings",
			"Stock Omarchy bindings are unreadable.",
			stockDir,
		);
	}
	for (const swap of swaps) {
		// dictation.lua's F9 hold is personal and has no stock counterpart.
		if (swap.config_file.endsWith("dictation.lua")) continue;
		if (!stock.includes(swap.previous_binding)) {
			ctx.add(
				"schema-drift",
				"keybindings",
				"Swap registry records a stock binding Omarchy no longer ships.",
				swap.hl_unbind,
			);
		}
	}
}

/**
 * Classify live Omarchy drift without changing anything. Returns
 * `{ findings: [{ class, area, message, evidence }] }`; a host without Omarchy
 * is skipped cleanly.
 */
export async function runOmarchyDoctor({
	home = homedir(),
	fsImpl = fs,
	runImpl = runOmarchy,
	whichImpl = Bun.which,
	projectRoot = PROJECT_ROOT,
	env = process.env,
	omarchyPath = OMARCHY_PATH,
	deviceType = readDeviceType(home),
} = {}) {
	if (!whichImpl("omarchy", { PATH: env.PATH })) {
		return { findings: [], skipped: "Omarchy is not installed" };
	}
	const ctx = createContext({ home, fsImpl, runImpl, env });
	const role = isEngineeringWorker(deviceType) ? "worker" : "desktop";
	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	await checkVersion(ctx);
	checkCapabilities(ctx, capabilities, role);
	await checkAppearance(ctx, projectRoot, capabilities);
	if (role === "desktop") {
		const hypr = path.join(home, ".config", "hypr");
		checkRequires(ctx, hypr);
		for (const name of OVERLAYS) {
			const repoText =
				ctx.read(
					path.join(projectRoot, "configs", "omarchy", "haoshoku", name),
				) ?? "";
			checkOverlay(
				ctx,
				name,
				repoText,
				ctx.read(path.join(hypr, "haoshoku", name)),
				whichImpl,
			);
		}
		checkLegacyFiles(ctx);
		checkSwapRegistry(ctx, projectRoot, omarchyPath);
	}
	return { findings: ctx.findings };
}

export function doctorExitCode(findings) {
	return findings.some((finding) => finding.class === "broken") ? 1 : 0;
}

export function formatDoctorReport(findings, { skipped } = {}) {
	if (skipped) return `Omarchy doctor: ${skipped}; nothing to check.`;
	if (findings.length === 0) return "Omarchy doctor: no drift found.";
	const lines = [];
	for (const cls of DOCTOR_CLASSES) {
		const group = findings.filter((finding) => finding.class === cls);
		if (group.length === 0) continue;
		lines.push(`${cls} (${group.length})`);
		for (const { area, message, evidence } of group) {
			lines.push(`  - ${area}: ${message}${evidence ? ` [${evidence}]` : ""}`);
		}
	}
	return lines.join("\n");
}

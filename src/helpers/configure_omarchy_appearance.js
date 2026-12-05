import fs from "node:fs";
import path from "node:path";
import { omarchyEnv, runOmarchy } from "../common/omarchy_command.js";
import {
	checkOmarchyAtLeast,
	checkOmarchyV4,
	probeOmarchyCapabilities,
} from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { log } from "../common/utils.js";

const DEFAULT_MANIFEST_PATH = path.join(
	PROJECT_ROOT,
	"configs",
	"omarchy",
	"appearance.json",
);
const THEME_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;
const BACKGROUND_PATTERN = /^[^/\\\n]+\.(?:jpe?g|png|webp)$/i;

function validIconName(name) {
	return (
		typeof name === "string" &&
		name === name.trim() &&
		/^[a-zA-Z0-9][a-zA-Z0-9._+ -]*$/.test(name)
	);
}

export async function configureGtkIconTheme(
	name,
	{ env = process.env, runCommandImpl = runOmarchy, logImpl = log } = {},
) {
	if (!validIconName(name)) {
		logImpl.warning(
			"Specify an installed GTK icon theme by directory name, e.g. Papirus-Dark.",
		);
		return false;
	}
	const dataHome = env.XDG_DATA_HOME || path.join(env.HOME, ".local", "share");
	const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(
		":",
	);
	const roots = [
		path.join(env.HOME, ".icons"),
		...[dataHome, ...dataDirs]
			.filter((dir) => path.isAbsolute(dir))
			.map((dir) => path.join(dir, "icons")),
	];
	if (
		!roots.some((dir) =>
			fs
				.statSync(path.join(dir, name, "index.theme"), {
					throwIfNoEntry: false,
				})
				?.isFile(),
		)
	) {
		logImpl.warning(
			`GTK icon theme ${name} is missing. Install it in one of: ${roots.join(", ")}.`,
		);
		return false;
	}
	const result = await commandOk(
		runCommandImpl,
		["gsettings", "set", "org.gnome.desktop.interface", "icon-theme", name],
		{ env },
	);
	// dconf can report a failed write on stderr with a successful exit code.
	if (result.exitCode !== 0 || result.stderr?.trim()) {
		logImpl.warning(
			`Could not set GTK icon theme ${name}: ${result.stderr?.trim() || `gsettings exited ${result.exitCode}`}`,
		);
		return false;
	}
	logImpl.success(`Applied GTK icon theme ${name}.`);
	return true;
}

function validateManifest(manifest) {
	if (manifest?.schemaVersion !== 1) return "schemaVersion must be 1";
	if (Object.hasOwn(manifest, "iconTheme")) {
		return "iconTheme is no longer supported; declare an Omarchy iconSet (haoshoku --icon-theme remains the manual GTK override)";
	}
	if (Object.hasOwn(manifest, "iconSet") && !validIconName(manifest.iconSet)) {
		return "iconSet must be an Omarchy icon set name, e.g. Papercraft";
	}
	if (Object.hasOwn(manifest, "style")) {
		return "style is no longer supported; remove it to use the declared theme";
	}
	if (!THEME_NAME_PATTERN.test(manifest?.theme?.name ?? "")) {
		return "theme.name must be a safe lowercase slug";
	}
	let repository;
	try {
		repository = new URL(manifest?.theme?.repository);
	} catch {
		return "theme.repository must be a valid HTTPS URL";
	}
	if (repository.protocol !== "https:") {
		return "theme.repository must be a valid HTTPS URL";
	}
	if (!REVISION_PATTERN.test(manifest?.theme?.revision ?? "")) {
		return "theme.revision must be a full 40-character Git commit";
	}
	const legacyRevisions = manifest?.theme?.legacyRevisions ?? [];
	if (
		!Array.isArray(legacyRevisions) ||
		legacyRevisions.some((revision) => !REVISION_PATTERN.test(revision))
	) {
		return "theme.legacyRevisions must contain only full Git commits";
	}
	if (!BACKGROUND_PATTERN.test(manifest?.background ?? "")) {
		return "background must be an image filename within the theme";
	}
	if (
		typeof manifest?.font !== "string" ||
		manifest.font.trim() !== manifest.font ||
		manifest.font.length === 0 ||
		manifest.font.includes("\n")
	) {
		return "font must be a non-empty single-line family name";
	}
	return null;
}

function normalizedRepository(value) {
	return value
		.trim()
		.replace(/\/+$/, "")
		.replace(/\.git$/, "");
}

function isLocalRepository(value) {
	const repository = value.trim();
	return (
		repository.startsWith("file://") ||
		repository.startsWith("~/") ||
		path.isAbsolute(repository) ||
		repository.startsWith("./") ||
		repository.startsWith("../")
	);
}

/** Omarchy's icon set ID equivalence: case-insensitive, spaces ≡ hyphens. */
function iconSlug(name) {
	return name
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, "-");
}

/**
 * Resolve the declared icon set to Omarchy's listed spelling before any
 * mutation. Returns the listed name, or a refusal status.
 */
async function resolveIconSet(
	iconSet,
	{ runCommandImpl, env, whichImpl, logImpl },
) {
	const capabilities = probeOmarchyCapabilities({ whichImpl, env });
	if (!capabilities.icons) {
		logImpl.warning(
			`Omarchy icon sets need: ${capabilities.missing.icons.join(", ")}.`,
		);
		return { status: "refused" };
	}
	const listed = await commandOk(runCommandImpl, ["omarchy", "icons", "list"], {
		env,
	});
	const match =
		listed.exitCode === 0 &&
		listed.stdout
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line && iconSlug(line) === iconSlug(iconSet));
	if (!match) {
		logImpl.warning(
			`Omarchy icon set ${iconSet} is not available from omarchy icons list.`,
		);
		return { status: "invalid-icon-set" };
	}
	return { name: match };
}

/** Apply the resolved icon set unless Omarchy already reports it current. */
async function applyIconSet(name, { runCommandImpl, env, logImpl }) {
	const current = await commandOk(
		runCommandImpl,
		["omarchy", "icons", "current"],
		{ env },
	);
	if (current.exitCode === 0 && iconSlug(current.stdout) === iconSlug(name)) {
		logImpl.dim(`Omarchy icon set ${name} already active — skipping`);
		return true;
	}
	const result = await commandOk(
		runCommandImpl,
		["omarchy", "icons", "set", name],
		{ env },
	);
	if (result.exitCode !== 0) {
		logImpl.warning(`Appearance command failed: omarchy icons set ${name}`);
		return false;
	}
	return true;
}

async function commandOk(runCommandImpl, argv, options = {}) {
	try {
		return await runCommandImpl(argv, options);
	} catch (error) {
		return {
			exitCode: 127,
			stdout: "",
			stderr: error?.message ?? String(error),
		};
	}
}

/**
 * Reconcile the portable Omarchy appearance manifest. Clean matching checkouts
 * advance to the pinned revision; matching checkouts with local edits are
 * preserved. Explicitly recognized legacy local clones are backed up and
 * replaced transactionally.
 */
export async function configureOmarchyAppearance({
	manifest,
	manifestPath = DEFAULT_MANIFEST_PATH,
	home = process.env.HOME,
	runCommandImpl = runOmarchy,
	logImpl = log,
	env = process.env,
	whichImpl = Bun.which,
	versionResult,
	nowImpl = Date.now,
	renameImpl = fs.renameSync,
} = {}) {
	let appearance;
	try {
		appearance = manifest ?? JSON.parse(fs.readFileSync(manifestPath, "utf8"));
	} catch (error) {
		logImpl.warning(
			`Omarchy appearance manifest could not be read: ${error.message}`,
		);
		return { status: "invalid-manifest", installed: false };
	}
	const validationError = validateManifest(appearance);
	if (validationError) {
		logImpl.warning(`Invalid Omarchy appearance manifest: ${validationError}.`);
		return { status: "invalid-manifest", installed: false };
	}

	const gateOptions = {
		captureCommandImpl: async (_command, options) =>
			await runCommandImpl(["omarchy", "version"], options),
		env,
		logImpl,
		versionResult,
	};
	const gate = appearance.iconSet
		? await checkOmarchyAtLeast({ major: 4, minor: 6, ...gateOptions })
		: await checkOmarchyV4(gateOptions);
	if (!gate.ok) return { status: "refused", installed: false };

	const { name, repository, revision, legacyRevisions = [] } = appearance.theme;
	const commandEnv = { ...env, HOME: home };
	const omarchyCommandEnv = omarchyEnv(commandEnv);
	let iconSet;
	if (appearance.iconSet) {
		const resolved = await resolveIconSet(appearance.iconSet, {
			runCommandImpl,
			env: omarchyCommandEnv,
			whichImpl,
			logImpl,
		});
		if (!resolved.name) return { status: resolved.status, installed: false };
		iconSet = resolved.name;
	}
	const themesPath = path.join(home, ".config", "omarchy", "themes");
	const themePath = path.join(themesPath, name);
	let installed = false;
	let preservedLocalChanges = false;
	let legacyBackupPath;
	let installPinnedTheme = !fs.existsSync(themePath);
	let replaceLegacyTheme = false;

	if (fs.existsSync(themePath)) {
		const remote = await commandOk(
			runCommandImpl,
			["git", "remote", "get-url", "origin"],
			{ cwd: themePath, env: commandEnv },
		);
		if (
			remote.exitCode !== 0 ||
			normalizedRepository(remote.stdout) !== normalizedRepository(repository)
		) {
			if (remote.exitCode !== 0 || !isLocalRepository(remote.stdout)) {
				logImpl.warning(
					`Preserving ${themePath}: it is not the managed ${name} theme checkout.`,
				);
				return { status: "conflict", installed: false, themePath };
			}
			const head = await commandOk(
				runCommandImpl,
				["git", "rev-parse", "HEAD"],
				{ cwd: themePath, env: commandEnv },
			);
			const topLevel = await commandOk(
				runCommandImpl,
				["git", "rev-parse", "--show-toplevel"],
				{ cwd: themePath, env: commandEnv },
			);
			if (
				head.exitCode !== 0 ||
				!legacyRevisions.includes(head.stdout.trim()) ||
				topLevel.exitCode !== 0 ||
				path.resolve(topLevel.stdout.trim()) !== path.resolve(themePath)
			) {
				logImpl.warning(
					`Preserving ${themePath}: it is not the managed ${name} theme checkout.`,
				);
				return { status: "conflict", installed: false, themePath };
			}

			replaceLegacyTheme = true;
			installPinnedTheme = true;
		} else {
			const status = await commandOk(
				runCommandImpl,
				["git", "status", "--porcelain"],
				{ cwd: themePath, env: commandEnv },
			);
			if (status.exitCode !== 0) {
				logImpl.warning(
					`Could not inspect ${name}; preserving it without applying.`,
				);
				return { status: "conflict", installed: false, themePath };
			}
			if (status.stdout.trim()) {
				preservedLocalChanges = true;
				logImpl.warning(
					`Preserving local changes in the ${name} theme; applying the current checkout.`,
				);
			} else {
				const fetched = await commandOk(
					runCommandImpl,
					["git", "fetch", "--prune", "origin"],
					{ cwd: themePath, env: commandEnv },
				);
				const checkedOut =
					fetched.exitCode === 0
						? await commandOk(
								runCommandImpl,
								["git", "checkout", "--detach", revision],
								{ cwd: themePath, env: commandEnv },
							)
						: fetched;
				if (checkedOut.exitCode !== 0) {
					logImpl.warning(
						`Could not update ${name} to ${revision}; preserving the existing checkout.`,
					);
					return { status: "update-failed", installed: false, themePath };
				}
			}
		}
	}

	if (installPinnedTheme) {
		fs.mkdirSync(themesPath, { recursive: true });
		let stagingPath;
		try {
			stagingPath = fs.mkdtempSync(path.join(themesPath, `.haoshoku-${name}-`));
			const cloned = await commandOk(
				runCommandImpl,
				["git", "clone", repository, stagingPath],
				{ env: commandEnv },
			);
			const checkedOut =
				cloned.exitCode === 0
					? await commandOk(
							runCommandImpl,
							["git", "checkout", "--detach", revision],
							{ cwd: stagingPath, env: commandEnv },
						)
					: cloned;
			if (checkedOut.exitCode !== 0) {
				logImpl.warning(
					`Could not install the ${name} theme; no theme was changed.`,
				);
				return { status: "install-failed", installed: false, themePath };
			}

			const stagedBackgroundPath = path.join(
				stagingPath,
				"backgrounds",
				appearance.background,
			);
			if (!fs.existsSync(stagedBackgroundPath)) {
				logImpl.warning(`Theme background is missing: ${stagedBackgroundPath}`);
				return { status: "background-missing", installed: false, themePath };
			}

			if (replaceLegacyTheme) {
				const backupPrefix = `${themePath}.haoshoku-backup-${nowImpl()}`;
				legacyBackupPath = backupPrefix;
				for (let suffix = 1; fs.existsSync(legacyBackupPath); suffix += 1) {
					legacyBackupPath = `${backupPrefix}.${suffix}`;
				}
				renameImpl(themePath, legacyBackupPath);
				logImpl.warning(
					`Backed up the recognized legacy ${name} checkout to ${legacyBackupPath}.`,
				);
			}

			try {
				renameImpl(stagingPath, themePath);
			} catch (error) {
				if (legacyBackupPath && !fs.existsSync(themePath)) {
					renameImpl(legacyBackupPath, themePath);
					legacyBackupPath = undefined;
				}
				logImpl.warning(
					`Could not activate the installed ${name} theme: ${error.message}`,
				);
				return {
					status: "install-failed",
					installed: false,
					themePath,
					legacyBackupPath,
				};
			}
			installed = true;
		} finally {
			if (stagingPath && fs.existsSync(stagingPath)) {
				fs.rmSync(stagingPath, { recursive: true, force: true });
			}
		}
	}

	const backgroundPath = path.join(
		themePath,
		"backgrounds",
		appearance.background,
	);
	if (!fs.existsSync(backgroundPath)) {
		logImpl.warning(`Theme background is missing: ${backgroundPath}`);
		return { status: "background-missing", installed, themePath };
	}

	const themeHyprlandTpl = path.join(themePath, "themed", "hyprland.lua.tpl");
	if (fs.existsSync(themeHyprlandTpl)) {
		const userThemedDir = path.join(home, ".config", "omarchy", "themed");
		fs.mkdirSync(userThemedDir, { recursive: true });
		fs.copyFileSync(
			themeHyprlandTpl,
			path.join(userThemedDir, "hyprland.lua.tpl"),
		);
	}

	const commands = [
		["omarchy", "theme", "set", name],
		["omarchy", "theme", "bg", "set", backgroundPath],
		["omarchy", "font", "set", appearance.font],
	];
	for (const argv of commands) {
		const result = await commandOk(runCommandImpl, argv, {
			env: omarchyEnv(commandEnv),
		});
		if (result.exitCode !== 0) {
			logImpl.warning(`Appearance command failed: ${argv.join(" ")}`);
			return {
				status: "apply-failed",
				installed,
				preservedLocalChanges,
				themePath,
			};
		}
	}
	if (
		iconSet &&
		!(await applyIconSet(iconSet, {
			runCommandImpl,
			env: omarchyCommandEnv,
			logImpl,
		}))
	) {
		return {
			status: "apply-failed",
			installed,
			preservedLocalChanges,
			themePath,
		};
	}
	logImpl.success(
		`Applied Omarchy theme ${name}, background, font${iconSet ? `, and icon set ${iconSet}` : ""}.`,
	);
	return {
		status: "configured",
		installed,
		preservedLocalChanges,
		themePath,
		legacyBackupPath,
	};
}

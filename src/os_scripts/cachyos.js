import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
	isEngineeringWorker,
	promptDeviceType,
} from "../common/device_type.js";
import { omarchyEnv } from "../common/omarchy_command.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { withSpinner } from "../common/ui.js";
import {
	commandExists,
	log,
	promptUser,
	readDeviceType,
	runCommand,
	safeCopyFile,
	startSudoSession,
} from "../common/utils.js";
import { configureArdiaRepo } from "../helpers/configure_ardia_repo.js";
import { configureArdiaSettings } from "../helpers/configure_ardia_settings.js";
import { configureAudio } from "../helpers/configure_audio.js";
import { configureAxstack } from "../helpers/configure_axstack.js";
import { configureBash } from "../helpers/configure_bash.js";
import { configureBraveManagedPolicies } from "../helpers/configure_brave_managed_policies.js";
import {
	configureBraveOriginFlags,
	readHaoshokuConfigText,
} from "../helpers/configure_brave_origin_flags.js";
import { configureChromiumProfiles } from "../helpers/configure_chromium_profiles.js";
import { configureClaude } from "../helpers/configure_claude.js";
import { configureCodex } from "../helpers/configure_codex.js";
import { configureDarkline } from "../helpers/configure_darkline.js";
import { configureFleetSsh } from "../helpers/configure_fleet_ssh.js";
import { installGhStack } from "../helpers/configure_gh_stack.js";
import { configureGhostty } from "../helpers/configure_ghostty.js";
import { configureKdeConnectCommands } from "../helpers/configure_kde_connect.js";
import { configureMimeapps } from "../helpers/configure_mimeapps.js";
import { configureOmarchyAppearance } from "../helpers/configure_omarchy_appearance.js";
import { configureOmarchyBar } from "../helpers/configure_omarchy_bar.js";
import { configureOmarchyDictation } from "../helpers/configure_omarchy_dictation.js";
import { configureOmarchyLauncher } from "../helpers/configure_omarchy_launcher.js";
import { configureOmarchyPlugins } from "../helpers/configure_omarchy_plugins.js";
import { configureOmarchyWorkspaces } from "../helpers/configure_omarchy_workspaces.js";
import { configureOmazed } from "../helpers/configure_omazed.js";
import { configureSplitLockSudoers } from "../helpers/configure_split_lock_sudoers.js";
import { configureTailscaleT3 } from "../helpers/configure_tailscale_t3.js";
import { syncWorktreeCleanup } from "../helpers/configure_worktree_cleanup.js";
import { installUserScripts } from "../helpers/install_user_scripts.js";

// URLs
const RUSTUP_URL = "https://sh.rustup.rs";
const PARU_AUR_URL = "https://aur.archlinux.org/paru.git";
const UV_INSTALL_URL = "https://astral.sh/uv/install.sh";
const FOUNDRY_INSTALL_URL = "https://foundry.paradigm.xyz";
const UOSC_INSTALL_URL =
	"https://raw.githubusercontent.com/tomasklaen/uosc/HEAD/installers/unix.sh";

// --- Constants ---
const HOME = homedir();
const _CARGO_HOME = path.join(HOME, ".cargo");
const PARU_BUILD_DIR = "/tmp/paru";
const FASTFETCH_CONFIG_DIR = path.join(HOME, ".config", "fastfetch");
// Project paths (resolved from script location, works from any cwd)
const COMMON_DIR = path.join(PROJECT_ROOT, "common");
const CONFIGS_DIR = path.join(PROJECT_ROOT, "configs");

const PARU_APPLIST_PATH = path.join(COMMON_DIR, "paru_applist.txt");
const IOBOX_APPLIST_PATH = path.join(COMMON_DIR, "paru_applist_iobox.txt");
const FLATPAK_APPLIST_PATH = path.join(COMMON_DIR, "flatpacks_arch.txt");
const CUSTOM_FASTFETCH_CONFIG_PATH = path.join(
	CONFIGS_DIR,
	"fastfetch",
	"config.jsonc",
);

// --- Helper Functions ---

import {
	getInstalledPackages,
	installArchPackageBatch,
	installGamingPackages,
	installPackagesFromFile,
	omarchyScopedPackages,
	resolveAurHelper,
} from "./cachyos/packages.js";

export {
	getInstalledPackages,
	installArchPackageBatch,
	installGamingPackages,
	normalizeArchPackageNames,
	resolveAurHelper,
	selectArchInstallCommand,
} from "./cachyos/packages.js";

// --- Installation Functions ---

export async function prepareArchPackageManager({
	isOmarchy = false,
	env = process.env,
	runCommandImpl = runCommand,
} = {}) {
	log.info(
		"Refreshing package databases and performing a full system upgrade...",
	);
	const updated = isOmarchy
		? await runCommandImpl("omarchy update -y", {
				check: true,
				env: omarchyEnv(env),
			})
		: await runCommandImpl("sudo -n pacman -Syu --noconfirm");
	if (!updated) {
		log.error(
			"System refresh and full upgrade failed. Aborting Arch setup before package installation.",
		);
		return false;
	}

	log.info(
		"Installing base-devel and git (required for makepkg / AUR builds)...",
	);
	if (
		!(await runCommandImpl(
			"sudo -n pacman -S --needed --noconfirm base-devel git",
		))
	) {
		log.error(
			"base-devel/git installation failed. Aborting Arch setup before AUR package installation.",
		);
		return false;
	}
	return true;
}

export async function ensureRustToolchain({
	commandExistsImpl = commandExists,
	runCommandImpl = runCommand,
	withSpinnerImpl = withSpinner,
} = {}) {
	if (
		(await commandExistsImpl("rustc")) &&
		(await commandExistsImpl("cargo"))
	) {
		log.info("Rust is already installed.");
		return true;
	}

	log.info("Installing Rust via rustup...");
	return Boolean(
		await withSpinnerImpl("Installing Rust", () =>
			runCommandImpl(`curl ${RUSTUP_URL} -sSf | sh -s -- -y`),
		),
	);
}

async function installAurHelper() {
	if (await commandExists("paru")) {
		log.info("Paru is already installed.");
		return;
	}
	log.info("Installing paru...");
	// Remove any leftover build dir from a prior failed run so git clone succeeds.
	fs.rmSync(PARU_BUILD_DIR, { recursive: true, force: true });
	const paruOk = await withSpinner("Installing paru", () =>
		runCommand(
			`git clone ${PARU_AUR_URL} ${PARU_BUILD_DIR} && cd ${PARU_BUILD_DIR} && makepkg -si --noconfirm`,
		),
	);
	if (!paruOk) {
		log.warning(
			"paru installation failed — AUR package installs will be unavailable.",
		);
	}
}

async function ensureAurHelper() {
	const existing = await resolveAurHelper();
	if (existing) {
		log.info(`${existing} is available for AUR packages.`);
		return existing;
	}
	await installAurHelper();
	return await resolveAurHelper();
}

async function installDevTools() {
	if (!(await commandExists("uv"))) {
		log.info("Installing uv...");
		await withSpinner("Installing uv", () =>
			runCommand(`curl -LsSf ${UV_INSTALL_URL} | sh`),
		);
	} else {
		log.info("uv already installed.");
	}

	if (!(await commandExists("foundryup"))) {
		log.info("Installing Foundry...");
		await withSpinner("Installing Foundry", () =>
			runCommand(`curl -L ${FOUNDRY_INSTALL_URL} | bash`),
		);
	} else {
		log.info("Foundry (foundryup) already installed.");
	}
}

async function setupFlatpakRemotes() {
	if (await commandExists("flatpak")) {
		log.info("Setting up Flatpak remotes...");
		await runCommand(
			"flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo",
		);
		await runCommand("flatpak update --user -y");
	} else {
		log.warning("Flatpak not found. Skipping remote setup.");
	}
}

// --- Configuration Functions ---

async function enableServices({
	deviceType,
	promptUserImpl = promptUser,
	commandExistsImpl = commandExists,
	runCommandImpl = runCommand,
} = {}) {
	if (
		!isEngineeringWorker(deviceType) &&
		(await promptUserImpl("Enable Bluetooth?", false))
	) {
		log.info("Enabling Bluetooth service...");
		await runCommandImpl("sudo -n systemctl enable --now bluetooth");
	}

	if (
		(await commandExistsImpl("docker")) &&
		(await promptUserImpl("Enable Docker?", true))
	) {
		log.info("Enabling and starting Docker service...");
		await runCommandImpl("sudo -n systemctl enable --now docker");
		const user = process.env.USER;
		if (user) {
			await runCommandImpl(`sudo -n usermod -aG docker ${user}`);
			log.warning(
				`User ${user} added to docker group. Please log out and back in.`,
			);
		}
	}
}

async function configureFastfetch() {
	if (!(await commandExists("fastfetch"))) {
		log.warning("Fastfetch command not found. Skipping configuration.");
		return;
	}

	log.info("Configuring Fastfetch...");
	fs.mkdirSync(FASTFETCH_CONFIG_DIR, { recursive: true });
	if (fs.existsSync(CUSTOM_FASTFETCH_CONFIG_PATH)) {
		safeCopyFile(
			CUSTOM_FASTFETCH_CONFIG_PATH,
			path.join(FASTFETCH_CONFIG_DIR, "config.jsonc"),
		);
		log.info("Fastfetch user config updated.");
	} else {
		log.warning(
			`Custom Fastfetch config not found at ${CUSTOM_FASTFETCH_CONFIG_PATH}`,
		);
	}
}

export async function installSystemPackages(
	aurHelper,
	isOmarchy,
	{
		deviceType = "pc",
		configureArdiaRepoImpl = configureArdiaRepo,
		installArchPackageBatchImpl = installArchPackageBatch,
		getInstalledPackagesImpl = getInstalledPackages,
		readFileImpl = fs.readFileSync,
		runCommandImpl = runCommand,
		promptUserImpl = promptUser,
		installGamingPackagesImpl = installGamingPackages,
		configureSplitLockSudoersImpl = configureSplitLockSudoers,
	} = {},
) {
	log.info("Preparing for package installation...");
	await configureArdiaRepoImpl({ deviceType, isOmarchy });
	log.info("Installing packages from file lists...");
	const content = readFileImpl(
		isEngineeringWorker(deviceType) ? IOBOX_APPLIST_PATH : PARU_APPLIST_PATH,
		"utf8",
	);
	const requested = content
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"));
	const result = await installArchPackageBatchImpl(
		omarchyScopedPackages(requested, isOmarchy),
		{ aurHelper },
	);
	for (const [label, packages] of [
		["failed", result.failed],
		["missing", result.missing],
		["invalid", result.invalid],
	]) {
		if (packages.length > 0) {
			log.warning(
				`${packages.length} package(s) ${label}:\n  ${packages.join("\n  ")}`,
			);
		}
	}

	const installed = await getInstalledPackagesImpl();
	if (
		!installed.has("ttf-jetbrains-mono-nerd") &&
		!installed.has("ttf-jetbrains-mono-nerd-basic")
	) {
		log.info("Installing JetBrains Mono Nerd Font...");
		await runCommandImpl(
			"sudo -n pacman -S --needed --noconfirm ttf-jetbrains-mono-nerd",
		);
	}

	if (
		!isEngineeringWorker(deviceType) &&
		(await promptUserImpl("Enable gaming configuration?", false))
	) {
		await installGamingPackagesImpl({ aurHelper, isOmarchy });
		await configureSplitLockSudoersImpl({ nonInteractiveSudo: true });
	}
}

async function installFlatpakApps() {
	if (!(await commandExists("flatpak"))) {
		log.info("Installing Flatpak...");
		await runCommand("sudo -n pacman -S flatpak --noconfirm");
	}
	await setupFlatpakRemotes();
	await installPackagesFromFile(
		FLATPAK_APPLIST_PATH,
		"flatpak install --user -y flathub",
	);
}

export async function configureBrowserIntegration({
	deviceType = "pc",
	configureChromiumProfilesImpl = configureChromiumProfiles,
	configureDarklineImpl = configureDarkline,
	configureMimeappsImpl = configureMimeapps,
	installUserScriptsImpl = installUserScripts,
	configureArdiaSettingsImpl = configureArdiaSettings,
	commandExistsImpl = commandExists,
} = {}) {
	// Brave Flux profiles stay desktop-only; Ardia routing runs on every host.
	if (!isEngineeringWorker(deviceType)) await configureChromiumProfilesImpl();
	await installUserScriptsImpl();
	// Workers have no Flux fallback guarantee. Without a runnable browser,
	// haoshoku-browser would exit 127, so keep the existing default instead.
	const keepBrowserDefault =
		isEngineeringWorker(deviceType) &&
		!(await commandExistsImpl("ardia")) &&
		!(await commandExistsImpl("brave-origin"));
	if (keepBrowserDefault) {
		log.warning(
			"Neither ardia nor brave-origin is runnable; kept the existing browser default. Retry: haoshoku --ardia",
		);
	}
	let darklineInstalled = false;
	try {
		const result = await configureDarklineImpl();
		darklineInstalled = result.ok;
		if (!result.ok) throw new Error(result.reason);
	} catch (error) {
		log.warning(
			`Darkline installation failed (${error?.message ?? error}). Retry: haoshoku --darkline`,
		);
	}
	if (keepBrowserDefault) {
		if (darklineInstalled) await configureMimeappsImpl({ pdfOnly: true });
		return;
	}
	await configureMimeappsImpl();
	try {
		await configureArdiaSettingsImpl();
	} catch (err) {
		log.warning(
			`Ardia link setting failed (${err?.message ?? err}). Retry: haoshoku --mimeapps`,
		);
	}
}

export async function configureUserApps({
	syncWorktreeCleanupImpl = syncWorktreeCleanup,
	isOmarchy = false,
	deviceType = "pc",
	commandExistsImpl = commandExists,
	promptUserImpl = promptUser,
	configureGitImpl,
	configureBrowserIntegrationImpl = configureBrowserIntegration,
	configureAudioImpl = configureAudio,
	configureBashImpl = configureBash,
	configureFastfetchImpl = configureFastfetch,
	configureGhosttyImpl = configureGhostty,
	runCommandImpl = runCommand,
	enableServicesImpl = enableServices,
	configureClaudeImpl = configureClaude,
	installGhStackImpl = installGhStack,
	configureCodexImpl = configureCodex,
	configureAxstackImpl = configureAxstack,
} = {}) {
	if (!isOmarchy && (await promptUserImpl("Configure git?", true))) {
		const configureGit =
			configureGitImpl ??
			(await import("../helpers/configure_git.js")).configureGit;
		await configureGit();
	}

	await configureBrowserIntegrationImpl({ deviceType });
	try {
		if (!isEngineeringWorker(deviceType)) await configureAudioImpl();
	} catch (err) {
		log.warning(
			`Audio config sync failed (${err?.message ?? err}) — continuing with remaining app setup.`,
		);
	}

	configureBashImpl();
	await configureFastfetchImpl();
	await configureGhosttyImpl();

	if (!isEngineeringWorker(deviceType)) {
		log.info("Installing uosc for MPV...");
		await runCommandImpl(`curl -fsSL ${UOSC_INSTALL_URL} | bash`);
	}

	await enableServicesImpl({
		deviceType,
		promptUserImpl,
		commandExistsImpl,
		runCommandImpl,
	});
	const claudeResult = await configureClaudeImpl();
	if (claudeResult?.ok === false) {
		log.warning(
			`Claude CLI installation failed: ${claudeResult.reason} — continuing with remaining setup.`,
		);
	}
	try {
		await installGhStackImpl();
	} catch (err) {
		log.warning(
			`GitHub gh-stack extension installation failed (${err?.message ?? err}) — continuing with remaining app setup.`,
		);
	}
	try {
		await syncWorktreeCleanupImpl();
	} catch (err) {
		log.warning(
			`Disk cleanup setup failed (${err?.message ?? err}). Retry: haoshoku --worktree-cleanup`,
		);
	}
	let codexResult;
	try {
		codexResult = await configureCodexImpl();
	} catch (err) {
		log.warning(
			`Codex CLI installation failed (${err?.message ?? err}) — continuing with remaining app setup.`,
		);
	}
	if (codexResult?.ok === false) {
		log.warning(
			`Codex CLI installation failed: ${codexResult.reason} — continuing with remaining setup.`,
		);
	}
	let axstackResult = { ok: false };
	try {
		axstackResult = await configureAxstackImpl();
	} catch (error) {
		log.warning(`Axstack setup failed (${error?.message ?? error}).`);
	}
	if (!axstackResult.ok) {
		log.warning(
			"Axstack setup was not completed — continuing. Retry with: haoshoku --axstack",
		);
	}
	return { claude: claudeResult, codex: codexResult };
}

export async function runCachyOSSetup({
	prepareArchPackageManagerImpl = prepareArchPackageManager,
	ensureRustToolchainImpl = ensureRustToolchain,
	ensureAurHelperImpl = ensureAurHelper,
	installDevToolsImpl = installDevTools,
	commandExistsImpl = commandExists,
	installSystemPackagesImpl = installSystemPackages,
	installFlatpakAppsImpl = installFlatpakApps,
	configureUserAppsImpl = configureUserApps,
	configureTailscaleT3Impl = configureTailscaleT3,
	configureFleetSshImpl = configureFleetSsh,
	promptDeviceTypeImpl = promptDeviceType,
	readDeviceTypeImpl = readDeviceType,
	configureBraveManagedPoliciesImpl = configureBraveManagedPolicies,
	configureBraveOriginFlagsImpl = configureBraveOriginFlags,
	configureOmarchyWorkspacesImpl = configureOmarchyWorkspaces,
	configureOmarchyPluginsImpl = configureOmarchyPlugins,
	configureOmarchyDictationImpl = configureOmarchyDictation,
	configureOmarchyLauncherImpl = configureOmarchyLauncher,
	configureKdeConnectCommandsImpl = configureKdeConnectCommands,
	configureOmarchyBarImpl = configureOmarchyBar,
	configureOmazedImpl = configureOmazed,
	configureOmarchyAppearanceImpl = configureOmarchyAppearance,
	startSudoSessionImpl = startSudoSession,
} = {}) {
	const configureBraveManagedPolicies = configureBraveManagedPoliciesImpl;
	const configureBraveOriginFlags = configureBraveOriginFlagsImpl;
	const configureOmarchyWorkspaces = configureOmarchyWorkspacesImpl;
	const configureOmarchyPlugins = configureOmarchyPluginsImpl;
	const configureOmarchyDictation = configureOmarchyDictationImpl;
	const configureKdeConnectCommands = configureKdeConnectCommandsImpl;
	const configureOmarchyBar = configureOmarchyBarImpl;
	const configureOmazed = configureOmazedImpl;
	const configureOmarchyAppearance = configureOmarchyAppearanceImpl;

	// Device-type persistence repairs a malformed ~/.haoshoku.json; snapshot it
	// first so the Brave Origin flags step still refuses to override from it.
	const haoshokuConfigText = readHaoshokuConfigText(HOME);
	await promptDeviceTypeImpl();
	const deviceType = readDeviceTypeImpl(HOME);
	const isWorker = isEngineeringWorker(deviceType);
	const stopSudoSession = await startSudoSessionImpl();
	if (!stopSudoSession) {
		log.error("Sudo authentication failed. Aborting Arch setup.");
		return false;
	}

	try {
		const isOmarchy = await commandExistsImpl("omarchy");
		if (!(await prepareArchPackageManagerImpl({ isOmarchy }))) return false;
		await ensureRustToolchainImpl();
		const aurHelper = await ensureAurHelperImpl();
		await installDevToolsImpl();

		await installSystemPackagesImpl(aurHelper, isOmarchy, { deviceType });
		if (!isWorker) await installFlatpakAppsImpl();
		const userAppsResult = await configureUserAppsImpl({
			isOmarchy,
			deviceType,
		});

		try {
			if (!(await configureTailscaleT3Impl({ deviceType }))) {
				if (isWorker) {
					log.error(
						`Tailscale/T3 setup failed. Aborting ${deviceType} setup. Retry: haoshoku --tailscale-t3`,
					);
					return false;
				}
				log.error(
					"Tailscale/T3 setup incomplete — continuing. Retry: haoshoku --tailscale-t3",
				);
			}
		} catch (err) {
			if (isWorker) {
				log.error(
					`Tailscale/T3 setup failed (${err?.message ?? err}). Aborting ${deviceType} setup. Retry: haoshoku --tailscale-t3`,
				);
				return false;
			}
			log.error(
				`Tailscale/T3 configuration failed (${err?.message ?? err}) — continuing. Retry: haoshoku --tailscale-t3`,
			);
		}
		try {
			if (
				!(await configureFleetSshImpl({ deviceType, throwOnFailure: true }))
			) {
				throw new Error("Fleet SSH setup incomplete");
			}
		} catch (err) {
			const message = `Fleet SSH setup failed (${err?.message ?? err}). Retry: haoshoku --fleet-ssh`;
			if (isWorker) {
				log.error(`${message}. Aborting ${deviceType} setup.`);
				return false;
			}
			log.warning(`${message} — continuing setup.`);
		}
		try {
			await configureOmarchyDictation({ deviceType });
		} catch (err) {
			log.warning(
				`Dictation setup failed (${err?.message ?? err}) — continuing setup.`,
			);
		}
		let barOutcome = null;
		if (isOmarchy && !isWorker) {
			try {
				await configureBraveManagedPolicies({ nonInteractiveSudo: true });
			} catch (err) {
				log.warning(
					`Brave managed-policy configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
			try {
				await configureBraveOriginFlags({ configText: haoshokuConfigText });
			} catch (err) {
				log.warning(
					`Brave Origin flags configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
			try {
				await configureOmarchyWorkspaces();
			} catch (err) {
				log.warning(
					`Omarchy workspace configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
			try {
				await configureOmarchyPlugins();
			} catch (err) {
				log.warning(
					`Omarchy plugin configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
			try {
				await configureKdeConnectCommands();
			} catch (err) {
				log.warning(
					`KDE Connect command configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
			try {
				barOutcome = await configureOmarchyBar();
			} catch (err) {
				log.warning(
					`Omarchy bar configuration failed (${err?.message ?? err}) — continuing with remaining Omarchy setup.`,
				);
			}
		}
		if (isOmarchy) await configureOmazed();
		if (isOmarchy) {
			try {
				await configureOmarchyAppearance();
			} catch (err) {
				log.warning(
					`Omarchy appearance configuration failed (${err?.message ?? err}) — continuing with remaining setup.`,
				);
			}
		}

		if (isOmarchy && !isWorker) {
			await configureOmarchyLauncherImpl({ deviceType });
		}

		const cliFailures = [
			["Claude", userAppsResult?.claude],
			["Codex", userAppsResult?.codex],
		]
			.filter(([, result]) => result?.ok === false)
			.map(([name, result]) => `${name} (${result.reason})`);
		if (cliFailures.length > 0) {
			log.warning(
				`Arch setup finished with developer CLI warnings: ${cliFailures.join("; ")}.`,
			);
		}
		if (barOutcome?.status === "refused") {
			const state = barOutcome.partial ? "partially applied" : "not applied";
			const detail =
				[
					...(barOutcome.unconverged ?? []),
					...(barOutcome.missingPlugins ?? []).map(
						(id) => `${id} not installed`,
					),
					...(barOutcome.blockedSettings ?? []).map(
						(setting) => `${setting} needs an object bar entry`,
					),
				].join(", ") || barOutcome.message;
			log.warning(
				`Arch setup finished with Omarchy bar ${state}: ${detail ?? "see warnings above"}. Re-run haoshoku --omarchy-bar in a graphical session.`,
			);
		}
		log.success(
			"Arch setup finished. Please restart your terminal or log out.",
		);
		return true;
	} finally {
		stopSudoSession();
	}
}

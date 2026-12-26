import { createHash } from "node:crypto";
import fs from "node:fs";
import { arch, homedir, hostname } from "node:os";
import path from "node:path";
import { isEngineeringWorker } from "../common/device_type.js";
import { loadFleet, lookupHost } from "../common/fleet.js";
import { runOmarchy } from "../common/omarchy_command.js";
import { checkOmarchyAtLeast } from "../common/omarchy_version.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { log, readDeviceType, safeCopyFile } from "../common/utils.js";

const VERSION = "0.31.2";
const APPIMAGE_URL = `https://github.com/vicinaehq/vicinae/releases/download/v${VERSION}/Vicinae-x86_64.AppImage`;
const APPIMAGE_SHA256 =
	"187de8fa655a67d989ed9076df41a99306cb644ebcbdfdd90f0eefd6d0232b51";
const UNIT = "vicinae.service";
const LAUNCHER_REQUIRE = 'require("hypr.haoshoku.launcher")';
const WEB_SHORTCUTS = [
	["linear", "Linear", "https://linear.app/"],
	["teams", "Teams", "https://teams.microsoft.com/"],
	["outlook", "Work Outlook", "https://outlook.office.com/mail/"],
	["github", "GitHub", "https://github.com/"],
	["defi-github", "Defi GitHub", "https://github.com/defi-com"],
	["haoshoku", "Haoshoku", "https://github.com/axatbhardwaj/Haoshoku"],
];

function existing(file) {
	return fs.lstatSync(file, { throwIfNoEntry: false });
}

function installFile(file, content, mode = 0o644) {
	const current = existing(file);
	if (current) {
		if (
			current.isFile() &&
			fs.readFileSync(file).equals(Buffer.from(content))
		) {
			if (mode & 0o111) fs.accessSync(file, fs.constants.X_OK);
			return;
		}
		throw new Error(`Keeping existing file at ${file}`);
	}
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temporary = fs.mkdtempSync(path.join(path.dirname(file), ".vicinae-"));
	try {
		const copy = path.join(temporary, "file");
		fs.writeFileSync(copy, content, { mode });
		fs.linkSync(copy, file);
	} finally {
		fs.rmSync(temporary, { recursive: true, force: true });
	}
}

function verifyPrivacySettings(file) {
	if (!existing(file)?.isFile()) {
		throw new Error(`Expected a regular settings file at ${file}`);
	}
	const settings = Bun.JSONC.parse(fs.readFileSync(file, "utf8"));
	const files = settings?.providers?.files?.preferences;
	if (
		settings?.telemetry?.system_info !== false ||
		settings.input_server?.enabled !== false ||
		settings.providers?.clipboard?.preferences?.monitoring !== false ||
		files?.autoIndexing !== false ||
		!Array.isArray(files.indexingPaths) ||
		files.indexingPaths.length !== 0 ||
		settings.global_shortcuts?.toggle !== "" ||
		settings.favicon_service !== "none"
	) {
		throw new Error(
			`Keeping existing settings at ${file}. Apply the launcher privacy settings there before enabling the service.`,
		);
	}
}

function appEntry(name, exec, icon) {
	return `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec}\nIcon=${icon}\nCategories=Utility;\n`;
}

function installShortcuts(data) {
	const add = (id, name, exec, icon) => {
		const file = path.join(
			data,
			"applications",
			`haoshoku-vicinae-${id}.desktop`,
		);
		if (!existing(file)) installFile(file, appEntry(name, exec, icon));
	};
	for (const [id, name, url] of WEB_SHORTCUTS) {
		add(id, name, `xdg-open ${url}`, "web-browser");
	}
	for (const { hostname } of loadFleet().hosts) {
		add(
			`ssh-${hostname}`,
			`SSH ${hostname}`,
			`xdg-terminal-exec ssh ${hostname}`,
			"utilities-terminal",
		);
	}
}

function copyBundle(source, target) {
	for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
		const from = path.join(source, entry.name);
		const to = path.join(target, entry.name);
		if (entry.isDirectory()) copyBundle(from, to);
		else if (entry.isFile()) installFile(to, fs.readFileSync(from));
		else
			throw new Error(
				`Vicinae bundle entry is neither a file nor a directory: ${from}`,
			);
	}
}

function verifyExtensionBundle(source) {
	if (!existing(source)?.isDirectory()) {
		throw new Error("The built Ardia extension bundle is missing.");
	}
	const manifest = path.join(source, "package.json");
	if (!existing(manifest)?.isFile()) {
		throw new Error("The Ardia extension needs its built package.json.");
	}
	const commands = JSON.parse(fs.readFileSync(manifest, "utf8"))?.commands;
	if (!Array.isArray(commands) || commands.length === 0) {
		throw new Error("The Ardia extension manifest needs at least one command.");
	}
	for (const command of commands) {
		const name = command?.name;
		if (typeof name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
			throw new Error(
				"The Ardia extension manifest has an invalid command name.",
			);
		}
		if (!existing(path.join(source, `${name}.js`))?.isFile()) {
			throw new Error(`The Ardia extension entry point ${name}.js is missing.`);
		}
	}
}

function stageExtension(source, extensions) {
	const target = path.join(extensions, "haoshoku-ardia");
	fs.mkdirSync(extensions, { recursive: true });
	if (existing(target)) {
		// Treat any changed or additional entry as a user-owned bundle.
		const expected = fs.readdirSync(source, { recursive: true }).sort();
		const actual = existing(target).isDirectory()
			? fs.readdirSync(target, { recursive: true }).sort()
			: [];
		if (
			JSON.stringify(actual) !== JSON.stringify(expected) ||
			expected.some((entry) => {
				const from = path.join(source, entry);
				const to = path.join(target, entry);
				return existing(from).isDirectory()
					? !existing(to).isDirectory()
					: !existing(from).isFile() ||
							!existing(to).isFile() ||
							!fs.readFileSync(from).equals(fs.readFileSync(to));
			})
		)
			throw new Error(`Keeping existing extension at ${target}`);
		return;
	}

	// Keep the bundle outside the registry until the entire tree is ready.
	const temporary = fs.mkdtempSync(
		path.join(path.dirname(extensions), ".ardia-"),
	);
	try {
		copyBundle(source, temporary);
		fs.renameSync(temporary, target);
	} finally {
		fs.rmSync(temporary, { recursive: true, force: true });
	}
}

async function hashFile(file) {
	const hash = createHash("sha256");
	for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

async function installAppImage({ release, executable, assetDigest, checked }) {
	const verified = path.join(release, ".appimage-sha256");
	if (!existing(release)) {
		fs.mkdirSync(path.dirname(release), { recursive: true });
		const temporary = fs.mkdtempSync(
			path.join(path.dirname(release), ".extract-"),
		);
		try {
			const image = path.join(temporary, "vicinae.AppImage");
			await checked([
				"curl",
				"--fail",
				"--silent",
				"--show-error",
				"--location",
				"--proto",
				"=https",
				"--proto-redir",
				"=https",
				"--max-time",
				"180",
				"--output",
				image,
				APPIMAGE_URL,
			]);
			if ((await hashFile(image)) !== assetDigest) {
				throw new Error("Vicinae AppImage checksum mismatch.");
			}
			fs.chmodSync(image, 0o700);
			await checked([image, "--appimage-extract"], { cwd: temporary });
			const extracted = path.join(temporary, "squashfs-root");
			const candidate = path.join(extracted, "usr", "bin", "vicinae");
			if (!existing(candidate)?.isFile()) {
				throw new Error("AppImage is missing its usr/bin/vicinae binary.");
			}
			fs.accessSync(candidate, fs.constants.X_OK);
			const version = await checked([candidate, "version"]);
			if (!version.stdout.includes(VERSION))
				throw new Error("Unexpected Vicinae version.");
			fs.writeFileSync(
				path.join(extracted, path.basename(verified)),
				`${assetDigest}\n`,
				{
					flag: "wx",
				},
			);
			fs.renameSync(extracted, release);
		} finally {
			fs.rmSync(temporary, { recursive: true, force: true });
		}
	}
	if (
		!existing(release)?.isDirectory() ||
		!existing(verified)?.isFile() ||
		fs.readFileSync(verified, "utf8") !== `${assetDigest}\n` ||
		!existing(executable)?.isFile()
	) {
		throw new Error(`Keeping existing launcher release at ${release}`);
	}
	fs.accessSync(executable, fs.constants.X_OK);
}

function installRequire(main) {
	const current = fs.readFileSync(main, "utf8");
	if (current.split(/\r?\n/).some((line) => line.trim() === LAUNCHER_REQUIRE))
		return;
	const newline = current.includes("\r\n") ? "\r\n" : "\n";
	const separator = current.endsWith("\n") ? "" : newline;
	const temporary = fs.mkdtempSync(path.join(path.dirname(main), ".vicinae-"));
	try {
		const source = path.join(temporary, "hyprland.lua");
		fs.writeFileSync(
			source,
			`${current}${separator}${LAUNCHER_REQUIRE}${newline}`,
		);
		safeCopyFile(source, main, {
			atomic: true,
			beforeReplace: () => {
				if (
					!existing(main)?.isFile() ||
					fs.readFileSync(main, "utf8") !== current
				) {
					throw new Error(`Hyprland config changed during setup: ${main}`);
				}
			},
		});
	} finally {
		fs.rmSync(temporary, { recursive: true, force: true });
	}
}

function xdgPath(value, fallback) {
	return value && path.isAbsolute(value) ? value : fallback;
}

export async function configureOmarchyLauncher({
	home = homedir(),
	deviceType = readDeviceType(home),
	machine = hostname(),
	architecture = arch(),
	projectRoot = PROJECT_ROOT,
	env = process.env,
	runCommandImpl = runOmarchy,
	logImpl = log,
	assetDigest = APPIMAGE_SHA256,
} = {}) {
	const refuse = (message) => {
		logImpl.warning(message);
		return { status: "refused", message };
	};
	if (
		isEngineeringWorker(deviceType) ||
		isEngineeringWorker(lookupHost(machine)?.deviceType) ||
		architecture !== "x64"
	)
		return { status: "skipped" };

	const omarchyConfig = path.join(home, ".config", "omarchy");
	const hypr = path.join(home, ".config", "hypr");
	const main = path.join(hypr, "hyprland.lua");

	const config = xdgPath(env.XDG_CONFIG_HOME, path.join(home, ".config"));
	const data = xdgPath(env.XDG_DATA_HOME, path.join(home, ".local", "share"));
	const bin = path.join(home, ".local", "bin");
	const release = path.join(home, ".local", "lib", "haoshoku-vicinae", VERSION);
	const executable = path.join(release, "usr", "bin", "vicinae");
	const link = path.join(bin, "vicinae");
	const unit = path.join(config, "systemd", "user", UNIT);
	const settings = path.join(config, "vicinae", "settings.json");
	const configs = path.join(projectRoot, "configs");
	const bundle = path.join(configs, "vicinae");
	const omarchy = path.join(configs, "omarchy");
	const sessionEnv = {
		...env,
		HOME: home,
		XDG_CONFIG_HOME: config,
		XDG_DATA_HOME: data,
	};
	const run = (argv, options) =>
		runCommandImpl(argv, { env: sessionEnv, ...options });
	const checked = async (argv, options) => {
		const result = await run(argv, options);
		if (result.exitCode !== 0) {
			throw new Error(
				`${argv.slice(0, 4).join(" ")} failed: ${result.stderr?.trim() || result.exitCode}`,
			);
		}
		return result;
	};
	const ctl = (verb, ...args) => ["systemctl", "--user", verb, ...args];

	try {
		if (!existing(main)?.isFile()) return { status: "skipped" };
		const version = await checkOmarchyAtLeast({
			major: 4,
			minor: 6,
			env: sessionEnv,
			logImpl,
			captureCommandImpl: async (_command, options) =>
				await runCommandImpl(["omarchy", "version"], options),
		});
		if (!version.ok) return version;

		const extension = path.join(bundle, "ardia");
		verifyExtensionBundle(extension);
		await checked(ctl("is-active", "graphical-session.target"));
		const manager = await checked(ctl("show-environment", "--output=json"));
		const managerEnv = JSON.parse(manager.stdout);
		if (
			managerEnv.HOME !== home ||
			!managerEnv.WAYLAND_DISPLAY ||
			xdgPath(managerEnv.XDG_CONFIG_HOME, path.join(home, ".config")) !==
				config ||
			xdgPath(managerEnv.XDG_DATA_HOME, path.join(home, ".local", "share")) !==
				data
		) {
			return refuse(
				"Vicinae setup needs the Wayland session and XDG paths from the systemd user manager.",
			);
		}
		const loaded = await checked(
			ctl("show", "-p", "FragmentPath", "-p", "DropInPaths", UNIT),
		);
		const unitProperties = Object.fromEntries(
			loaded.stdout
				.trim()
				.split("\n")
				.map((line) => [
					line.slice(0, line.indexOf("=")),
					line.slice(line.indexOf("=") + 1),
				]),
		);
		if (unitProperties.FragmentPath && unitProperties.FragmentPath !== unit) {
			return refuse(
				`Keeping existing Vicinae unit at ${unitProperties.FragmentPath}`,
			);
		}
		if (unitProperties.DropInPaths) {
			return refuse(
				`Keeping existing Vicinae unit overrides at ${unitProperties.DropInPaths}`,
			);
		}
		if (
			existing(link) &&
			(!existing(link).isSymbolicLink() || fs.readlinkSync(link) !== executable)
		) {
			return refuse(`Keeping existing launcher at ${link}`);
		}
		if (existing(settings)) verifyPrivacySettings(settings);

		// Stage all service inputs before the first start. Keep edited settings
		// and user-created files in place and stop on conflicting managed paths.
		await installAppImage({ release, executable, assetDigest, checked });
		const active = await run(ctl("is-active", UNIT));
		if (
			active.exitCode !== 0 &&
			(await run(["timeout", "2", executable, "ping"])).exitCode === 0
		) {
			return refuse("Vicinae is already running outside the managed service.");
		}
		const read = (root, file) => fs.readFileSync(path.join(root, file));
		if (!existing(settings))
			installFile(settings, read(bundle, "settings.json"), 0o600);
		verifyPrivacySettings(settings);

		const template = "haoshoku-vicinae.toml.tpl";
		const hook = "haoshoku-vicinae-theme";
		const hookDirectory = path.join("hooks", "theme-set.d");
		const deployedHook = path.join(omarchyConfig, hookDirectory, hook);
		installFile(
			path.join(omarchyConfig, "themed", template),
			read(omarchy, path.join("themed", template)),
		);
		installFile(
			deployedHook,
			read(omarchy, path.join(hookDirectory, hook)),
			0o755,
		);
		await checked(["bash", deployedHook, "--initial"]);

		stageExtension(extension, path.join(data, "vicinae", "extensions"));
		installShortcuts(data);
		installFile(
			path.join(bin, "haoshoku-vicinae-toggle"),
			read(bundle, "haoshoku-vicinae-toggle"),
			0o755,
		);
		installFile(unit, read(bundle, UNIT));
		if (!existing(link)) fs.symlinkSync(executable, link);

		await checked(ctl("daemon-reload"));
		await checked(ctl("enable", "--now", UNIT));
		for (let attempt = 0; attempt < 20; attempt++) {
			if ((await run(["timeout", "1", link, "ping"])).exitCode === 0) break;
			if (attempt === 19)
				throw new Error("The Vicinae service did not answer ping.");
			await Bun.sleep(200);
		}

		installFile(
			path.join(hypr, "haoshoku", "launcher.lua"),
			read(omarchy, "haoshoku/launcher.lua"),
		);
		installRequire(main);
		logImpl.success(
			"Vicinae is ready. Hyprland applies the launcher shortcuts when it reloads.",
		);
		return { status: "applied" };
	} catch (error) {
		return refuse(`Vicinae setup incomplete: ${error.message}`);
	}
}

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { PROJECT_ROOT } from "../common/paths.js";
import { log } from "../common/utils.js";

function parseConfig(text) {
	try {
		const value = JSON.parse(text);
		return value !== null && typeof value === "object" && !Array.isArray(value)
			? value
			: null;
	} catch {
		return null;
	}
}

function writeAtomically(fsImpl, file, contents, existing) {
	const temporary = `${file}.${randomUUID()}.tmp`;
	try {
		fsImpl.writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
		if (existing) fsImpl.chmodSync(temporary, existing.mode & 0o777);
		fsImpl.renameSync(temporary, file);
	} catch (error) {
		if (error.code !== "EEXIST") {
			try {
				fsImpl.rmSync(temporary, { force: true });
			} catch {
				// Preserve the original write error.
			}
		}
		throw error;
	}
}

export function configureArdiaTheme({
	home = homedir(),
	env = process.env,
	projectRoot = PROJECT_ROOT,
	fsImpl = fs,
	logImpl = log,
} = {}) {
	const root = path.isAbsolute(env.XDG_CONFIG_HOME ?? "")
		? env.XDG_CONFIG_HOME
		: path.join(home, ".config");
	const ardia = path.join(root, "ardia");
	const dir = path.join(ardia, "config");
	const themes = path.join(dir, "themes");
	for (const ancestor of [ardia, dir, themes]) {
		const stat = fsImpl.lstatSync(ancestor, { throwIfNoEntry: false });
		if (stat && !stat.isDirectory()) {
			logImpl.warning(
				`Skipping Ardia theme because ${ancestor} is a symlink or not a directory.`,
			);
			return { ok: false, reason: "unsafe-target" };
		}
	}

	const configPath = path.join(dir, "config.json");
	const themePath = path.join(themes, "aurora.json");
	const configStat = fsImpl.lstatSync(configPath, { throwIfNoEntry: false });
	const themeStat = fsImpl.lstatSync(themePath, { throwIfNoEntry: false });
	for (const [file, stat] of [
		[configPath, configStat],
		[themePath, themeStat],
	]) {
		if (stat && !stat.isFile()) {
			logImpl.warning(
				`Skipping Ardia theme because ${file} is a symlink or special file.`,
			);
			return { ok: false, reason: "unsafe-target" };
		}
	}

	const config = configStat
		? parseConfig(fsImpl.readFileSync(configPath, "utf8"))
		: {};
	if (!config) {
		logImpl.warning(
			`Expected a JSON object in ${configPath}. Leaving Ardia files unchanged.`,
		);
		return { ok: false, reason: "invalid-config-json" };
	}

	const source = path.join(projectRoot, "configs/ardia/themes/aurora.json");
	const theme = fsImpl.readFileSync(source, "utf8");
	const themeChanged =
		!themeStat || fsImpl.readFileSync(themePath, "utf8") !== theme;
	const configChanged = config.theme !== "aurora";
	if (themeChanged) {
		fsImpl.mkdirSync(themes, { recursive: true, mode: 0o700 });
		writeAtomically(fsImpl, themePath, theme, themeStat);
	}
	if (configChanged) {
		config.theme = "aurora";
		writeAtomically(
			fsImpl,
			configPath,
			`${JSON.stringify(config, null, 2)}\n`,
			configStat,
		);
	}
	return {
		ok: true,
		configPath,
		themePath,
		changed: themeChanged || configChanged,
	};
}

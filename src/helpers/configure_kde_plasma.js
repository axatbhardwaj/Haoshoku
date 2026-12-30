import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { log, runCommand } from "../common/utils.js";

const APP_SHORTCUTS = [
	["brave-flux", "Brave Flux", "haoshoku-chromium-flux %U", "Meta+B"],
	["terminal", "Terminal", "ghostty", "Meta+T"],
	["files", "Files", "dolphin", "Meta+E"],
	["editor", "Editor", "zeditor", "Meta+C"],
	["1password", "1Password", "1password", "Meta+O"],
	["music", "Spotify", "spotify", "Meta+M"],
	["microphone", "Toggle microphone", "mic-toggle", "Meta+Shift+M"],
];

const RETIRED_OWNED_LAUNCHERS = new Map([
	[
		"haoshoku-claude.desktop",
		[
			"[Desktop Entry]",
			"Type=Application",
			"Name=Haoshoku Claude",
			"Exec=claude-desktop",
			"X-KDE-Shortcuts=Meta+I",
			"NoDisplay=true",
			"",
		].join("\n"),
	],
]);

function hasPlainDirectoryPath(home, dir) {
	let parent = home;
	for (const segment of path.relative(home, dir).split(path.sep)) {
		parent = path.join(parent, segment);
		if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory())
			return false;
	}
	return true;
}

function pruneOwnedLauncher(home, applications, name, expectedContent) {
	if (!hasPlainDirectoryPath(home, applications)) return;
	const target = path.join(applications, name);
	const info = fs.lstatSync(target, { throwIfNoEntry: false });
	if (!info?.isFile()) return;
	let content;
	try {
		content = fs.readFileSync(target, {
			encoding: "utf8",
			flag:
				fs.constants.O_RDONLY |
				fs.constants.O_NOFOLLOW |
				fs.constants.O_NONBLOCK,
		});
	} catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ELOOP") return;
		throw error;
	}
	if (content.replace(/\r\n/g, "\n") !== expectedContent) return;
	const current = fs.lstatSync(target, { throwIfNoEntry: false });
	if (
		!current?.isFile() ||
		current.dev !== info.dev ||
		current.ino !== info.ino
	)
		return;
	try {
		fs.unlinkSync(target);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
	}
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function persistKdeActivitiesOptIn(home, enabled) {
	const stateFile = path.join(home, ".haoshoku.json");
	let state = {};
	if (fs.existsSync(stateFile)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
			if (!isPlainObject(parsed)) throw new TypeError("expected a JSON object");
			state = parsed;
		} catch (err) {
			log.warning(
				`Malformed ~/.haoshoku.json at ${stateFile}; replacing it while updating KDE Activities (${err?.message ?? err})`,
			);
		}
	}
	state.kdeActivities = enabled;
	fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
}

function firstCapture(file) {
	if (!fs.existsSync(file)) return;
	const backup = `${file}.haoshoku-first-capture`;
	try {
		fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
	} catch (err) {
		if (err?.code !== "EEXIST") throw err;
	}
}

function parseIni(content) {
	const sections = new Map();
	let current = "";
	sections.set(current, []);
	for (const line of content.split("\n")) {
		const match = line.match(/^\[([^\]]+)\]$/);
		if (match) {
			current = match[1];
			if (!sections.has(current)) sections.set(current, []);
		} else {
			sections.get(current).push(line);
		}
	}
	return sections;
}

function setIniValues(file, updates) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const original = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
	const sections = parseIni(original);
	for (const [section, values] of Object.entries(updates)) {
		if (!sections.has(section)) sections.set(section, []);
		const lines = sections.get(section);
		for (const [key, value] of Object.entries(values)) {
			const prefix = `${key}=`;
			const index = lines.findIndex((line) => line.startsWith(prefix));
			const next = `${prefix}${value}`;
			if (index === -1) lines.push(next);
			else lines[index] = next;
		}
	}

	const rendered = [...sections.entries()]
		.flatMap(([section, lines], index) => {
			const heading = section ? [`[${section}]`] : [];
			const body = lines.filter(
				(line, i, all) => line !== "" || i !== all.length - 1,
			);
			return [...(index > 0 ? [""] : []), ...heading, ...body];
		})
		.join("\n")
		.replace(/^\n+/, "")
		.concat("\n");
	if (rendered !== original) {
		firstCapture(file);
		fs.writeFileSync(file, rendered);
	}
}

function shortcutUpdates() {
	const kwin = {
		_k_friendly_name: "KWin",
		"Edit Tiles": "none,none,Toggle Tiles Editor",
		Overview: "none,none,Toggle Overview",
		KrohnkiteIncrease: "none,none,Krohnkite: Increase",
		KrohnkiteMonocleLayout: "none,none,Krohnkite: Monocle Layout",
	};
	const plasma = {
		_k_friendly_name: "Plasma",
		"next activity": "none,none,Walk through activities",
	};
	const power = {
		_k_friendly_name: "Power Management",
		powerProfile: "Battery,Battery,Switch Power Profile",
	};
	return { kwin, org_kde_powerdevil: power, plasmashell: plasma };
}

function installLaunchers(home) {
	const applications = path.join(home, ".local", "share", "applications");
	fs.mkdirSync(applications, { recursive: true });
	const retiredLaunchers = [
		"haoshoku-brave-work.desktop",
		"haoshoku-brave-defi.desktop",
		// Called the retired haoshoku-special-workspace helper.
		"haoshoku-agents.desktop",
	];
	for (const retired of retiredLaunchers) {
		const target = path.join(applications, retired);
		if (fs.existsSync(target)) fs.rmSync(target);
	}
	for (const [name, expectedContent] of RETIRED_OWNED_LAUNCHERS) {
		pruneOwnedLauncher(home, applications, name, expectedContent);
	}
	for (const [id, name, command, shortcut] of APP_SHORTCUTS) {
		const target = path.join(applications, `haoshoku-${id}.desktop`);
		const content = [
			"[Desktop Entry]",
			"Type=Application",
			`Name=Haoshoku ${name}`,
			`Exec=${command}`,
			`X-KDE-Shortcuts=${shortcut}`,
			"NoDisplay=true",
			"",
		].join("\n");
		if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== content) {
			firstCapture(target);
			fs.writeFileSync(target, content, { mode: 0o644 });
		}
	}
}

/** Install Haoshoku's app launchers and merge its shortcut unbindings into KDE Plasma. */
export async function syncKdePlasma({
	home = homedir(),
	reload = true,
	run = runCommand,
	enableActivities = false,
	disableActivities = false,
} = {}) {
	if (enableActivities && disableActivities) {
		throw new Error("Cannot enable and disable KDE Activities together");
	}
	if (enableActivities || disableActivities) {
		persistKdeActivitiesOptIn(home, enableActivities);
	}
	setIniValues(
		path.join(home, ".config", "kglobalshortcutsrc"),
		shortcutUpdates(),
	);
	installLaunchers(home);

	if (reload) {
		await run("kbuildsycoca6", { check: false });
		await run("qdbus6 org.kde.KWin /KWin reconfigure", { check: false });
	}
	log.success(
		"KDE Plasma launchers installed and conflicting shortcuts unbound (existing unrelated settings preserved).",
	);
}

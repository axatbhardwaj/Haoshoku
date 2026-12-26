import fs from "node:fs";
import { homedir, hostname } from "node:os";
import path from "node:path";
import { isEngineeringWorker } from "../common/device_type.js";
import { lookupHost } from "../common/fleet.js";
import { PROJECT_ROOT } from "../common/paths.js";
import { log, readConfiguredDeviceType } from "../common/utils.js";

function renderDesktop(template, executable) {
	// Exec quoting is decoded after desktop string escapes. Double percent
	// signs separately so a home directory cannot introduce field codes.
	const quoted = executable
		.replace(/["$`\\]/g, "\\$&")
		.replaceAll("\\", "\\\\")
		.replaceAll("%", "%%");
	return template.replaceAll("@HOME@/.local/bin/vicinae", () => `"${quoted}"`);
}

function checkFileMissing(home, relative) {
	let current = home;
	const destination = path.join(home, relative);
	for (const part of relative.split("/")) {
		current = path.join(current, part);
		const stat = fs.lstatSync(current, { throwIfNoEntry: false });
		if (!stat) return true;
		if (stat.isSymbolicLink())
			throw new Error(`Refusing symlink at ${current}`);
		if (current === destination ? !stat.isFile() : !stat.isDirectory()) {
			throw new Error(`Unexpected file type at ${current}`);
		}
	}
	return false;
}

export function configureVicinae() {
	const home = homedir();
	if (
		!path.isAbsolute(home) ||
		home === "/" ||
		/\p{Cc}/u.test(home) ||
		fs.realpathSync(home) !== home
	) {
		throw new Error("Invalid home directory for Vicinae");
	}
	checkFileMissing(home, ".haoshoku.json");
	const host = hostname().toLowerCase();
	const fleet = lookupHost(host.split(".")[0]);
	if (
		fleet?.role === "worker" ||
		fleet?.os === "debian" ||
		isEngineeringWorker(readConfiguredDeviceType(home)) ||
		!Bun.which("omarchy")
	) {
		throw new Error("--vicinae requires an Omarchy desktop");
	}
	const executable = path.join(home, ".local/bin/vicinae");
	// The stock launcher can be a symlink to an extracted AppImage.
	if (
		!fs.statSync(executable, { throwIfNoEntry: false })?.isFile() ||
		!Bun.which(executable)
	) {
		throw new Error("Install an executable ~/.local/bin/vicinae first");
	}
	const profile =
		host === "io" && Bun.which("opencode") ? "io.json" : "iobook.json";
	const files = [
		[profile, ".config/vicinae/settings.json"],
		["vicinae.toml.tpl", ".config/omarchy/themed/vicinae.toml.tpl"],
		["vicinae.service", ".config/systemd/user/vicinae.service"],
		["vicinae.desktop", ".local/share/applications/vicinae.desktop"],
	];
	// Check the entire destination set before creating any directories.
	const pending = files.filter(([, target]) => checkFileMissing(home, target));
	for (const [source, target] of pending) {
		const data = fs.readFileSync(
			path.join(PROJECT_ROOT, "configs/vicinae", source),
			"utf8",
		);
		const destination = path.join(home, target);
		fs.mkdirSync(path.dirname(destination), { recursive: true });
		fs.writeFileSync(
			destination,
			source === "vicinae.desktop" ? renderDesktop(data, executable) : data,
			{ flag: "wx", mode: 0o600 },
		);
		log.info(`Created ${target} from ${source}`);
	}
	log.info(
		"Existing files preserved. See README for theme, shortcuts and service setup.",
	);
}

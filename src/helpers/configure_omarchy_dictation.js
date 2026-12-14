import fs from "node:fs";
import { homedir, hostname as systemHostname } from "node:os";
import path from "node:path";
import { omarchyEnv } from "../common/omarchy_command.js";
import { checkOmarchyV4 } from "../common/omarchy_version.js";
import {
	commandExists,
	log,
	readDeviceType,
	runCommand,
	runCommandCapture,
} from "../common/utils.js";

const ORB = "io.github.nodrej.speech-orb";
const REQUIRE = 'require("hypr.haoshoku.dictation")';
// Omarchy's migration 1793477875 kept F9 for existing users; Right Alt replaces it.
const LEGACY_F9 =
	'o.bind_hold("F9", "Start dictation (push-to-talk)", "omarchy-dictation start", "Stop dictation (push-to-talk)", "omarchy-dictation stop")';

function backupPath(file) {
	let backup = `${file}.bak.${Date.now()}`;
	while (fs.existsSync(backup)) backup += ".1";
	return backup;
}

/** Drop matching lines with a backup; returns whether the file changed. */
function removeLines(file, matches) {
	if (!fs.existsSync(file)) return false;
	const original = fs.readFileSync(file, "utf8");
	const newline = original.includes("\r\n") ? "\r\n" : "\n";
	const lines = original.split(/\r\n|\n|\r/);
	const kept = lines.filter((line) => !matches(line.trim()));
	if (kept.length === lines.length) return false;
	fs.copyFileSync(file, backupPath(file), fs.constants.COPYFILE_EXCL);
	const temporary = `${file}.tmp.${process.pid}`;
	fs.writeFileSync(temporary, kept.join(newline));
	fs.renameSync(temporary, file);
	return true;
}

/** Retire the F9 hold: Omarchy's stock Right Alt is the only push-to-talk key. */
function retireF9(home) {
	const hypr = path.join(home, ".config/hypr");
	// Unwire the module before moving it so a reload never requires a missing file.
	let changed = removeLines(
		path.join(hypr, "hyprland.lua"),
		(line) => line === REQUIRE,
	);
	const module = path.join(hypr, "haoshoku/dictation.lua");
	if (fs.existsSync(module)) {
		fs.renameSync(module, backupPath(module));
		changed = true;
	}
	return (
		removeLines(
			path.join(hypr, "bindings.lua"),
			(line) => line === LEGACY_F9,
		) || changed
	);
}

/** Retire old dictation everywhere; install the desktop backend only on io/iobook. */
export async function configureOmarchyDictation({
	home = homedir(),
	hostname = systemHostname(),
	deviceType = readDeviceType(home),
	env = process.env,
	commandExistsImpl = commandExists,
	captureCommandImpl = runCommandCapture,
	runCommandImpl = runCommand,
} = {}) {
	// Only omarchy* executables get the system OMARCHY_PATH.
	const envFor = (command) =>
		command.startsWith("omarchy") ? omarchyEnv(env) : env;
	const capture = (command) =>
		captureCommandImpl(command, { env: envFor(command) });
	const run = async (command) => {
		if (
			!(await runCommandImpl(command, { env: envFor(command), check: false }))
		)
			throw new Error(`Dictation setup failed: ${command}`);
	};
	try {
		if (await commandExistsImpl("systemctl")) {
			const service = await capture(
				"systemctl --user show voxtype.service --property=LoadState --value",
			);
			const state = service.stdout.trim();
			if (state === "loaded")
				await run("systemctl --user disable --now voxtype.service");
			else if (state !== "not-found" && state !== "masked")
				throw new Error(
					"Could not determine voxtype.service state; retirement deferred.",
				);
		}

		const isOmarchy = await commandExistsImpl("omarchy");
		if (isOmarchy) {
			const snapshot = await capture("omarchy plugin list --json");
			if (snapshot.exitCode !== 0)
				throw new Error("Could not list Omarchy plugins; retirement deferred.");
			const plugins = JSON.parse(snapshot.stdout);
			if (
				!Array.isArray(plugins) ||
				!plugins.some((plugin) => plugin?.id?.startsWith("omarchy."))
			)
				throw new Error(
					"Omarchy plugin snapshot is not ready; retirement deferred.",
				);
			if (plugins.some((plugin) => plugin.id === ORB && plugin.enabled))
				await run(`omarchy plugin disable ${ORB}`);
		}

		const host = hostname.split(".")[0];
		const desktop =
			(host === "io" && deviceType === "pc") ||
			(host === "iobook" && deviceType === "laptop");
		if (!isOmarchy || !desktop) return { ok: true, desktop: false };
		const gate = await checkOmarchyV4({ captureCommandImpl, env });
		if (!gate.ok) return { ok: false, desktop: false, message: gate.message };
		const main = path.join(home, ".config/hypr/hyprland.lua");
		if (!fs.existsSync(main))
			throw new Error(`Omarchy Lua config missing: ${main}`);

		// setup-user resets preferences: the official installer is for new installs only.
		if (!(await commandExistsImpl("superwhisper")))
			await run("omarchy-install-dictation-superwhisper --background");
		await run("systemctl --user enable --now superwhisper.service");
		await run("superwhisper shortcuts set hold none");
		await run("superwhisper models select cloud");
		await run("omarchy-dictation-use superwhisper");

		if (retireF9(home) && env.HYPRLAND_INSTANCE_SIGNATURE)
			await run("hyprctl reload");
		return { ok: true, desktop: true };
	} catch (error) {
		log.warning(error.message);
		return { ok: false, message: error.message };
	}
}

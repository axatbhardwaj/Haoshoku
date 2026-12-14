import path from "node:path";
import { omarchyEnv } from "../common/omarchy_command.js";
import { migrateMeetingRecorderConfig } from "./migrate_meeting_recorder_config.js";

export const RECORDER_ID = "jankeesvw.meeting-recorder";
const APP = "omarchy-meeting-recorder";
const REVISION = "228ed58f600bc8cdac6d98e196dfd42641470c55";
const FULL_SHA = /^[a-f0-9]{40}$/;
const assets = [
	[APP, `target/release/${APP}`],
	[`${APP}.desktop`, `data/${APP}.desktop`],
	[`${APP}.xml`, `data/${APP}.xml`],
	["plugin/manifest.json", "plugin/manifest.json"],
	["plugin/Widget.qml", "plugin/Widget.qml"],
];

function checkRelease(fs, release) {
	for (const dir of [release, path.join(release, "plugin")]) {
		if (!fs.lstatSync(dir).isDirectory())
			throw new Error(`Invalid recorder directory: ${dir}`);
	}
	for (const [name] of assets) {
		const file = path.join(release, name);
		const stat = fs.lstatSync(file);
		if (!stat.isFile() || !stat.size || (name === APP && !(stat.mode & 0o100)))
			throw new Error(`Invalid recorder artifact: ${file}`);
	}
	const manifest = fs.readFileSync(
		path.join(release, "plugin/manifest.json"),
		"utf8",
	);
	if (JSON.parse(manifest).id !== RECORDER_ID)
		throw new Error("Unexpected recorder plugin ID");
}

async function buildRelease(fs, run, url, release) {
	const root = path.dirname(release);
	fs.mkdirSync(root, { recursive: true });
	const temp = fs.mkdtempSync(path.join(root, ".build-"));
	try {
		const source = path.join(temp, "source");
		const staged = path.join(temp, "release");
		fs.mkdirSync(source);
		await run(["git", "init"], source);
		await run(["git", "fetch", "--depth=1", url, REVISION], source);
		await run(["git", "checkout", "--detach", "FETCH_HEAD"], source);
		const head = await run(["git", "rev-parse", "HEAD"], source);
		if (head.trim() !== REVISION)
			throw new Error(
				`Expected recorder commit ${REVISION}, got ${head.trim()}`,
			);
		await run(["cargo", "build", "--release", "--locked"], source);

		fs.mkdirSync(path.join(staged, "plugin"), { recursive: true });
		for (const [name, relative] of assets) {
			const dest = path.join(staged, name);
			fs.copyFileSync(path.join(source, relative), dest);
			fs.chmodSync(dest, name === APP ? 0o755 : 0o644);
		}
		checkRelease(fs, staged);
		fs.renameSync(staged, release);
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}

// A link is ours only when it points at this exact artifact in a pinned
// release, or at the former package's widget. Never follow dangling links.
function needsLink(fs, dest, root, name) {
	const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
	if (!stat) return true;
	if (stat.isSymbolicLink()) {
		const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
		if (name === "plugin" && target === `/usr/share/${APP}/plugin`) return true;
		const prior = path.basename(path.dirname(target));
		if (FULL_SHA.test(prior) && target === path.join(root, prior, name))
			return prior !== REVISION;
	}
	throw new Error(`Refusing to replace unrelated recorder path ${dest}`);
}

function replaceLink(fs, dest, target) {
	const parent = path.dirname(dest);
	fs.mkdirSync(parent, { recursive: true });
	const temp = fs.mkdtempSync(path.join(parent, ".recorder-"));
	try {
		const link = path.join(temp, "link");
		fs.symlinkSync(target, link);
		fs.renameSync(link, dest);
	} finally {
		fs.rmSync(temp, { recursive: true, force: true });
	}
}

export async function installMeetingRecorder({
	home,
	fs,
	url,
	known,
	runCommand,
	env,
	log,
}) {
	if (!FULL_SHA.test(REVISION) || !url)
		throw new Error("Missing recorder source or invalid commit");
	const share = path.join(home, ".local/share");
	const mime = path.join(share, "mime");
	// install.sh atomically replaces ~/.local/share/haoshoku on every upgrade.
	const root = path.join(home, ".local/lib/haoshoku", APP);
	const release = path.join(root, REVISION);
	const links = [
		[path.join(home, ".local/bin", APP), APP],
		[path.join(share, "applications", `${APP}.desktop`), `${APP}.desktop`],
		[path.join(mime, "packages", `${APP}.xml`), `${APP}.xml`],
		[path.join(home, ".config/omarchy/plugins", RECORDER_ID), "plugin"],
	];
	const changes = () =>
		links.filter(([dest, name]) => needsLink(fs, dest, root, name));
	// rustup may have been installed after this process started. Keep its
	// search path and local build output scoped to Cargo.
	const cargoBin = path.join(
		env.CARGO_HOME || path.join(home, ".cargo"),
		"bin",
	);
	const cargoEnv = (cwd) => ({
		...env,
		PATH: [env.PATH, cargoBin].filter(Boolean).join(path.delimiter),
		CARGO_TARGET_DIR: path.join(cwd, "target"),
	});
	const run = async (argv, cwd) => {
		const { exitCode, stdout, stderr } = await runCommand(argv, {
			cwd,
			env: omarchyEnv(argv[0] === "cargo" ? cargoEnv(cwd) : env),
		});
		if (exitCode !== 0)
			throw new Error(
				`${argv.join(" ")} exited ${exitCode}: ${stderr?.trim().slice(-800) || "no diagnostics"}`,
			);
		return stdout;
	};

	const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
	if (rootStat && !rootStat.isDirectory())
		throw new Error(`Invalid recorder directory: ${root}`);
	if (fs.lstatSync(release, { throwIfNoEntry: false })) {
		checkRelease(fs, release);
	} else {
		changes(); // Check for conflicts before starting a long build.
		log.info(`Building ${APP} at ${REVISION}...`);
		await buildRelease(fs, run, url, release);
	}
	const pending = changes();
	const usesCohere = migrateMeetingRecorderConfig(home, fs);
	const registered = path.join(release, ".registered");
	if (pending.length || !fs.existsSync(registered)) {
		fs.rmSync(registered, { force: true });
		for (const [dest, name] of pending)
			replaceLink(fs, dest, path.join(release, name));
		await run(["update-mime-database", mime]);
		await run([
			"xdg-mime",
			"default",
			`${APP}.desktop`,
			"application/x-omarchy-meeting",
		]);
		await run(["omarchy-shell", "shell", "rescanPlugins"]);
		fs.writeFileSync(registered, "", { flag: "wx" });
	} else if (!known) {
		await run(["omarchy-shell", "shell", "rescanPlugins"]);
	}

	const data =
		env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
			? env.XDG_DATA_HOME
			: share;
	const model = path.join(
		data,
		"superwhisper/models/cohere-transcribe-03-2026-Q4_K_M.gguf",
	);
	if (usesCohere && !fs.existsSync(model)) {
		log.info(
			"Requesting the local Superwhisper Cohere model (1.56 GB). Wait for installation before transcribing.",
		);
		const command = [
			"superwhisper",
			"models",
			"download",
			"cohere-transcription",
		];
		try {
			await run(command);
		} catch {
			log.warning(
				`Recorder installed. Local transcription needs Superwhisper and its offline model. Install Superwhisper and retry: ${command.join(" ")}`,
			);
		}
	}
}

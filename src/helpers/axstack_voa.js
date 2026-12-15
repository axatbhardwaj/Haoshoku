import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const DESKTOP = "0.1.16";
const APP_IMAGE_SHA256 =
	"a2ac3008b3335247ec097d3e09d08caf43ce7187fd40f46f930f0d4e4313c8de";

const skipped = (reason) => ({ ok: true, action: "skipped", reason });
const failed = (reason) => ({
	ok: false,
	action: "failed",
	reason: `${reason}. Resolve this and rerun haoshoku --axstack.`,
});

// Check parents too, including a dangling redirect above an absent release.
function inspect(file) {
	const parent = path.dirname(file);
	if (parent !== file) inspect(parent);
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (stat?.isSymbolicLink()) throw new Error("redirected path");
	return stat;
}

function readBinding(settings) {
	const data = JSON.parse(fs.readFileSync(settings, "utf8"));
	if (!data || typeof data !== "object" || Array.isArray(data))
		throw new Error("invalid desktop settings");
	return data.customFrontend;
}

function managedDirectory(binding, root) {
	const directory = binding?.directory;
	return (
		typeof directory === "string" &&
		Object.keys(binding).length === 1 &&
		/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(path.basename(directory)) &&
		directory === path.join(root, path.basename(directory))
	);
}

function parseRelease(stdout) {
	const release = JSON.parse(stdout);
	if (
		release?.version !== 1 ||
		release.desktopVersion !== DESKTOP ||
		typeof release.revision !== "string" ||
		!/^[a-f0-9]{40}$/.test(release.revision) ||
		typeof release.sha256 !== "string" ||
		!/^[a-f0-9]{64}$/.test(release.sha256)
	)
		throw new Error("invalid VOA release");
	return release;
}

async function prepareTree({ root, revision, target, voa, runner, env }) {
	const existing = inspect(target);
	if (existing) {
		if (
			!existing.isDirectory() ||
			(await voa("verify", "--frontend", target)).exitCode !== 0
		)
			return failed(
				"Inspect the existing VOA release. It failed verification and was left untouched",
			);
		return;
	}

	fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	const staging = fs.mkdtempSync(path.join(root, ".staging-"));
	try {
		const copy = await runner(
			"rsync",
			[
				"--recursive",
				"--links",
				"--timeout=30",
				"-e",
				"ssh -l root -o HostName=axat-vps.tail140c22.ts.net -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ConnectTimeout=10",
				"--",
				`axat-vps:/root/.local/share/axstack/now-releases/${revision}/dist/`,
				staging,
			],
			{ env, timeout: 120000 },
		);
		if (copy.exitCode !== 0)
			return failed(
				"Check rsync, Tailscale, the trusted axat-vps SSH host key and the private release",
			);
		if ((await voa("verify", "--frontend", staging)).exitCode !== 0)
			return failed("Private VOA release failed verification");
		if (inspect(target)) return failed("VOA destination already exists");
		fs.renameSync(staging, target);
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}

export async function manageVoa({
	home,
	version,
	shimPath,
	runner,
	env,
	install = false,
}) {
	if (!version || !Bun.semver.satisfies(version, ">=2.3.0"))
		return skipped(
			"Requires stable Axstack >= 2.3.0. Update with haoshoku --axstack.",
		);

	let step = "Inspect T3 desktop files and symlinks";
	try {
		const userdata = path.join(home, ".t3/userdata");
		const identity = path.join(userdata, "environment-id");
		const settings = path.join(userdata, "desktop-settings.json");
		const app = path.join(home, ".local/share/t3code/T3-Code.AppImage");
		const initialize =
			"Start T3 Desktop once on io or iobook, then rerun haoshoku --axstack.";
		if (!inspect(identity)?.isFile()) return skipped(initialize);
		const id = fs.readFileSync(identity, "utf8").trim();
		const { default: fleet } = await import("../../configs/fleet-routing.json");
		const host = fleet.hosts.find(
			(candidate) => candidate.environmentId === id,
		);
		if (!["io", "iobook"].includes(host?.id))
			return skipped("Only io and iobook use the VOA desktop.");
		if (!inspect(app)?.isFile())
			return skipped(
				`Install the supported T3 ${DESKTOP} AppImage before running haoshoku --axstack.`,
			);
		if (!inspect(settings)) return skipped(initialize);

		const run = (exe, args) => runner(exe, args, { env, timeout: 30000 });
		step = "Cannot hash the T3 AppImage";
		const hash = await run("sha256sum", ["--", app]);
		if (hash.exitCode !== 0) return failed(step);
		if (hash.stdout.split(/\s/)[0] !== APP_IMAGE_SHA256)
			return skipped(
				`Unsupported AppImage. Use the reviewed T3 ${DESKTOP} build and rerun haoshoku --axstack.`,
			);

		step = "Inspect desktop-settings.json";
		if (!inspect(settings)?.isFile()) return failed(step);
		const binding = readBinding(settings);
		const voa = (...args) => run(shimPath, ["voa", ...args]);
		step = "Cannot validate axstack voa release metadata";
		const result = await voa("release", "--json");
		if (result.exitCode !== 0) return failed(step);
		const { desktopVersion, revision } = parseRelease(result.stdout);
		const root = path.join(home, ".local/share/axstack-now", desktopVersion);
		const target = path.join(root, revision);
		step = "Inspect the VOA frontend binding and directory";
		if (managedDirectory(binding, root)) {
			const { directory } = binding;
			if (inspect(directory)?.isDirectory()) {
				const verified = await voa("verify", "--frontend", directory);
				if (verified.exitCode === 0)
					return {
						ok: true,
						action: "verified",
						reason: "Current desktop frontend matches the release.",
					};
				if (directory === target)
					return failed("VOA frontend verification failed");
			}
		}
		if (!install) return failed(step);
		step = "Check rsync, the private release and the local VOA directory";
		const failure = await prepareTree({
			root,
			revision,
			target,
			voa,
			runner,
			env,
		});
		if (failure) return failure;

		if (
			!inspect(settings)?.isFile() ||
			!isDeepStrictEqual(binding, readBinding(settings))
		)
			return failed(
				"The T3 frontend changed during setup. Inspect desktop-settings.json",
			);
		// Only Axstack may establish ownership or update a prior receipt.
		step = "Inspect the custom frontend and Axstack ownership receipt";
		const installed = await voa(
			"install",
			"--frontend",
			target,
			"--settings",
			settings,
		);
		if (installed.exitCode !== 0 || readBinding(settings)?.directory !== target)
			return failed(step);
		return {
			ok: true,
			action: "installed",
			reason: "Reopen T3 Desktop to load the frontend.",
		};
	} catch {
		// Avoid echoing personal settings, subprocess output or raw JSON errors.
		return failed(step);
	}
}

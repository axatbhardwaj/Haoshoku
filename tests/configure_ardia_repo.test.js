import { afterEach, beforeEach, expect, it } from "bun:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { configureArdiaRepo } from "../src/helpers/configure_ardia_repo.js";

const fingerprint = "A7B4D2851BB44561DD10C03B484742F0A39B0332";
const fpr = `fpr:::::::::${fingerprint}:\n`;
const key = `pub:-::::::::\n${fpr}uid:::::::::\nsub:::::::::\nfpr:::::::::OTHER:\n`;
const hook = "omarchy/hooks/pre-refresh-pacman.d/haoshoku-ardia-repo";
const projectRoot = path.resolve(import.meta.dir, "..");
const source = path.join(projectRoot, "configs", hook);
const block = "[ardia]\nSigLevel = Required TrustedOnly\nServer = https://ardia.dev/arch/stable/$arch\n";
const install = (flags) => `sudo -n pacman ${flags} --needed --noconfirm ardia-bin`;
const trusted = `pub:f::::::::\n${fpr}`;
let home, conf, destination;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(tmpdir(), "ardia-test-"));
	conf = path.join(home, "pacman.conf");
	destination = path.join(home, ".config", hook);
	fs.writeFileSync(conf, "[core]\n#[ardia]");
	fs.writeFileSync(
		path.join(home, "sudo"),
		'#!/bin/sh\n[ "$1" = -n ] && { [ "$2" = tee ] || [ "$2" = truncate ]; } || exit 1\nshift\nexec "$@"\n',
		{ mode: 0o755 },
	);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function runHook(argv, env) {
	expect(env.PACMAN_CONF).toBe(conf);
	const { exitCode, stdout } = Bun.spawnSync(argv, { env: { ...env, PATH: `${home}:/usr/bin:/bin` } });
	return { exitCode, stdout: stdout.toString() };
}

function fixture({
	binary = false, owned = false, local = "", downloaded = key, afterSign = trusted, synced = true, fail,
} = {}) {
	const binaryPath = path.join(home, "ardia");
	if (binary) fs.writeFileSync(binaryPath, "");
	const redirect = (file) => file === "/usr/bin/ardia" ? binaryPath : file;
	const commands = [],
		warnings = [];
	let keyPath;
	const options = {
		home,
		projectRoot,
		pacmanConfPath: conf,
		arch: "x64",
		deviceType: "pc",
		fsImpl: {
			...fs,
			existsSync: (file) => fs.existsSync(redirect(file)),
			lstatSync: (file) => fs.lstatSync(redirect(file)),
		},
		logImpl: { warning: (message) => warnings.push(message) },
		captureCommandImpl: async (cmd, opts) => {
			const command = Array.isArray(cmd) ? cmd.join(" ") : cmd;
			commands.push(command);
			if (cmd[0] === "bash") return fail === "bash" ? { exitCode: 1 } : runHook(cmd, opts.env);
			if (command === "pacman -Si ardia-bin") return { exitCode: synced ? 0 : 1 };
			if (command === "pacman -Qo /usr/bin/ardia") return { exitCode: owned ? 0 : 1 };
			if (command === "pacman-conf GPGDir") return { exitCode: 0, stdout: "/fixture/keyring\n" };
			if (command.includes("--list-keys")) return { exitCode: local ? 0 : 2, stdout: local };
			if (command.includes("--show-keys")) {
				return { exitCode: fail && command.includes(fail) ? 1 : 0, stdout: downloaded };
			}
			throw new Error(command);
		},
		runCommandImpl: async (cmd, opts) => {
			const command = Array.isArray(cmd) ? cmd.join(" ") : cmd;
			commands.push(command);
			if (fail && command.includes(fail)) return false;
			if (cmd[0] === "curl") {
				keyPath = cmd[cmd.indexOf("-o") + 1];
				fs.writeFileSync(keyPath, "fixture");
			}
			if (command.includes("--lsign-key")) local = afterSign;
			if (cmd[0] === "bash") return runHook(cmd, opts.env).exitCode === 0;
			return true;
		},
	};
	return { commands, warnings, options, keyPath: () => keyPath };
}

it.each([
	"pc",
	"iobox",
	"iosatellite",
])("skips %s on arm64 without commands", async (deviceType) => {
	const { options, commands } = fixture();
	expect(
		await configureArdiaRepo({ ...options, deviceType, arch: "arm64" }),
	).toEqual({ ok: true, skipped: true, reason: "unsupported-arch" });
	expect(commands).toEqual([]);
});

// Mutation caught: restoring the engineering-worker skip leaves workers
// without ardia-bin, so haoshoku-browser falls back to Brave Flux.
it.each([
	"iobox",
	"iosatellite",
])("installs ardia-bin and the Omarchy hook on %s x64", async (deviceType) => {
	const { options, commands } = fixture();
	expect(
		await configureArdiaRepo({ ...options, deviceType, isOmarchy: true }),
	).toEqual({ ok: true, skipped: false });
	expect(commands.slice(-2)).toEqual([`bash ${source} --setup`, install("-Sy")]);
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}`);
	expect(fs.statSync(destination).mode & 0o777).toBe(0o755);
	expect(fs.readFileSync(destination)).toEqual(fs.readFileSync(source));
});

it("refuses an unmanaged tarball before changing the keyring or config", async () => {
	const { options, commands, warnings } = fixture({ binary: true });
	delete options.fsImpl.lstatSync;
	expect(await configureArdiaRepo(options)).toEqual({
		ok: false,
		skipped: false,
		reason: "unowned-binary",
	});
	expect(commands).toEqual(["pacman -Qo /usr/bin/ardia"]);
	expect(warnings[0]).toContain("/usr/bin/ardia");
});

it("checks ownership of a dangling symlink before changing anything", async () => {
	const { options, commands } = fixture();
	fs.symlinkSync("missing-target", path.join(home, "ardia"));
	expect(await configureArdiaRepo(options)).toMatchObject({ ok: false, reason: "unowned-binary" });
	expect(commands).toEqual(["pacman -Qo /usr/bin/ardia"]);
});

it("stops when local signing succeeds but the key remains untrusted", async () => {
	const { options, commands, keyPath } = fixture({ afterSign: key });
	expect(await configureArdiaRepo(options)).toMatchObject({ ok: false, reason: "signing-key" });
	expect(commands.at(-2)).toContain("--lsign-key");
	expect(commands.at(-1)).toContain("--list-keys");
	expect(fs.existsSync(path.dirname(keyPath()))).toBe(false);
	expect(fs.readFileSync(conf, "utf8")).toBe("[core]\n#[ardia]");
});

it.each([
	["revoked", key.replace("pub:-", "pub:r")],
	["expired", key.replace("pub:-", "pub:e")],
	["disabled", key.replace("pub:-", "pub:d")],
	["invalid", key.replace("pub:-", "pub:i")],
	["never trusted", key.replace("pub:-", "pub:n")],
	["standalone revocation alongside the key", `${key}rvs:::::::::\n`],
	["mismatched", key.replace(fingerprint, "WRONG")],
	["orphan fingerprint before primary", `${fpr}${key}`],
	["two primary keys", key + key],
	["second primary missing fingerprint", `${key}pub:::::::::\n`],
	["duplicate primary fingerprint", `pub:::::::::\n${fpr}${fpr}`],
	["only a subkey matches", `pub:::::::::\nsub:::::::::\n${fpr}`],
])("rejects %s before import", async (_, downloaded) => {
	const { options, commands, warnings, keyPath } = fixture({ downloaded });
	expect((await configureArdiaRepo(options)).ok).toBe(false);
	expect(warnings[0]).toMatch(/fingerprint/i);
	expect(commands.some((cmd) => cmd.startsWith("sudo"))).toBe(false);
	expect(fs.existsSync(path.dirname(keyPath()))).toBe(false);
});

it("verifies and locally signs the pinned key before configuring Omarchy and installing", async () => {
	const { options, commands, keyPath } = fixture({ binary: true, owned: true });
	expect((await configureArdiaRepo({ ...options, isOmarchy: true })).ok).toBe(true);
	expect(commands[0]).toBe("pacman -Qo /usr/bin/ardia");
	expect(commands[2]).toContain("--homedir /fixture/keyring");
	expect(commands[2]).toContain(`--list-keys ${fingerprint}`);
	expect(commands.find((cmd) => cmd.startsWith("curl "))).toContain("https://ardia.dev/arch/ardia.asc");
	expect(commands.slice(-6)).toEqual([
		`gpg --batch --show-keys --with-colons --fingerprint -- ${keyPath()}`,
		`sudo -n pacman-key --add ${keyPath()}`,
		`sudo -n pacman-key --lsign-key ${fingerprint}`,
		commands[2],
		`bash ${source} --setup`,
		install("-Sy"),
	]);
	expect(fs.existsSync(path.dirname(keyPath()))).toBe(false);
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}`);
	expect(fs.statSync(destination).mode & 0o777).toBe(0o755);
	expect(fs.readFileSync(destination)).toEqual(fs.readFileSync(source));
});

it.each([
	"ardia",
	"ardia-nightly",
])("keeps existing [%s] and skips trusted key import", async (section) => {
	const { options, commands } = fixture({ local: trusted });
	const original = `[core]\n  [${section}]  \nServer = custom\n`;
	fs.writeFileSync(conf, original);
	for (let i = 0; i < 2; i++) expect((await configureArdiaRepo(options)).ok).toBe(true);
	expect(
		commands.filter((cmd) => !cmd.startsWith("pacman-conf") && !cmd.includes("--list-keys")),
	).toEqual(["pacman -Si ardia-bin", install("-S"), "pacman -Si ardia-bin", install("-S")]);
	expect(fs.readFileSync(conf, "utf8")).toBe(original);
	expect(fs.existsSync(destination)).toBe(false);
});

it.each([
	"curl",
	"--show-keys",
	"--add",
	"--lsign-key",
	"bash",
])("reports %s failure and stops", async (fail) => {
	const { options, commands, warnings, keyPath } = fixture({ fail, local: key });
	expect(await configureArdiaRepo(options)).toMatchObject({ ok: false, reason: expect.any(String) });
	expect(commands.at(-1)).toContain(fail);
	expect(warnings).toHaveLength(1);
	if (keyPath()) expect(fs.existsSync(path.dirname(keyPath()))).toBe(false);
});

it("runs the executable hook twice and respects an existing nightly section", () => {
	const run = () => runHook([source], { PACMAN_CONF: conf }).exitCode === 0;
	expect(run()).toBe(true);
	expect(run()).toBe(true);
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}`);
	const nightly = "[core]\n\t[ardia-nightly] \n";
	fs.writeFileSync(conf, nightly);
	expect(run()).toBe(true);
	expect(fs.readFileSync(conf, "utf8")).toBe(nightly);
});

it("stops if an Omarchy hook cannot be installed", async () => {
	const { options, commands, warnings } = fixture();
	fs.writeFileSync(path.join(home, ".config"), "occupied");
	expect(await configureArdiaRepo({ ...options, isOmarchy: true })).toMatchObject({
		ok: false,
		reason: "omarchy-hook",
	});
	expect(commands.at(-1)).toBe(install("-Sy"));
	expect(fs.readFileSync(conf, "utf8")).toEndWith(block);
	expect(warnings[0]).toContain("installed");
	expect(warnings).toHaveLength(1);
});

it.each([
	[false, false, "-Syu"],
	[false, true, "-Syu"],
	[true, true, "-Sy"],
])("syncs with the right upgrade policy (Omarchy %j, existing %j)", async (isOmarchy, existing, flags) => {
	const { options, commands } = fixture({ local: trusted, synced: false });
	if (existing) fs.writeFileSync(conf, block);
	expect((await configureArdiaRepo({ ...options, isOmarchy })).ok).toBe(true);
	expect(commands.includes("pacman -Si ardia-bin")).toBe(existing);
	expect(commands.at(-1)).toBe(install(flags));
});

it.each(["", "[core]\n# café", "[core]\n\n", block, "[ardia-nightly]\nServer = custom\n"])(
	"restores the original config after a failed install with %j",
	async (original) => {
		const { options, warnings } = fixture({ local: trusted, fail: "pacman -S", synced: false });
		fs.writeFileSync(conf, original);
		expect(await configureArdiaRepo({ ...options, isOmarchy: true })).toMatchObject({
			ok: false, reason: "package-install",
		});
		expect(fs.readFileSync(conf, "utf8")).toBe(original);
		expect(fs.existsSync(destination)).toBe(false);
		expect(warnings).toHaveLength(1);
	},
);

it("preserves concurrent edits and reports a rollback conflict", async () => {
	const { options, warnings } = fixture({ local: trusted });
	const run = options.runCommandImpl;
	options.runCommandImpl = async (cmd, opts) => {
		if (cmd !== install("-Sy")) return run(cmd, opts);
		fs.appendFileSync(conf, "# unrelated edit\n");
		return false;
	};
	expect((await configureArdiaRepo({ ...options, isOmarchy: true })).ok).toBe(false);
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}# unrelated edit\n`);
	expect(warnings.join(" ")).toContain("rollback");
	expect(fs.existsSync(destination)).toBe(false);
});

it("replaces a hook symlink without writing through it", async () => {
	const { options } = fixture({ local: trusted });
	const target = path.join(home, "other-file");
	fs.writeFileSync(target, "untouched");
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	fs.symlinkSync(target, destination);
	expect((await configureArdiaRepo({ ...options, isOmarchy: true })).ok).toBe(true);
	expect(fs.readFileSync(target, "utf8")).toBe("untouched");
	expect(fs.lstatSync(destination).isFile()).toBe(true);
	expect(fs.readFileSync(destination)).toEqual(fs.readFileSync(source));
});

it("leaves a competing setup's append intact when pacman throws", async () => {
	const { options, commands } = fixture({ local: trusted });
	const capture = options.captureCommandImpl;
	options.captureCommandImpl = async (cmd, opts) => {
		if (cmd[0] === "bash") fs.appendFileSync(conf, `\n${block}`);
		return capture(cmd, opts);
	};
	const run = options.runCommandImpl;
	options.runCommandImpl = async (cmd, opts) => {
		if (cmd === install("-Syu")) throw new Error("interrupted");
		return run(cmd, opts);
	};
	expect(await configureArdiaRepo(options)).toMatchObject({ ok: false, reason: "package-install" });
	expect(commands.some((cmd) => cmd.includes("--rollback"))).toBe(false);
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}`);
});

// GnuPG 2.x marks a disabled key with "D" in field 12, not field 2.
const disabled = `pub:f::::::::::scESCD:\n${fpr}`;

it("rejects a GnuPG 2.x disabled key before import", async () => {
	const { options, commands, warnings } = fixture({ downloaded: disabled });
	expect((await configureArdiaRepo(options)).ok).toBe(false);
	expect(warnings[0]).toMatch(/fingerprint/i);
	expect(commands.some((cmd) => cmd.startsWith("sudo"))).toBe(false);
});

it("does not treat a locally disabled GnuPG 2.x key as trusted", async () => {
	const { options, commands } = fixture({ local: disabled });
	expect((await configureArdiaRepo(options)).ok).toBe(true);
	expect(commands.some((cmd) => cmd.startsWith("curl "))).toBe(true);
	expect(commands).toContain(`sudo -n pacman-key --lsign-key ${fingerprint}`);
});

// Mutation caught: probing after the key import lets a standalone run that
// must refuse still change pacman's keyring.
it.each([
	["no [ardia] section", "[core]\n#[ardia]", true],
	["a configured but unsynced [ardia]", block, false],
])("refuses a db refresh with %s before any key or config change", async (_, original, synced) => {
	const { options, commands, warnings } = fixture({ synced });
	fs.writeFileSync(conf, original);
	expect(await configureArdiaRepo({ ...options, allowDbRefresh: false })).toEqual({
		ok: false,
		skipped: false,
		reason: "db-refresh-required",
	});
	expect(commands).toEqual(original === block ? ["pacman -Si ardia-bin"] : []);
	expect(fs.readFileSync(conf, "utf8")).toBe(original);
	expect(fs.existsSync(destination)).toBe(false);
	expect(warnings).toEqual([expect.stringContaining("--allow-db-refresh")]);
});

it("installs with -S and no refresh when [ardia] is already synced", async () => {
	const { options, commands } = fixture({ local: trusted });
	fs.writeFileSync(conf, block);
	expect(
		await configureArdiaRepo({ ...options, allowDbRefresh: false, isOmarchy: true }),
	).toEqual({ ok: true, skipped: false });
	expect(commands.some((cmd) => /pacman -Sy/.test(cmd))).toBe(false);
	expect(commands.at(-1)).toBe(install("-S"));
	expect(fs.readFileSync(conf, "utf8")).toBe(block);
});

it.each([
	[true, "-Sy"],
	[false, "-Syu"],
])("keeps the full-setup refresh when allowed (Omarchy %j)", async (isOmarchy, flags) => {
	const { options, commands } = fixture({ local: trusted, synced: false });
	expect(
		(await configureArdiaRepo({ ...options, allowDbRefresh: true, isOmarchy })).ok,
	).toBe(true);
	expect(commands.at(-1)).toBe(install(flags));
	expect(fs.readFileSync(conf, "utf8")).toBe(`[core]\n#[ardia]\n${block}`);
});

it("matches the native Ardia receipt block to the packaged hook", () => {
	const native = fs.readFileSync(
		path.join(projectRoot, "native/verified/ardia_repo.blood"),
		"utf8",
	);
	const literal = native.match(/let block = ("[^"]+")/)[1];
	const bytes = Buffer.from(JSON.parse(literal.replaceAll("\\u{24}", "$")));
	const script = fs.readFileSync(source, "utf8");
	const body = script.match(/cat <<'REPO'\n([\s\S]*?\n)REPO\n/)[1];
	expect(bytes).toEqual(Buffer.from(body));
});

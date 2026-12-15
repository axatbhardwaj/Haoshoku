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
const install = "sudo -n pacman -Sy --needed --noconfirm ardia-bin";
let home, conf, destination;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(tmpdir(), "ardia-test-"));
	conf = path.join(home, "pacman.conf");
	destination = path.join(home, ".config", hook);
	fs.writeFileSync(conf, "[core]\n#[ardia]");
	fs.writeFileSync(
		path.join(home, "sudo"),
		'#!/bin/sh\n[ "$1" = -n ] && [ "$2" = tee ] || exit 1\nshift\nexec "$@"\n',
		{ mode: 0o755 },
	);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function runHook(argv, env) {
	expect(env.PACMAN_CONF).toBe(conf);
	return Bun.spawnSync(argv, { env: { ...env, PATH: `${home}:/usr/bin:/bin` } }).exitCode === 0;
}

function fixture({ binary = false, owned = false, local = "", downloaded = key, fail } = {}) {
	const commands = [],
		warnings = [];
	let keyPath;
	const options = {
		home,
		projectRoot,
		pacmanConfPath: conf,
		arch: "x64",
		deviceType: "pc",
		fsImpl: { ...fs, existsSync: (file) => (file === "/usr/bin/ardia" ? binary : fs.existsSync(file)) },
		logImpl: { warning: (message) => warnings.push(message) },
		captureCommandImpl: async (cmd) => {
			const command = Array.isArray(cmd) ? cmd.join(" ") : cmd;
			commands.push(command);
			if (command === "pacman -Qo /usr/bin/ardia") return { exitCode: owned ? 0 : 1 };
			if (command === "pacman-conf GPGDir") return { exitCode: 0, stdout: "/fixture/keyring\n" };
			if (command.includes("--list-keys")) return { exitCode: local ? 0 : 2, stdout: local };
			if (command.startsWith("gpg --show-keys --with-colons --fingerprint ")) {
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
			if (cmd[0] === "bash") return runHook(cmd, opts.env);
			return true;
		},
	};
	return { commands, warnings, options, keyPath: () => keyPath };
}

it.each([
	["iobox", "x64", "engineering-worker"],
	["iosatellite", "x64", "engineering-worker"],
	["pc", "arm64", "unsupported-arch"],
])("skips %s on %s without commands", async (deviceType, arch, reason) => {
	const { options, commands } = fixture();
	expect(await configureArdiaRepo({ ...options, deviceType, arch })).toEqual({
		ok: true,
		skipped: true,
		reason,
	});
	expect(commands).toEqual([]);
});

it("refuses an unmanaged tarball before changing the keyring or config", async () => {
	const { options, commands, warnings } = fixture({ binary: true });
	expect(await configureArdiaRepo(options)).toEqual({
		ok: false,
		skipped: false,
		reason: "unowned-binary",
	});
	expect(commands).toEqual(["pacman -Qo /usr/bin/ardia"]);
	expect(warnings[0]).toContain("/usr/bin/ardia");
});

it.each([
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
	expect(commands.slice(-5)).toEqual([
		`gpg --show-keys --with-colons --fingerprint ${keyPath()}`,
		`sudo -n pacman-key --add ${keyPath()}`,
		`sudo -n pacman-key --lsign-key ${fingerprint}`,
		`bash ${source}`,
		install,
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
	const { options, commands } = fixture({ local: `pub:f::::::::\n${fpr}` });
	const original = `[core]\n  [${section}]  \nServer = custom\n`;
	fs.writeFileSync(conf, original);
	for (let i = 0; i < 2; i++) expect((await configureArdiaRepo(options)).ok).toBe(true);
	expect(
		commands.filter((cmd) => !cmd.startsWith("pacman-conf") && !cmd.includes("--list-keys")),
	).toEqual([install, install]);
	expect(fs.readFileSync(conf, "utf8")).toBe(original);
	expect(fs.existsSync(destination)).toBe(false);
});

it.each([
	"curl",
	"--show-keys",
	"--add",
	"--lsign-key",
	"bash",
	"pacman -Sy",
])("reports %s failure and stops", async (fail) => {
	const { options, commands, warnings, keyPath } = fixture({ fail, local: key });
	expect(await configureArdiaRepo(options)).toMatchObject({ ok: false, reason: expect.any(String) });
	expect(commands.at(-1)).toContain(fail);
	expect(warnings).toHaveLength(1);
	if (keyPath()) expect(fs.existsSync(path.dirname(keyPath()))).toBe(false);
});

it("runs the executable hook twice and respects an existing nightly section", () => {
	const run = () => runHook([source], { PACMAN_CONF: conf });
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
	expect(commands).not.toContain(install);
	expect(warnings).toHaveLength(1);
});

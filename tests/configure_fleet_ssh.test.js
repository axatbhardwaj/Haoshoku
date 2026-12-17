import { afterEach, beforeEach, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureFleetSsh } from "../src/helpers/configure_fleet_ssh.js";

let home, calls, warnings, options;
beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ssh-"));
	calls = [];
	warnings = [];
	options = {
		home,
		hostname: "io",
		osType: "arch",
		logger: { warning: (message) => warnings.push(message) },
		captureCommandImpl: async (command) => {
			calls.push(command);
			return {
				exitCode: 0,
				stdout: JSON.stringify(
					command === "tailscale debug prefs"
						? { RunSSH: true }
						: {
								BackendState: "Running",
								MagicDNSSuffix: "tail140c22.ts.net",
								Peer: {
									satellite: {
										DNSName: "iosatellite.tail140c22.ts.net.",
										Online: false,
									},
									book: {
										DNSName: "iobook.tail140c22.ts.net.",
										Online: true,
										sshHostKeys: ["ssh-ed25519 Qk9PSw=="],
									},
									box: {
										DNSName: "iobox.tail140c22.ts.net.",
										Online: true,
										sshHostKeys: ["ssh-ed25519 Qk9Y"],
									},
								},
							},
				),
			};
		},
		runCommandImpl: async (command) => {
			calls.push(command);
			return true;
		},
	};
});
afterEach(() => fs.rmSync(home, { recursive: true }));

// Guard must block all side effects even if a fleet manifest names a Debian host.
it.each([
	["unknown", "arch"],
	["axat-vps", "debian-server"],
	["io", "debian-server"],
])("refuses standalone fleet SSH on %s / %s without writes or commands", async (hostname, osType) => {
	expect(
		await configureFleetSsh({ ...options, hostname, osType, standalone: true }),
	).toBe(false);
	expect(warnings.join(" ")).toContain("Arch fleet host");
	expect(calls).toEqual([]);
	expect(fs.readdirSync(home)).toEqual([]);
});
it.each([
	"pc",
	"iobox",
	"iosatellite",
])("handles a missing fleet hostname on %s without side effects", async (deviceType) => {
	for (const standalone of [false, true]) {
		const result = configureFleetSsh({
			...options,
			hostname: "unknown",
			deviceType,
			standalone,
			throwOnFailure: true,
		});
		if (deviceType === "iosatellite")
			await expect(result).rejects.toThrow("Arch fleet hostname");
		else expect(await result).toBe(!standalone);
		expect(calls).toEqual([]);
		expect(fs.readdirSync(home)).toEqual([]);
	}
});
it("validates the fleet before any commands or writes", async () => {
	await expect(
		configureFleetSsh({ ...options, manifest: { tailnet: "bad" } }),
	).rejects.toThrow("Invalid fleet manifest");
	expect(calls).toEqual([]);
	expect(fs.readdirSync(home)).toEqual([]);
});

it.each(
	[
		{ BackendState: "Running", MagicDNSSuffix: "other.ts.net" },
		{ BackendState: "NeedsLogin", MagicDNSSuffix: "tail140c22.ts.net" },
		{ BackendState: "Stopped", MagicDNSSuffix: "tail140c22.ts.net" },
		{ BackendState: "Running" },
		"unreadable",
		"malformed",
		"throws",
	].flatMap((status) => [
		["pc", "io", status],
		["iobox", "iobox", status],
		["iosatellite", "iosatellite", status],
	]),
)("guards fleet preflight on %s (%#)", async (deviceType, hostname, status) => {
	options.captureCommandImpl = async (command) => {
		calls.push(command);
		if (status === "throws") throw new Error("Tailscale status unavailable");
		if (status === "unreadable") return { exitCode: 1, stdout: "" };
		if (status === "malformed") return { exitCode: 0, stdout: "{" };
		return { exitCode: 0, stdout: JSON.stringify(status) };
	};
	for (const standalone of [true, false]) {
		calls.length = 0;
		const result = configureFleetSsh({
			...options,
			hostname,
			deviceType,
			standalone,
			throwOnFailure: true,
		});
		if (deviceType === "iosatellite")
			await expect(result).rejects.toThrow(
				"Tailscale fleet verification failed",
			);
		else expect(await result).toBe(!standalone);
		expect(calls).toEqual(["tailscale status --json"]);
		expect(fs.readdirSync(home)).toEqual([]);
	}
	if (deviceType !== "iosatellite") {
		expect(warnings.join(" ")).toContain("Skipping fleet SSH");
		if (typeof status === "object")
			expect(warnings.join(" ")).toContain("tail140c22.ts.net");
	}
});

it.each([
	true,
	false,
])("verifies RunSSH and enables it only when needed (%s)", async (enabled) => {
	let runSSH = enabled;
	options.captureCommandImpl = async (command) => {
		calls.push(command);
		return {
			exitCode: 0,
			stdout: JSON.stringify(
				command === "tailscale debug prefs"
					? { RunSSH: runSSH }
					: {
							BackendState: "Running",
							MagicDNSSuffix: "tail140c22.ts.net",
							Peer: {
								satellite: {
									DNSName: "iosatellite.tail140c22.ts.net.",
									Online: false,
								},
								book: {
									DNSName: "iobook.tail140c22.ts.net.",
									Online: true,
									sshHostKeys: ["ssh-ed25519 Qk9PSw=="],
								},
								box: {
									DNSName: "iobox.tail140c22.ts.net.",
									Online: true,
									sshHostKeys: ["ssh-ed25519 Qk9Y"],
								},
							},
						},
			),
		};
	};
	options.runCommandImpl = async (command) => {
		calls.push(command);
		runSSH = true;
		return true;
	};
	expect(await configureFleetSsh(options)).toBe(true);
	expect(calls).toEqual([
		"tailscale status --json",
		"tailscale debug prefs",
		...(enabled ? [] : ["tailscale set --ssh", "tailscale debug prefs"]),
	]);
	expect(warnings).toEqual([]);
});

it.each([
	"stopped",
	"logged-out",
	"prefs-failed",
	"prefs-invalid",
	"set-failed",
	"unverified",
])("reports Tailscale SSH failure: %s", async (failure) => {
	options.captureCommandImpl = async (command) => {
		calls.push(command);
		if (command === "tailscale debug prefs") {
			return {
				exitCode: failure === "prefs-failed" ? 1 : 0,
				stdout: failure === "prefs-invalid" ? "{}" : '{"RunSSH":false}',
			};
		}
		return {
			exitCode: failure === "stopped" ? 1 : 0,
			stdout: JSON.stringify({
				BackendState: failure === "logged-out" ? "NeedsLogin" : "Running",
				MagicDNSSuffix: "tail140c22.ts.net",
				Peer: {
					satellite: {
						DNSName: "iosatellite.tail140c22.ts.net.",
						Online: false,
					},
				},
			}),
		};
	};
	options.runCommandImpl = async (command) => {
		calls.push(command);
		return failure !== "set-failed";
	};
	expect(await configureFleetSsh({ ...options, standalone: true })).toBe(false);
	expect(warnings.join(" ")).toContain("Tailscale SSH");
	expect(fs.readdirSync(home)).toEqual([]);
	if (
		["stopped", "logged-out", "prefs-failed", "prefs-invalid"].includes(failure)
	)
		expect(calls).not.toContain("tailscale set --ssh");
	if (["stopped", "logged-out"].includes(failure)) {
		expect(
			await configureFleetSsh({
				...options,
				hostname: "iobox",
				throwOnFailure: true,
			}),
		).toBe(true);
	} else {
		await expect(
			configureFleetSsh({ ...options, hostname: "iobox", standalone: true }),
		).rejects.toThrow("Tailscale SSH");
	}
});

it.each([
	undefined,
	"Host vps\n  HostName private.example\n  User custom\nMatch originalhost vps\n  Port 2222\n",
	"# user config\nInclude config.d/haoshoku-fleet\nHost private\n  User owner\n",
])("writes fleet blocks and preserves existing user configuration", async (existing) => {
	const sshDir = path.join(home, ".ssh");
	fs.mkdirSync(sshDir);
	const config = path.join(sshDir, "config");
	if (existing !== undefined)
		fs.writeFileSync(config, existing, { mode: 0o644 });
	const knownHosts = path.join(sshDir, "known_hosts");
	fs.writeFileSync(knownHosts, "user keys stay here\n");
	expect(await configureFleetSsh(options)).toBe(true);
	const fragment = path.join(sshDir, "config.d/haoshoku-fleet");
	const blocks = fs.readFileSync(fragment, "utf8");
	expect(blocks).toBe(
		[
			"Host iobook",
			"  HostName iobook.tail140c22.ts.net",
			"  User xzat",
			"  UserKnownHostsFile ~/.ssh/known_hosts_fleet",
			"  StrictHostKeyChecking yes",
			"",
			"Host iobox",
			"  HostName iobox.tail140c22.ts.net",
			"  User xzat",
			"  UserKnownHostsFile ~/.ssh/known_hosts_fleet",
			"  StrictHostKeyChecking yes",
			"",
			"Host iosatellite",
			"  HostName iosatellite.tail140c22.ts.net",
			"  User xzat",
			"  UserKnownHostsFile ~/.ssh/known_hosts_fleet",
			"  StrictHostKeyChecking yes",
			"",
			"Host axat-vps",
			"  HostName axat-vps.tail140c22.ts.net",
			"  User root",
			"  IdentityFile ~/.ssh/id_ed25519_vps",
			"  StrictHostKeyChecking accept-new",
			"",
		].join("\n"),
	);
	const expected = `Include config.d/haoshoku-fleet\n${(existing ?? "").replace("Include config.d/haoshoku-fleet\n", "")}`;
	expect(fs.readFileSync(config, "utf8")).toBe(expected);
	for (const file of [config, fragment])
		expect(fs.statSync(file).mode & 0o777).toBe(0o600);
	for (const dir of [sshDir, path.dirname(fragment)])
		expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
	expect(fs.readFileSync(knownHosts, "utf8")).toBe("user keys stay here\n");
	const before = [config, fragment].map(
		(file) => fs.statSync(file, { bigint: true }).mtimeNs,
	);
	expect(await configureFleetSsh(options)).toBe(true);
	expect(
		[config, fragment].map(
			(file) => fs.statSync(file, { bigint: true }).mtimeNs,
		),
	).toEqual(before);
	// Resolve the Include to this isolated fixture; ssh uses passwd HOME rather than env HOME.
	const resolvedConfig = path.join(home, "ssh-test-config");
	fs.writeFileSync(
		resolvedConfig,
		expected.replace("config.d/haoshoku-fleet", fragment),
	);
	const ssh = Bun.spawnSync(["ssh", "-G", "-F", resolvedConfig, "iobook"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(ssh.exitCode).toBe(0);
	const output = new TextDecoder().decode(ssh.stdout);
	expect(output).toContain("hostname iobook.tail140c22.ts.net\n");
	expect(output).toContain("user xzat\n");
	expect(output).toContain("stricthostkeychecking true\n");
	if (existing?.includes("Host vps")) {
		const vps = Bun.spawnSync(["ssh", "-G", "-F", resolvedConfig, "vps"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(vps.exitCode).toBe(0);
		const alias = new TextDecoder().decode(vps.stdout);
		expect(alias).toContain("hostname private.example\n");
		expect(alias).toContain("user custom\n");
		expect(alias).toContain("port 2222\n");
	}
});

it("moves an Include without a trailing newline while preserving surrounding blank lines", async () => {
	fs.mkdirSync(path.join(home, ".ssh"));
	const file = path.join(home, ".ssh/config");
	fs.writeFileSync(
		file,
		"\n# user settings\n\nHost vps\n  User custom\n\n  Include config.d/haoshoku-fleet",
	);
	expect(await configureFleetSsh(options)).toBe(true);
	expect(fs.readFileSync(file, "utf8")).toBe(
		"Include config.d/haoshoku-fleet\n\n# user settings\n\nHost vps\n  User custom\n\n",
	);
});

it.each([
	"config",
	"config.d/haoshoku-fleet",
	"known_hosts_fleet",
])("preserves a symlinked managed %s and updates its resolved target", async (relative) => {
	const file = path.join(home, ".ssh", relative);
	const target = path.join(home, "dotfiles", "ssh-file");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.mkdirSync(path.dirname(target));
	const old =
		relative === "config"
			? "Host private\n  User owner\n"
			: "stale managed data\n";
	fs.writeFileSync(target, old, { mode: 0o644 });
	const link = path.relative(path.dirname(file), target);
	fs.symlinkSync(link, file);
	expect(await configureFleetSsh(options)).toBe(true);
	expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
	expect(fs.readlinkSync(file)).toBe(link);
	const updated = fs.readFileSync(target, "utf8");
	if (relative === "config")
		expect(updated).toBe(
			"Include config.d/haoshoku-fleet\nHost private\n  User owner\n",
		);
	else if (relative === "config.d/haoshoku-fleet")
		expect(updated).toContain(
			"Host iobook\n  HostName iobook.tail140c22.ts.net\n",
		);
	else
		expect(updated).toBe(
			"iobook,iobook.tail140c22.ts.net ssh-ed25519 Qk9PSw==\niobox,iobox.tail140c22.ts.net ssh-ed25519 Qk9Y\n",
		);
	expect(fs.statSync(target).mode & 0o777).toBe(0o600);
	const before = fs.statSync(target, { bigint: true }).mtimeNs;
	expect(await configureFleetSsh(options)).toBe(true);
	expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
	expect(fs.statSync(target, { bigint: true }).mtimeNs).toBe(before);
});

it.each([
	"config",
	"config.d/haoshoku-fleet",
	"known_hosts_fleet",
])("reports and leaves a dangling managed %s link untouched", async (relative) => {
	const file = path.join(home, ".ssh", relative);
	const target = path.join(home, "missing-target");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.symlinkSync(target, file);
	expect(await configureFleetSsh(options)).toBe(false);
	expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
	expect(fs.readlinkSync(file)).toBe(target);
	expect(fs.existsSync(target)).toBe(false);
	expect(warnings.join(" ")).toContain("symlink");
	expect(warnings.join(" ")).toContain(file);
});

it.each([
	"pc",
	"iobox",
	"iosatellite",
])("keeps %s runtime failures strict after verified preflight", async (deviceType) => {
	const capture = options.captureCommandImpl;
	options.captureCommandImpl = async (command) =>
		command === "tailscale debug prefs"
			? { exitCode: 1, stdout: "" }
			: capture(command);
	const hostname = deviceType === "pc" ? "io" : deviceType;
	await expect(
		configureFleetSsh({
			...options,
			hostname,
			deviceType,
			throwOnFailure: true,
		}),
	).rejects.toThrow("Tailscale SSH");
	if (deviceType === "pc")
		expect(await configureFleetSsh({ ...options, hostname, deviceType })).toBe(
			false,
		);
	else
		await expect(
			configureFleetSsh({ ...options, hostname, deviceType }),
		).rejects.toThrow("Tailscale SSH");
	expect(fs.readdirSync(home)).toEqual([]);
});

it("keeps OS fleet setup separate from worker routing on reruns", async () => {
	const config = path.join(home, ".config");
	const legacy = path.join(config, "haoshoku/fleet-routing.json");
	expect(await configureFleetSsh(options)).toBe(true);
	expect(fs.existsSync(legacy)).toBe(false);
	const files = [
		legacy,
		`${legacy}.before-test`,
		path.join(config, "axstack/fleet-routing.json"),
	];
	for (const file of files) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "custom");
		fs.utimesSync(file, 1, 1);
	}
	const snapshot = () =>
		files.map((file) => {
			const stat = fs.statSync(file, { bigint: true });
			return [
				stat.ino,
				stat.ctimeNs,
				stat.mtimeNs,
				stat.mode,
				fs.readFileSync(file, "utf8"),
			];
		});
	const before = snapshot();
	expect(await configureFleetSsh(options)).toBe(true);
	expect(snapshot()).toEqual(before);
	expect(fs.readdirSync(path.dirname(legacy)).sort()).toEqual([
		"fleet-routing.json",
		"fleet-routing.json.before-test",
	]);
	for (const retired of [
		"configs/fleet-routing.json",
		"src/helpers/configure_fleet_routing.js",
		"src/helpers/fleet_routing_policy.js",
	])
		expect(fs.existsSync(path.resolve(import.meta.dir, "..", retired))).toBe(
			false,
		);
});

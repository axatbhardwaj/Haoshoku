import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	doctorExitCode,
	formatDoctorReport,
	runOmarchyDoctor,
} from "../src/helpers/omarchy_doctor.js";

const projectRoot = path.resolve(import.meta.dir, "..");
const repo = (...parts) => path.join(projectRoot, ...parts);
const bar = JSON.parse(
	fs.readFileSync(repo("configs/omarchy/bar.json"), "utf8"),
);
const catalog = JSON.parse(
	fs.readFileSync(repo("common/omarchy-plugins.json"), "utf8"),
);
const swaps = JSON.parse(
	fs.readFileSync(repo("configs/omarchy/keybinding-swaps.json"), "utf8"),
).swaps;

/** The doctor's whole command surface; anything else fails the test. */
const ALLOWED = new Set([
	"omarchy version",
	"omarchy icons current",
	"omarchy icons list",
	"omarchy plugin list --json",
	"systemctl --user is-active hyprmoncfgd.service",
	"hyprctl configerrors",
]);
const ALLOWED_PREFIXES = [
	"omarchy bar position",
	"omarchy bar background",
	"omarchy bar get",
];

const WRITE =
	/^(?:write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp|symlink|link|chmod|chown|truncate|utimes|futimes|lchown|lutimes|open|createWriteStream)/;

/** fs whose every mutating method throws, so any write fails the test. */
const readOnlyFs = new Proxy(fs, {
	get(target, property, receiver) {
		if (typeof property === "string" && WRITE.test(property)) {
			return () => {
				throw new Error(`omarchy doctor attempted fs.${property}`);
			};
		}
		return Reflect.get(target, property, receiver);
	},
});

const CAPABILITY_BINARIES = [
	"omarchy",
	"omarchy-bar",
	"omarchy-plugin-list",
	"omarchy-plugin-disable",
	"omarchy-icons-list",
	"omarchy-icons-current",
	"omarchy-icons-set",
	"omarchy-launch-files",
	"omarchy-launch-files-cwd",
	"folio",
	"omarchy-hyprland-monitor-scaling",
	"omarchy-hyprland-monitor-resolution",
	"omarchy-hyprland-monitor-rotate",
	"omarchy-hyprland-monitor-layout",
];

const temporary = [];
afterEach(() => {
	for (const dir of temporary.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

function write(file, contents) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, contents);
}

function healthyShell() {
	const layout = Object.fromEntries(
		Object.entries(bar.widgets).map(([section, ids]) => [
			section,
			ids.map((id) => (bar.settings[id] ? { id, ...bar.settings[id] } : id)),
		]),
	);
	return { version: 1, bar: { position: "top", background: "glassy", layout } };
}

function healthyPlugins() {
	const ids = new Set([
		...catalog.map(({ id }) => id),
		...Object.values(bar.widgets).flat(),
	]);
	return [...ids].map((id) => ({ id, enabled: true }));
}

/** A desktop home that matches the repo exactly, plus a stock Omarchy tree. */
function fixture({ deviceType = "pc" } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-doctor-"));
	temporary.push(root);
	const home = path.join(root, "home");
	const omarchyPath = path.join(root, "omarchy");
	const hypr = path.join(home, ".config", "hypr");
	if (deviceType === "pc" || deviceType === "laptop") {
		write(
			path.join(hypr, "hyprland.lua"),
			'require("default.hypr.main")\nrequire("hypr.haoshoku.bindings")\nrequire("hypr.haoshoku.workspaces")\n',
		);
		for (const name of ["bindings.lua", "workspaces.lua"]) {
			write(
				path.join(hypr, "haoshoku", name),
				fs.readFileSync(repo("configs/omarchy/haoshoku", name)),
			);
		}
		write(
			path.join(home, ".config", "omarchy", "shell.json"),
			JSON.stringify(healthyShell(), null, 2),
		);
	}
	const literals = swaps
		.filter((swap) => !swap.config_file.endsWith("dictation.lua"))
		.map((swap) => swap.previous_binding);
	write(
		path.join(omarchyPath, "default", "hypr", "bindings.lua"),
		`${literals.join("\n")}\n`,
	);
	const outputs = {
		"omarchy version": { exitCode: 0, stdout: "4.6.0-1\n" },
		"omarchy icons list": { exitCode: 0, stdout: "Papercraft\nYaru\n" },
		"omarchy icons current": { exitCode: 0, stdout: "Papercraft\n" },
		"omarchy plugin list --json": {
			exitCode: 0,
			stdout: JSON.stringify(healthyPlugins()),
		},
		"systemctl --user is-active hyprmoncfgd.service": {
			exitCode: 3,
			stdout: "inactive\n",
		},
		"hyprctl configerrors": { exitCode: 0, stdout: "" },
	};
	const calls = [];
	const binaries = new Set(CAPABILITY_BINARIES);
	const runImpl = async (argv, options = {}) => {
		const command = argv.join(" ");
		calls.push({ command, env: options.env });
		if (
			!ALLOWED.has(command) &&
			!ALLOWED_PREFIXES.some((p) => command.startsWith(p))
		) {
			throw new Error(
				`omarchy doctor ran a non-allowlisted command: ${command}`,
			);
		}
		return { stderr: "", ...(outputs[command] ?? { exitCode: 1, stdout: "" }) };
	};
	const run = (overrides = {}) =>
		runOmarchyDoctor({
			home,
			projectRoot,
			omarchyPath,
			fsImpl: readOnlyFs,
			runImpl,
			whichImpl: (binary) =>
				binaries.has(binary) ? `/usr/bin/${binary}` : null,
			env: { PATH: "/usr/bin", HYPRLAND_INSTANCE_SIGNATURE: "sig" },
			deviceType,
			...overrides,
		});
	return { root, home, hypr, omarchyPath, outputs, calls, binaries, run };
}

const shellPath = (f) => path.join(f.home, ".config", "omarchy", "shell.json");
const editShell = (f, edit) => {
	const shell = JSON.parse(fs.readFileSync(shellPath(f), "utf8"));
	edit(shell);
	fs.writeFileSync(shellPath(f), JSON.stringify(shell));
};
const classes = (findings) => findings.map((finding) => finding.class);
const only = (findings, cls) =>
	findings.filter((finding) => finding.class === cls);

describe("runOmarchyDoctor on a desktop", () => {
	it("reports nothing for a desktop that matches the repo and exits 0", async () => {
		const f = fixture();
		const { findings } = await f.run();

		expect(findings).toEqual([]);
		expect(doctorExitCode(findings)).toBe(0);
		expect(f.calls.map((call) => call.command)).toContain(
			"hyprctl configerrors",
		);
	});

	it("routes every command through the system OMARCHY_PATH", async () => {
		const f = fixture();
		await f.run();

		expect(f.calls.length).toBeGreaterThan(0);
		for (const call of f.calls) {
			expect(call.env?.OMARCHY_PATH, call.command).toBe("/usr/share/omarchy");
		}
	});

	it("skips a non-Omarchy host cleanly without running anything", async () => {
		const f = fixture();
		f.binaries.clear();
		const { findings } = await f.run();

		expect(findings).toEqual([]);
		expect(f.calls).toEqual([]);
		expect(doctorExitCode(findings)).toBe(0);
	});

	it("is broken below Omarchy 4.6 and when the version probe fails", async () => {
		const f = fixture();
		f.outputs["omarchy version"] = { exitCode: 0, stdout: "4.5.2\n" };
		const old = await f.run();
		expect(old.findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "version" }),
		);
		expect(doctorExitCode(old.findings)).toBe(1);

		f.outputs["omarchy version"] = { exitCode: 1, stdout: "" };
		const failed = await f.run();
		expect(failed.findings).toContainEqual(
			expect.objectContaining({ class: "broken", area: "version" }),
		);
	});
});

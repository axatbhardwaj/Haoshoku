import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordNextStep, startRunLog } from "../src/common/run_log.js";
import { log, runCommand, runCommandCapture } from "../src/common/utils.js";

const roots = [];
afterEach(() => {
	for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true });
});
function begin(options = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "log-command-"));
	roots.push(root);
	return startRunLog({ version: "12.1.0", env: { HOME: root }, ...options });
}
function stream(chunks) {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks)
				controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	});
}
function child(exitCode, stdout = [], stderr = []) {
	return () => ({
		exited: Promise.resolve(exitCode),
		stdout: stream(stdout),
		stderr: stream(stderr),
	});
}
function content(run) {
	return fs.readFileSync(run.path, "utf8");
}

test("records both runners' command, exit, duration and redacted failure diagnostics", async () => {
	const run = begin();
	const chunks = Array.from({ length: 80 }, (_, i) => `line ${i + 1}\n`);
	expect(
		await runCommand("false", {
			log: false,
			check: false,
			stdout: "ignore",
			stderr: "ignore",
			spawnImpl: child(7, chunks, ["ghp_", "private123\n"]),
		}),
	).toBe(false);
	const captured = await runCommandCapture("true", {
		spawnImpl: child(0, ["\ufeffexact\n"], []),
	});
	expect(captured).toEqual({
		exitCode: 0,
		stdout: "\ufeffexact\n",
		stderr: "",
		failed: false,
	});
	const text = content(run);
	expect(text).toContain("Command: false\nExit: 7\nDuration:");
	expect(text).toContain("Command: true\nExit: 0\nDuration:");
	expect(text).toMatch(/Duration: \d+(?:\.\d+)? ms/);
	expect(text).toContain("line 31\n");
	expect(text).toContain("line 80\n");
	expect(text).not.toContain("line 30\n");
	expect(text).toContain("Stderr:\n[REDACTED]");
	expect(text).not.toContain("private123");
});

test("caps huge output while draining streams and preserving command results", async () => {
	const run = begin();
	const result = await runCommandCapture("false", {
		spawnImpl: child(
			9,
			["x".repeat(100_000)],
			["token=private123 ", "e".repeat(100_000)],
		),
	});
	expect(result.exitCode).toBe(9);
	expect(result.stdout.length).toBe(100_000);
	const text = content(run);
	expect(text.length).toBeLessThan(35_000);
	expect(text).toContain("[output capped]");
	expect(text).not.toContain("private123");
});

test("spawn errors are recorded as failures with exit 127", async () => {
	const run = begin();
	const result = await runCommand("false", {
		returnExitCode: true,
		spawnImpl: () => {
			throw new Error("Cannot spawn: tskey-auth-private123");
		},
	});
	expect(result).toBe(127);
	expect(content(run)).toContain("Exit: 127");
	expect(content(run)).toContain("Cannot spawn: [REDACTED]");
	expect(content(run)).not.toContain("private123");
});

test("every log level reaches the file without ANSI or credentials", () => {
	const run = begin();
	for (const level of ["info", "success", "warning", "error", "dim"])
		log[level](`\u001b[31m${level}: Bearer private123\u001b[0m`);
	const text = content(run);
	for (const level of ["info", "success", "warning", "error", "dim"])
		expect(text).toContain(`[${level}] ${level}: Bearer [REDACTED]`);
	expect(text).not.toContain("private123");
	expect(text).not.toContain("\u001b");
});

test("summary counts repeated command failures, avoids duplicate runner errors and names steps", async () => {
	const run = begin();
	for (let i = 0; i < 2; i++)
		await runCommand("false", {
			spawnImpl: child(3),
			check: true,
			stdout: "ignore",
			stderr: "ignore",
		});
	log.error("setup step failed");
	const lines = [];
	run.finish?.(1, (message) => lines.push(message));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("3 failed commands/steps:");
	expect(lines[0]).toContain("false");
	expect(lines[0]).toContain("setup step failed");
	expect(lines[0]).toContain(run.path);
	run.finish?.(1, (message) => lines.push(message));
	expect(lines).toHaveLength(1);
});

test("log files have mode 0600 even under a restrictive umask", () => {
	const run = begin({
		fsImpl: {
			...fs,
			openSync: (...args) => {
				const original = process.umask(0o777);
				try {
					return fs.openSync(...args);
				} finally {
					process.umask(original);
				}
			},
		},
	});
	expect(fs.statSync(run.path).mode & 0o777).toBe(0o600);
});

test("forwards stdout and stderr before child exit and keeps stdin usable", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-command-"));
	roots.push(root);
	const utilsPath = path.resolve("src/common/utils.js");
	const loggerPath = path.resolve("src/common/run_log.js");
	const inner = `
		process.stdout.write("stdout-ready");
		process.stderr.write("stderr-ready");
		setTimeout(() => process.exit(7), 3000);
		process.stdin.once("data", () => process.exit(3));
		process.stdin.resume();
	`;
	const worker = `
		import { runCommand } from ${JSON.stringify(utilsPath)};
		import { startRunLog } from ${JSON.stringify(loggerPath)};
		const run = startRunLog({ version: "12.1.0" });
		const result = await runCommand([process.execPath, "--eval", ${JSON.stringify(inner)}], { log: false });
		console.log("RESULT=" + result + " LOG=" + run.path);
	`;
	const proc = Bun.spawn([process.execPath, "--eval", worker], {
		env: { ...process.env, HOME: root, XDG_STATE_HOME: root },
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	let exited = false;
	proc.exited.then(() => {
		exited = true;
	});
	const stdout = proc.stdout.getReader();
	const stderr = proc.stderr.getReader();
	let timer;
	try {
		const ready = await Promise.race([
			Promise.all([stdout.read(), stderr.read()]),
			new Promise((resolve) => {
				timer = setTimeout(() => resolve(null), 1500);
			}),
		]);
		expect(ready).not.toBeNull();
		expect(new TextDecoder().decode(ready[0].value)).toContain("stdout-ready");
		expect(new TextDecoder().decode(ready[1].value)).toContain("stderr-ready");
		expect(exited).toBe(false);
		proc.stdin.write("continue\n");
		proc.stdin.end();
		expect(await proc.exited).toBe(0);
		const files = fs.readdirSync(path.join(root, "haoshoku/logs"));
		const text = fs.readFileSync(
			path.join(root, "haoshoku/logs", files[0]),
			"utf8",
		);
		expect(text).toContain("Exit: 3");
		expect(text).toContain("stdout-ready");
		expect(text).toContain("stderr-ready");
	} finally {
		clearTimeout(timer);
		proc.stdin.end();
		await proc.exited;
		stdout.releaseLock();
		stderr.releaseLock();
	}
});

test("retention failures leave the fresh log writable and continue pruning", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "retention-error-"));
	roots.push(root);
	const dir = path.join(root, "haoshoku/logs");
	fs.mkdirSync(dir, { recursive: true });
	for (let day = 1; day <= 22; day++)
		fs.writeFileSync(
			path.join(
				dir,
				`2025-01-${String(day).padStart(2, "0")}T00-00-00.000Z.log`,
			),
			"old",
		);
	const attempts = [];
	const run = startRunLog({
		version: "12.1.0",
		env: { HOME: root, XDG_STATE_HOME: root },
		fsImpl: {
			...fs,
			unlinkSync(file) {
				attempts.push(file);
				if (file.endsWith("01T00-00-00.000Z.log"))
					throw new Error("busy old log");
				fs.unlinkSync(file);
			},
		},
	});
	log.info("still logging");
	expect(content(run)).toContain("Haoshoku 12.1.0");
	expect(content(run)).toContain("still logging");
	expect(attempts).toHaveLength(3);
	expect(fs.existsSync(path.join(dir, "2025-01-02T00-00-00.000Z.log"))).toBe(
		false,
	);
});

async function withTerminal(isTTY, action) {
	const descriptors = [process.stdin, process.stdout].map((stream) =>
		Object.getOwnPropertyDescriptor(stream, "isTTY"),
	);
	try {
		for (const stream of [process.stdin, process.stdout])
			Object.defineProperty(stream, "isTTY", {
				value: isTTY,
				configurable: true,
			});
		return await action();
	} finally {
		for (const [index, stream] of [process.stdin, process.stdout].entries()) {
			if (descriptors[index])
				Object.defineProperty(stream, "isTTY", descriptors[index]);
			else delete stream.isTTY;
		}
	}
}

test.each([
	true,
	false,
])("spawns command argv directly without script or a shell (TTY=%s)", async (isTTY) => {
	begin();
	await withTerminal(isTTY, async () => {
		const argv = ["example-command", "it's", "back\\slash", "$literal"];
		let spawned;
		expect(
			await runCommand(argv, {
				log: false,
				env: { ...process.env, SHELL: "/missing-login-shell" },
				spawnImpl: (args) => {
					spawned = args;
					return child(0)();
				},
			}),
		).toBe(true);
		expect(spawned).toEqual(argv);
	});
});

test.each([
	true,
	false,
])("inherits stdin while piping output (TTY=%s)", async (isTTY) => {
	begin();
	await withTerminal(isTTY, async () => {
		let stdio;
		expect(
			await runCommand(["example-command"], {
				log: false,
				spawnImpl: (_args, options) => {
					stdio = options;
					return child(0)();
				},
			}),
		).toBe(true);
		expect(stdio.stdin).toBe("inherit");
		expect(stdio.stdout).toBe("pipe");
		expect(stdio.stderr).toBe("pipe");
	});
});

test.each([
	true,
	false,
])("logs each failure output stream once (TTY=%s)", async (isTTY) => {
	await withTerminal(isTTY, async () => {
		const run = begin();
		expect(
			await runCommand(["example-command"], {
				log: false,
				spawnImpl: child(
					3,
					["unique-stdout-diagnostic\n"],
					["unique-stderr-diagnostic\n"],
				),
			}),
		).toBe(false);
		const text = content(run);
		expect(text.split("unique-stdout-diagnostic")).toHaveLength(2);
		expect(text.split("unique-stderr-diagnostic")).toHaveLength(2);
		expect(text).toContain("Stdout (last 50 lines):\nunique-stdout-diagnostic");
		expect(text).toContain("Stderr:\nunique-stderr-diagnostic");
	});
});

async function captureConsole(action) {
	const lines = [];
	const original = { log: console.log, error: console.error };
	console.log = console.error = (...args) =>
		lines.push(args.map((arg) => Bun.inspect(arg)).join(" "));
	try {
		await action();
	} finally {
		Object.assign(console, original);
	}
	return lines.join("\n");
}

test.each([
	[["tool", "--token", "SYNTH_VAL", "--password", "SYNTH_VAL", "keep"], "keep"],
	[["tool", "--password=SYNTH_VAL SYNTH_VAL", "keep"], "keep"],
	[["tool", "--env=API_TOKEN=SYNTH_VAL SYNTH_VAL", "keep"], "keep"],
	[["tool", "https://u:SYNTH_VAL@h.test/?token=SYNTH_VAL", "keep"], "keep"],
	["tool keep --token SYNTH_VAL", "tool keep"],
	['tool keep --password "a SYNTH_VAL"', "tool keep"],
])("formats command names for %j", async (command, kept) => {
	const run = begin();
	const printed = await captureConsole(async () => {
		await runCommand(command, {
			check: true,
			stdout: "ignore",
			stderr: "ignore",
			spawnImpl: child(4),
		});
		await runCommandCapture(command, { spawnImpl: child(5) });
		run.finish(1);
	});
	for (const text of [printed, content(run), run.failures.join("\n")]) {
		expect(text).toContain(kept);
		expect(text).toContain("[REDACTED]");
		expect(text).not.toContain("SYNTH_VAL");
	}
	expect(printed).toContain("Executing: ");
	expect(printed).toContain("failed with exit code 4");
});

test("formats spawn errors before printing them", async () => {
	const run = begin();
	const printed = await captureConsole(() =>
		runCommand("tool --token SYNTH_VAL", {
			spawnImpl: () => {
				throw new Error("cannot start tool: token=SYNTH_VAL");
			},
		}),
	);
	expect(printed).toContain("cannot start tool: token=[REDACTED]");
	expect(printed).not.toContain("SYNTH_VAL");
	expect(content(run)).not.toContain("SYNTH_VAL");
});

test("summary formats the fallback step and next steps", async () => {
	const run = begin({ argv: ["bun", "cli", "--token=SYNTH_VAL"] });
	recordNextStep("sign-in", "Run tool --password SYNTH_VAL again");
	const printed = await captureConsole(async () => run.finish(2));
	expect(printed).toContain("--token=[REDACTED] (exit 2)");
	expect(printed).toContain("Run tool --password [REDACTED] again");
	expect(`${printed}${content(run)}`).not.toContain("SYNTH_VAL");
});

const filler = (count) =>
	Array.from({ length: count }, (_, i) => `SYNTH_VAL part ${i}\n`);

test.each([
	["a quoted field", ['token="first\n', ...filler(8000)], false],
	["a continued field", ["password=first\\\n", ...filler(8000)], false],
	[
		"a long quoted line",
		['token="', "SYNTH_VAL".repeat(9000), "\nSYNTH_VAL\n"],
		false,
	],
	[
		"a split label",
		[
			"x".repeat(65_530),
			" tok",
			'en="',
			"SYNTH_VAL".repeat(9000),
			"\nSYNTH_VAL\n",
		],
		false,
	],
	[
		"a label before its value",
		[
			`${"y".repeat(99)}\n`,
			"token:\n",
			`SYNTH_VAL${"z".repeat(65_520)}\n`,
			"end\n",
		],
		false,
	],
	[
		"finished fields",
		["token=SYNTH_VAL\n", ...Array(8000).fill("plain row\n"), "last row\n"],
		true,
	],
	["a long plain line", ["x".repeat(200_000), "\nlast row\n"], true],
	[
		"carriage returns",
		[...Array(8000).fill("progress 1%\r"), "last row\n"],
		true,
	],
])("bounds piped output with %s", async (_name, chunks, kept) => {
	for (const streams of [
		[chunks, []],
		[[], chunks],
	]) {
		const run = begin();
		await runCommand(["tool"], {
			log: false,
			stdout: "ignore",
			stderr: "ignore",
			spawnImpl: child(6, ...streams),
		});
		const text = content(run);
		// Stdout keeps its last 50 lines, which can drop the leading notice.
		if (streams[1] === chunks) expect(text).toContain("[output capped]");
		expect(text).not.toContain("SYNTH_VAL");
		expect(text.includes("[remaining output withheld]")).toBe(!kept);
		if (kept && streams[0] === chunks) expect(text).toContain("last row");
	}
});

test("a real run keeps diagnostics readable with formatted fields", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "log-home-"));
	roots.push(root);
	const script = `
		process.stdout.write("starting step\\n" + JSON.stringify({ token: "SYNTH_A" }) + "\\nstep two\\n");
		process.stdout.write("API_TOKEN=SYNTH_B\\0SHELL=/bin/sh\\0\\n");
		process.stderr.write("fetch https://u:SYNTH_C@1@host.test/x failed\\n");
		process.stderr.write("password='SYNTH_D\\nSYNTH_E'\\n");
		process.exit(3);
	`;
	fs.writeFileSync(path.join(root, "step.js"), script);
	const worker = `
		import { log, runCommand, runCommandCapture } from ${JSON.stringify(path.resolve("src/common/utils.js"))};
		import { recordNextStep, startRunLog } from ${JSON.stringify(path.resolve("src/common/run_log.js"))};
		const run = startRunLog({ version: "test", argv: ["bun", "cli", "--token", "SYNTH_F"] });
		const step = ${JSON.stringify(path.join(root, "step.js"))};
		await runCommand([process.execPath, step, "--password", "SYNTH_G"], { check: true, stdout: "ignore", stderr: "ignore" });
		await runCommand(process.execPath + " " + step + " --token SYNTH_H", { check: true, stdout: "ignore", stderr: "ignore" });
		await runCommandCapture([process.execPath, step, "--token=SYNTH_I"]);
		await runCommand(["/missing/tool", "--token", "SYNTH_J"]);
		log.error("setup stopped: password=SYNTH_K");
		recordNextStep("retry", "Retry with --token SYNTH_L");
		run.finish(1, (line) => console.log("SUMMARY " + line));
	`;
	const env = { ...process.env, HOME: root };
	delete env.XDG_STATE_HOME;
	const proc = Bun.spawn([process.execPath, "--eval", worker], {
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exitCode, stdout] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	expect(exitCode).toBe(0);
	const dir = path.join(root, ".local/state/haoshoku/logs");
	const names = fs.readdirSync(dir);
	expect(names).toHaveLength(1);
	const text = fs.readFileSync(path.join(dir, names[0]), "utf8");
	expect(text.match(/SYNTH_[A-L]/g)).toBeNull();
	expect(stdout.match(/SYNTH_[A-L]/g)).toBeNull();
	for (const value of [
		"starting step",
		"step two",
		"SHELL=/bin/sh",
		"@host.test/x failed",
		"Exit: 3",
		"Exit: 127",
		"setup stopped: password=[REDACTED]",
		"Retry with --token [REDACTED]",
	])
		expect(text).toContain(value);
	expect(stdout).toContain("SUMMARY");
});

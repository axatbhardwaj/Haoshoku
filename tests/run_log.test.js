import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactLog } from "../src/common/run_log.js";

const packageVersion = JSON.parse(
	fs.readFileSync(path.join(import.meta.dir, "../package.json"), "utf8"),
).version;

test("test files do not hard-code the current package version", () => {
	const files = fs.readdirSync(import.meta.dir, { recursive: true });
	expect(
		files.filter(
			(file) =>
				/\.test\.[^/]+$/.test(file) &&
				fs
					.readFileSync(path.join(import.meta.dir, file), "utf8")
					.includes(packageVersion),
		),
	).toEqual([]);
});

const roots = [];
afterEach(() => {
	for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true });
});
function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "run-log-"));
	roots.push(root);
	return {
		root,
		dir: path.join(root, "haoshoku/logs"),
		env: { ...process.env, HOME: root, XDG_STATE_HOME: root, FORCE_COLOR: "1" },
	};
}
async function cli(f, args = ["--gaming-steam-autostart", "enabled"]) {
	const child = Bun.spawn([process.execPath, "haoshoku.js", ...args], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}
function readLog(f) {
	const names = fs.existsSync(f.dir) ? fs.readdirSync(f.dir) : [];
	expect(names.length).toBe(1);
	return {
		file: path.join(f.dir, names[0]),
		text: fs.readFileSync(path.join(f.dir, names[0]), "utf8"),
	};
}

test("setup creates a private UTC log with device and invocation metadata", async () => {
	const f = fixture();
	expect((await cli(f)).exitCode).toBe(0);
	const { file, text } = readLog(f);
	expect(path.basename(file)).toMatch(
		/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.log$/,
	);
	expect(fs.statSync(f.dir).mode & 0o777).toBe(0o700);
	expect(fs.statSync(file).mode & 0o777).toBe(0o600);
	for (const value of [
		`Haoshoku ${packageVersion}`,
		"--gaming-steam-autostart",
		"Date:",
		"OS NAME:",
		"OS VERSION:",
		"Omarchy:",
		"Kernel:",
		"Arch:",
		"Runtime: source",
	])
		expect(text).toContain(value);
});

for (const secret of [
	"ghp_private123",
	"gho_private123",
	"github_pat_private123",
	"sk-private-123",
	"tskey-auth-private123",
	"Bearer private123",
	"password=private123",
	"TOKEN=private123",
	"https://api.test/?token=private123&ok=1",
	"https://login.tailscale.com/a/private123",
]) {
	test(`redacts ${secret.split(/[=_-]/)[0]} before writing`, () => {
		const text = redactLog(secret);
		expect(text).not.toContain("private123");
		expect(text).not.toContain("private-123");
		expect(text).toContain("[REDACTED]");
	});
}

test("captures log.* errors and strips ANSI", async () => {
	const f = fixture();
	const result = await cli(f, ["--gaming-steam-autostart", "invalid"]);
	expect(result.exitCode).toBe(1);
	const { text } = readLog(f);
	expect(text).toContain("invalid");
	expect(text).toContain("error");
	expect(text).not.toContain("\u001b");
});

test("retains 20 exact-pattern logs and preserves unrelated files and symlinks", async () => {
	const f = fixture();
	fs.mkdirSync(f.dir, { recursive: true });
	for (let day = 1; day <= 22; day++)
		fs.writeFileSync(
			path.join(
				f.dir,
				`2025-01-${String(day).padStart(2, "0")}T00-00-00.000Z.log`,
			),
			"old",
		);
	fs.writeFileSync(path.join(f.dir, "notes.log"), "keep");
	fs.symlinkSync(
		path.join(f.root, "outside"),
		path.join(f.dir, "2024-01-01T00-00-00.000Z.log"),
	);
	await cli(f);
	expect(fs.readdirSync(f.dir).length).toBe(22);
	expect(fs.existsSync(path.join(f.dir, "2025-01-01T00-00-00.000Z.log"))).toBe(
		false,
	);
	expect(fs.readFileSync(path.join(f.dir, "notes.log"), "utf8")).toBe("keep");
	expect(
		fs
			.lstatSync(path.join(f.dir, "2024-01-01T00-00-00.000Z.log"))
			.isSymbolicLink(),
	).toBe(true);
});

test("unwritable state warns once and preserves the run result", async () => {
	const f = fixture();
	const blocked = path.join(f.root, "blocked");
	fs.writeFileSync(blocked, "not a directory");
	f.env.XDG_STATE_HOME = blocked;
	const result = await cli(f, ["--gaming-steam-autostart", "invalid"]);
	expect(result.exitCode).toBe(1);
	expect(
		`${result.stdout}${result.stderr}`.match(/Run logging unavailable/g)
			?.length,
	).toBe(1);
});

test("redacts credentials in the on-disk header without damaging safe argv", async () => {
	const f = fixture();
	await cli(f, [
		"--gaming-steam-autostart",
		"invalid",
		"password=private123",
		"safe-value",
	]);
	const { text } = readLog(f);
	expect(text).not.toContain("private123");
	expect(text).toContain("[REDACTED]");
	expect(text).toContain("safe-value");
});

test("end summary reports named failed steps and the log path even on explicit exit", async () => {
	const f = fixture();
	const result = await cli(f, ["--scripts", "--audio"]);
	const { file } = readLog(f);
	expect(result.exitCode).toBe(2);
	expect(result.stdout).toContain("1 failed command/step:");
	expect(result.stdout).toContain("mutually exclusive");
	expect(result.stdout).toContain(file);
});

test("clean runs end with one dim log-path line", async () => {
	const f = fixture();
	const result = await cli(f);
	const { file } = readLog(f);
	expect(result.stdout).toContain(`Log: ${file}`);
	expect(result.stdout.match(/Log:/g)?.length).toBe(1);
	expect(result.stdout).not.toContain("failed command");
});

test("--share-log selects the previous run and falls back to manual instructions", async () => {
	const f = fixture();
	await cli(f);
	const { file } = readLog(f);
	const result = await cli(f, ["--share-log"]);
	expect(result.exitCode).toBe(0);
	expect(result.stdout).toContain(`Send this log to your agent: ${file}`);
	expect(result.stdout).toContain("attach");
});

test("--share-log accepts an explicit path with spaces and handles missing logs", async () => {
	const f = fixture();
	const file = path.join(f.root, "chosen log.log");
	fs.writeFileSync(file, "sanitized log");
	const result = await cli(f, ["--share-log", file]);
	expect(result.exitCode).toBe(0);
	expect(result.stdout).toContain(file);
	const missing = await cli(f, [
		"--share-log",
		path.join(f.root, "missing.log"),
	]);
	expect(missing.exitCode).toBe(1);
	expect(missing.stderr).toContain("No readable run log");
});

test("--share-log is mutually exclusive with setup flags", async () => {
	const f = fixture();
	const result = await cli(f, ["--share-log", "--scripts"]);
	expect(result.exitCode).toBe(2);
	expect(result.stderr).toContain("mutually exclusive");
});

test("quoted credential values are redacted even inside serialized argv", async () => {
	const secret = 'PASSWORD="private value"';
	expect(redactLog(secret)).not.toContain("private value");
	expect(redactLog(JSON.stringify(secret))).not.toContain("private value");
	const f = fixture();
	await cli(f, ["--gaming-steam-autostart", "invalid", secret]);
	expect(readLog(f).text).not.toContain("private value");
});

test("a normal run never invokes the sharing helper", async () => {
	const f = fixture();
	const cliPath = path.resolve("haoshoku.js");
	const helperPath = path.resolve("src/helpers/share_log.js");
	const script = `
		import { mock } from "bun:test";
		mock.module(${JSON.stringify(helperPath)}, () => ({ shareLog: async () => { console.log("UPLOAD_CALLED"); return true; } }));
		process.argv = [process.execPath, ${JSON.stringify(cliPath)}, "--gaming-steam-autostart", "enabled"];
		await import(${JSON.stringify(cliPath)});
	`;
	const result = Bun.spawnSync([process.execPath, "--eval", script], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(result.exitCode).toBe(0);
	expect(new TextDecoder().decode(result.stdout)).not.toContain(
		"UPLOAD_CALLED",
	);
	expect(
		JSON.parse(
			fs.readFileSync(
				path.join(f.root, ".config/haoshoku/gaming.json"),
				"utf8",
			),
		).steamAutostart,
	).toBe(true);
});

for (const args of [
	["--help"],
	["-h"],
	["--version"],
	["-V"],
	["--share-log"],
]) {
	test(`${args[0]} does not create or rotate logs`, async () => {
		const f = fixture();
		fs.mkdirSync(f.dir, { recursive: true });
		for (let day = 1; day <= 20; day++)
			fs.writeFileSync(
				path.join(
					f.dir,
					`2025-01-${String(day).padStart(2, "0")}T00-00-00.000Z.log`,
				),
				`log ${day}`,
			);
		const before = fs
			.readdirSync(f.dir)
			.map((name) => [name, fs.readFileSync(path.join(f.dir, name), "utf8")]);
		const result = await cli(f, args);
		expect(result.exitCode).toBe(0);
		expect(
			fs
				.readdirSync(f.dir)
				.map((name) => [name, fs.readFileSync(path.join(f.dir, name), "utf8")]),
		).toEqual(before);
		expect(result.stdout).not.toContain("failed command");
		if (args[0] === "--version" || args[0] === "-V")
			expect(result.stdout).toBe(`${packageVersion}\n`);
		if (args[0] === "--share-log")
			expect(result.stdout).toContain("2025-01-20T00-00-00.000Z.log");
	});
}

for (const secret of [
	"ghs_private123",
	"ghu_private123",
	"ghr_private123",
	"token: private123",
	"token=private123",
	"--token private123",
	"--token=private123",
	"--password private123",
	"https://user:private123@example.test/path",
]) {
	test(`redacts additional credential form ${secret.split(/[ :=]/)[0]}`, () => {
		const text = redactLog(secret);
		expect(text).not.toContain("private123");
		expect(text).toContain("[REDACTED]");
	});
}

test("redacts separate credential flag values inside serialized argv", () => {
	const text = redactLog(
		JSON.stringify([
			"program",
			"--token",
			"private123",
			"--password",
			"other-secret",
			"--safe",
			"keep",
		]),
	);
	expect(text).not.toContain("private123");
	expect(text).not.toContain("other-secret");
	expect(text).toContain("keep");
	expect(text).toContain("[REDACTED]");
});

test("standalone --axstack-check neither creates nor prunes run logs", async () => {
	const f = fixture();
	const check = async () => {
		const result = await cli(f, ["--axstack-check"]);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain("shim: missing");
	};
	await check();
	expect(fs.readdirSync(f.root)).toEqual([]);

	fs.mkdirSync(f.dir, { recursive: true });
	for (let i = 10; i < 30; i++) {
		fs.writeFileSync(path.join(f.dir, `2026-01-${i}T00-00-00.000Z.log`), "");
	}
	const before = fs.readdirSync(f.dir);
	await check();
	expect(fs.readdirSync(f.dir)).toEqual(before);
});

test("conflicting Axstack modes still record the CLI error", async () => {
	const f = fixture();
	const result = await cli(f, ["--axstack", "--axstack-check"]);
	expect(result.exitCode).toBe(2);
	expect(readLog(f).text).toContain("mutually exclusive");
});

const MASK = "[REDACTED]";
const WITHHELD = "[remaining output withheld]";

test.each([
	['{"token": "SYNTH_VAL", "password": "SYNTH_VAL"}', `{"token": ${MASK}`],
	["{'password': 'SYNTH_VAL'}", `{'password': ${MASK}`],
	['{\\"token\\":\\"SYNTH_VAL\\"}', `{\\"token\\":${MASK}`],
	['token="a\\"SYNTH_VAL" SYNTH_VAL', `token=${MASK}`],
	["password='x' $(SYNTH_VAL)", `password=${MASK}`],
	["token=$(printf SYNTH_VAL)", `token=${MASK}`],
	["token=`printf SYNTH_VAL`", `token=${MASK}`],
	["password=a\\ SYNTH_VAL", `password=${MASK}`],
	['Authorization: Bearer "a SYNTH_VAL"', `Authorization: Bearer ${MASK}`],
	[
		"OP_SERVICE_ACCOUNT_TOKEN=SYNTH_VAL ok",
		`OP_SERVICE_ACCOUNT_TOKEN=${MASK} ok`,
	],
	["S3_TOKEN=SYNTH_VAL ok", `S3_TOKEN=${MASK} ok`],
	["DB_PASSWORD: SYNTH_VAL; ok", `DB_PASSWORD: ${MASK}; ok`],
	["token: password: SYNTH_VAL", `token: ${MASK} ${MASK}`],
	["token:\n  SYNTH_VAL\nok", `token:\n  ${MASK}\nok`],
	["['--password', 'SYNTH_VAL', 'ok']", `['--password', '${MASK}', 'ok']`],
	['["--token", "a\\"SYNTH_VAL", "ok"]', `["--token", "${MASK}", "ok"]`],
])("formats structured fields in %j", (input, expected) => {
	expect(redactLog(input)).toBe(expected);
	expect(redactLog(redactLog(input))).toBe(expected);
});

test.each([
	['token="first\nSYNTH_VAL"\nSYNTH_VAL', `token=${MASK}\n${WITHHELD}`],
	["password='first\r\nSYNTH_VAL'", `password=${MASK}\n${WITHHELD}`],
	["token=first\\\nSYNTH_VAL", `token=${MASK}\n${WITHHELD}`],
	["run --token \\\n  SYNTH_VAL", `run --token ${MASK}\n${WITHHELD}`],
	["password=x'first\nSYNTH_VAL'", `password=${MASK}\n${WITHHELD}`],
	[
		'{\\"token\\": \\"first\nSYNTH_VAL\\"}',
		`{\\"token\\": ${MASK}\n${WITHHELD}`,
	],
	['note "token=first\nSYNTH_VAL"', `note "token=${MASK}\n${WITHHELD}`],
	["password: |\n  SYNTH_VAL", `password: ${MASK}\n${WITHHELD}`],
])("ends output after an unfinished field in %j", (input, expected) => {
	expect(redactLog(input)).toBe(expected);
});

test.each([
	[
		"can't read token=SYNTH_VAL\nnext line",
		`can't read token=${MASK}\nnext line`,
	],
	['token="a\\"SYNTH_VAL" x\nnext line', `token=${MASK}\nnext line`],
	['"open quote\nnext line', '"open quote\nnext line'],
	["path C:\\\nnext line", "path C:\\\nnext line"],
])("keeps ordinary following lines in %j", (input, expected) => {
	expect(redactLog(input)).toBe(expected);
});

test.each([
	[
		"A=1\0API_TOKEN=SYNTH_VAL\0PATH=/bin\0",
		`A=1\nAPI_TOKEN=${MASK}\nPATH=/bin\n`,
	],
	["to\u001b[1mken\u001b[0m=SYNTH\u001b[31m_VAL ok", `token=${MASK} ok`],
	["one\rtoken=SYNTH_VAL\rtwo", `one\ntoken=${MASK}\ntwo`],
	["\u001b]0;title\u0007token=SYNTH_VAL ok", `token=${MASK} ok`],
	["--token\u001fSYNTH_VAL ok", `--token ${MASK} ok`],
	['token=\u001b]0;"\u0007first\nSYNTH_VAL', `token=${MASK}\n${WITHHELD}`],
	['token=first\u001b[1"q\nSYNTH_VAL', `token=${MASK}\n${WITHHELD}`],
])("normalizes control sequences in %j", (input, expected) => {
	expect(redactLog(input)).toBe(expected);
});

test.each([
	["https://u:SYNTH_VAL@1@host/x", `https://${MASK}@host/x`],
	["https://user:a@SYNTH_VAL@host/path ok", `https://${MASK}@host/path ok`],
	["https://user:SYNTH_VAL ok", `https://user:${MASK} ok`],
	["see http://localhost:3000, ok", "see http://localhost:3000, ok"],
	["http://[::1]:1200/x", "http://[::1]:1200/x"],
	["https://host/a:b?c:d#e:f", "https://host/a:b?c:d#e:f"],
])("formats URL authorities in %j", (input, expected) => {
	expect(redactLog(input)).toBe(expected);
});

test.each([
	"\\",
	"'",
	'"',
	"-",
	"_",
	"token",
	"token=",
	'"--token","a",',
	"://",
	"\u001b]",
])("formats long runs of %j promptly", (unit) => {
	const started = performance.now();
	redactLog(`token=x ${unit.repeat(100_000 / unit.length)}`);
	expect(performance.now() - started).toBeLessThan(2000);
});

test("header and summary format flag values consistently", async () => {
	const f = fixture();
	const result = await cli(f, [
		"--token=SYNTH_VAL SYNTH_VAL",
		"--password",
		"SYNTH_VAL",
		"--token",
		"SYNTH_VAL",
		"safe-value",
	]);
	expect(result.exitCode).not.toBe(0);
	const { text } = readLog(f);
	expect(text).toContain(
		`"--token=${MASK}","--password","${MASK}","--token","${MASK}","safe-value"]`,
	);
	expect(text).toContain("Runtime: source");
	expect(text).not.toContain("SYNTH_VAL");
});

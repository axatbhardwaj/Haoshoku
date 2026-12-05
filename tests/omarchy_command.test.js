import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	OMARCHY_PATH,
	omarchyEnv,
	runOmarchy,
} from "../src/common/omarchy_command.js";
import { configureOmarchyAppearance } from "../src/helpers/configure_omarchy_appearance.js";
import { prepareArchPackageManager } from "../src/os_scripts/cachyos.js";
import { installGamingPackages } from "../src/os_scripts/cachyos/packages.js";

const stream = (text) => new Response(text).body;

describe("omarchyEnv", () => {
	it("forces the system OMARCHY_PATH while preserving the caller env", () => {
		const env = { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" };
		expect(OMARCHY_PATH).toBe("/usr/share/omarchy");
		expect(omarchyEnv(env)).toEqual({
			SENTINEL: "kept",
			OMARCHY_PATH: "/usr/share/omarchy",
		});
		expect(env.OMARCHY_PATH).toBe("/live/shim");
	});
});

describe("runOmarchy", () => {
	it("spawns argv directly with the Omarchy env and returns exit code and output", async () => {
		const calls = [];
		const argv = ["omarchy", "icons", "set", "$HOME; rm -rf *"];
		const result = await runOmarchy(argv, {
			env: { SENTINEL: "kept" },
			cwd: "/tmp",
			spawnImpl: (spawnArgv, options) => {
				calls.push([spawnArgv, options]);
				return {
					stdout: stream("out\n"),
					stderr: stream("err\n"),
					exited: Promise.resolve(3),
				};
			},
		});

		expect(result).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" });
		expect(calls).toEqual([
			[
				argv,
				{
					env: { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" },
					cwd: "/tmp",
					stdout: "pipe",
					stderr: "pipe",
				},
			],
		]);
	});

	it("does not expand shell syntax when running a real process", async () => {
		const result = await runOmarchy(
			["/bin/echo", "$OMARCHY_PATH", "*", "$(id)"],
			{ env: { PATH: "/usr/bin:/bin" } },
		);
		expect(result).toEqual({
			exitCode: 0,
			stdout: "$OMARCHY_PATH * $(id)\n",
			stderr: "",
		});
	});

	it("returns exit code 127 instead of throwing when the executable is missing", async () => {
		const run = runOmarchy(["omarchy-haoshoku-missing", "version"], {
			env: { PATH: "/usr/bin:/bin" },
		});
		await expect(run).resolves.toEqual({
			exitCode: 127,
			stdout: "",
			stderr: expect.stringContaining("omarchy-haoshoku-missing"),
		});
	});

	it("exposes OMARCHY_PATH to the child process", async () => {
		const result = await runOmarchy(["/usr/bin/env"], {
			env: { PATH: "/usr/bin:/bin" },
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("OMARCHY_PATH=/usr/share/omarchy\n");
	});
});

describe("Omarchy callers use the system OMARCHY_PATH", () => {
	const CALLER_ENV = { SENTINEL: "kept", OMARCHY_PATH: "/live/shim" };
	const OMARCHY_ENV = { SENTINEL: "kept", OMARCHY_PATH: "/usr/share/omarchy" };
	const recorder =
		(calls, result = true) =>
		async (command, options) => {
			calls.push([command, options?.env]);
			return result;
		};

	it("runs the Omarchy updater with the system path and plain pacman otherwise", async () => {
		const calls = [];
		await prepareArchPackageManager({
			isOmarchy: true,
			env: CALLER_ENV,
			runCommandImpl: recorder(calls),
		});
		expect(calls[0]).toEqual(["omarchy update -y", OMARCHY_ENV]);

		calls.length = 0;
		await prepareArchPackageManager({
			isOmarchy: false,
			env: CALLER_ENV,
			runCommandImpl: recorder(calls),
		});
		expect(calls[0]).toEqual(["sudo -n pacman -Syu --noconfirm", undefined]);
	});

	it("installs Omarchy GPU gaming libraries with the system path", async () => {
		const calls = [];
		await installGamingPackages({
			aurHelper: "yay",
			isOmarchy: true,
			env: CALLER_ENV,
			commandExistsImpl: async () => true,
			runCommandImpl: recorder(calls),
		});
		expect(calls.at(-1)).toEqual([
			"omarchy-install-gaming-gpu-lib32",
			OMARCHY_ENV,
		]);
	});

	it("applies the appearance theme, background and font with the system path", async () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "omarchy-appearance-"));
		try {
			const calls = [];
			await configureOmarchyAppearance({
				manifest: {
					schemaVersion: 1,
					theme: {
						name: "elysian",
						repository:
							"https://github.com/axatbhardwaj/omarchy-elysian-theme.git",
						revision: "e7600f5e2bf248ee976059f9a11a13c4856f7138",
					},
					background: "bg.jpg",
					font: "JetBrainsMono Nerd Font",
				},
				home,
				env: CALLER_ENV,
				versionResult: { exitCode: 0, stdout: "Omarchy 4.6.0\n" },
				logImpl: {
					info() {},
					success() {},
					warning() {},
					error() {},
					dim() {},
				},
				runCommandImpl: async (argv, options = {}) => {
					calls.push([argv, options.env]);
					if (argv[0] === "git" && argv[1] === "clone") {
						const clone = argv.at(-1);
						fs.mkdirSync(path.join(clone, ".git"), { recursive: true });
						fs.mkdirSync(path.join(clone, "backgrounds"));
						fs.writeFileSync(path.join(clone, "backgrounds", "bg.jpg"), "x");
					}
					return { exitCode: 0, stdout: "", stderr: "" };
				},
			});
			const omarchyCalls = calls.filter(([argv]) => argv[0] === "omarchy");
			expect(omarchyCalls.map(([argv]) => argv.slice(0, 3).join(" "))).toEqual([
				"omarchy theme set",
				"omarchy theme bg",
				"omarchy font set",
			]);
			for (const [, env] of omarchyCalls)
				expect(env).toEqual({ ...OMARCHY_ENV, HOME: home });
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});
});

// --- Static guard: a tiny string/regex-aware scanner over each call site. ---

const QUOTES = new Set(["'", '"', "`"]);
const REGEX_PREFIX = /[(,=:[!&|?{};+\-*%<>~^]|^$/;

/** Index just past the string, regex or comment starting at i, or -1. */
function skipToken(code, i, previous) {
	const c = code[i];
	if (QUOTES.has(c)) {
		for (let j = i + 1; j < code.length; j++) {
			if (code[j] === "\\") j++;
			else if (code[j] === c) return j + 1;
		}
		return code.length;
	}
	if (c === "/" && code[i + 1] === "/") {
		const end = code.indexOf("\n", i);
		return end < 0 ? code.length : end;
	}
	if (c === "/" && code[i + 1] === "*") {
		const end = code.indexOf("*/", i + 2);
		return end < 0 ? code.length : end + 2;
	}
	if (c === "/" && REGEX_PREFIX.test(previous)) {
		let inClass = false;
		for (let j = i + 1; j < code.length && code[j] !== "\n"; j++) {
			if (code[j] === "\\") j++;
			else if (code[j] === "[") inClass = true;
			else if (code[j] === "]") inClass = false;
			else if (code[j] === "/" && !inClass) return j + 1;
		}
	}
	return -1;
}

/** Visit code outside strings/regexes/comments; return the index the visitor stops at. */
function walk(code, start, visit) {
	let previous = "";
	for (let i = start; i < code.length; i++) {
		const next = skipToken(code, i, previous);
		if (next >= 0) {
			if (code[i] !== "/" || code[i + 1] !== "/") previous = code[i];
			i = next - 1;
			continue;
		}
		if (visit(code[i], i)) return i;
		if (!/\s/.test(code[i])) previous = code[i];
	}
	return -1;
}

function stripComments(code) {
	let out = "";
	let last = 0;
	let previous = "";
	for (let i = 0; i < code.length; i++) {
		const next = skipToken(code, i, previous);
		if (next < 0) {
			if (!/\s/.test(code[i])) previous = code[i];
			continue;
		}
		if (code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
			out += `${code.slice(last, i)} `;
			last = next;
		} else previous = code[i];
		i = next - 1;
	}
	return out + code.slice(last);
}

/** End index of the expression starting at `start`, stopping at depth-0 `stops`. */
function expressionEnd(code, start, stops) {
	let depth = 0;
	const end = walk(code, start, (c) => {
		if ("([{".includes(c)) depth++;
		else if (")]}".includes(c)) {
			if (depth === 0) return true;
			depth--;
		} else if (depth === 0 && stops.includes(c)) return true;
		return false;
	});
	return end < 0 ? code.length : end;
}

function splitArgs(text) {
	const args = [];
	for (let start = 0; start < text.length; ) {
		const end = expressionEnd(text, start, ",");
		args.push(text.slice(start, end).trim());
		start = end + 1;
	}
	return args.filter(Boolean);
}

const OMARCHY_COMMAND = /^omarchy(?:-[\w-]+)?(?:\s|\$\{|$)/;
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const LOOKUP = /^(?:commandExists|commandExistsImpl|which|whichImpl)$/;
const SPAWNER =
	/^(?:run|capture|spawn|exec)|(?:Command|Capture|Spawn|Exec)(?:Impl|Sync)?$|^commandOk$/;

/** Declarations of `name` visible at `at`: the nearest prior const, or an enclosing for...of. */
function bindings(name, code, at) {
	const found = [];
	let nearest = null;
	for (const m of code.matchAll(
		new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=`, "g"),
	))
		if (m.index < at) nearest = m.index + m[0].length;
	if (nearest !== null)
		found.push([
			code.slice(nearest, expressionEnd(code, nearest, ";")),
			nearest,
		]);
	const loops = new RegExp(
		`for\\s*\\(\\s*(?:const|let)\\s+${name}\\s+of\\s+([\\w$]+)\\s*\\)`,
		"g",
	);
	for (const m of code.matchAll(loops)) {
		const bodyStart =
			code.slice(m.index + m[0].length).search(/\S/) + m.index + m[0].length;
		const bodyEnd =
			code[bodyStart] === "{"
				? expressionEnd(code, bodyStart + 1, "")
				: expressionEnd(code, bodyStart, ";");
		if (at > bodyStart && at <= bodyEnd) found.push([m[1], m.index]);
	}
	return found;
}

/** Members of an object literal, or null when `text` is not exactly one. */
function objectMembers(text) {
	const t = text.trim();
	if (t[0] !== "{" || expressionEnd(t, 1, "") !== t.length - 1) return null;
	return splitArgs(t.slice(1, -1)).map((member) => {
		if (member.startsWith("...")) return { spread: member.slice(3).trim() };
		const key = member.match(/^(?:(["'`])([\w$]+)\1|([\w$]+))\s*:/);
		if (key)
			return {
				key: key[2] ?? key[3],
				value: member.slice(key[0].length).trim(),
			};
		if (/^[\w$]+$/.test(member)) return { key: member, value: member };
		return {}; // Computed key or method: it may set any key.
	});
}

/** Whether a later member can replace `key`: any spread, computed key or `key` itself. */
const overrides = (members, key) =>
	members.some(
		(m) => m.spread !== undefined || m.key === undefined || m.key === key,
	);

/** Whether an argument expression at `at` is (or holds) an omarchy* command. */
function isOmarchyCommand(expr, code, at, depth = 0) {
	const text = expr.replace(/^await\s+/, "").trim();
	if (depth > 6 || !text) return false;
	if (QUOTES.has(text[0]) && skipToken(text, 0, "") === text.length)
		return OMARCHY_COMMAND.test(text.slice(1, -1));
	if (text[0] === "[")
		return isOmarchyCommand(
			splitArgs(text.slice(1, expressionEnd(text, 1, "")))[0] ?? "",
			code,
			at,
			depth + 1,
		);
	if (text[0] === "{") {
		// Bun.spawn({ cmd }): only the executable, cmd[0], matters.
		const cmd = objectMembers(text)?.findLast((m) => m.key === "cmd");
		return Boolean(cmd) && isOmarchyCommand(cmd.value, code, at, depth + 1);
	}
	if (/^[\w$]+$/.test(text))
		return bindings(text, code, at).some(([source, where]) =>
			isOmarchyCommand(source, code, where, depth + 1),
		);
	if (/[\w$]\s*\(/.test(text)) return false;
	return [...text.matchAll(LITERAL)].some((m) => OMARCHY_COMMAND.test(m[2]));
}

/** Whether `text` is exactly one call to a guarded name. */
function isGuardCall(text, guarded) {
	const call = text.trim().match(/^([\w$]+)\s*\(/);
	return (
		Boolean(call) &&
		guarded.has(call[1]) &&
		expressionEnd(text.trim(), call[0].length, "") === text.trim().length - 1
	);
}

/** An env is guarded when it is a guard call, or a guard spread nothing later overrides. */
function envGuarded(value, guarded) {
	if (isGuardCall(value, guarded)) return true;
	const members = objectMembers(value);
	const last = members?.findLastIndex(
		(m) => m.spread !== undefined && isGuardCall(m.spread, guarded),
	);
	return last >= 0 && !overrides(members.slice(last + 1), "OMARCHY_PATH");
}

/** Whether an options object passes a guarded `env` that nothing later overrides. */
function optionsGuarded(args, guarded) {
	return args.some((arg) => {
		const members = objectMembers(arg);
		const env = members?.findLastIndex((m) => m.key === "env");
		return (
			env >= 0 &&
			!overrides(members.slice(env + 1), "env") &&
			envGuarded(members[env].value, guarded)
		);
	});
}

/** Calls to launcher-like functions (not declarations or binary lookups). */
function spawnerCalls(code) {
	const calls = [];
	walk(code, 0, (c, open) => {
		if (c !== "(") return false;
		const before = code
			.slice(0, open)
			.match(/(function\s*\*?\s*)?([\w$]+)\s*$/);
		const callee = before?.[2] ?? "";
		if (before?.[1] || LOOKUP.test(callee) || !SPAWNER.test(callee))
			return false;
		const close = expressionEnd(code, open + 1, "");
		calls.push({
			callee,
			open,
			call: code.slice(open - callee.length, close + 1),
			args: splitArgs(code.slice(open + 1, close)),
		});
		return false;
	});
	return calls;
}

/** Whether a guard call in `body` survives: not a spread that later members override. */
function hasEffectiveGuard(body, guarded) {
	const calls = new RegExp(`\\b(?:${[...guarded].join("|")})\\s*\\(`, "g");
	return [...body.matchAll(calls)].some((m) => {
		if (!/\.\.\.\s*$/.test(body.slice(0, m.index))) return true;
		const callEnd = expressionEnd(body, m.index + m[0].length, "") + 1;
		const later = splitArgs(
			body.slice(callEnd, expressionEnd(body, callEnd, "")),
		).map((member) => objectMembers(`{${member}}`)?.[0] ?? {});
		return !overrides(later, "OMARCHY_PATH");
	});
}

/**
 * Names that inject the system OMARCHY_PATH: launch wrappers whose own launch
 * passes a guarded env, and env helpers that return a surviving guard call.
 */
function guardedNames(code) {
	const definitions = [];
	for (const m of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=/g)) {
		const start = m.index + m[0].length;
		definitions.push([
			m[1],
			code.slice(start, expressionEnd(code, start, ";")),
		]);
	}
	for (const m of code.matchAll(/\bfunction\s+([\w$]+)\s*\(/g)) {
		const body = code.indexOf(
			"{",
			expressionEnd(code, m.index + m[0].length, ""),
		);
		definitions.push([
			m[1],
			code.slice(body, expressionEnd(code, body + 1, "")),
		]);
	}
	const guarded = new Set(["omarchyEnv", "runOmarchy"]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const [name, body] of definitions) {
			if (guarded.has(name)) continue;
			const launches = spawnerCalls(body);
			const isGuard =
				launches.length > 0
					? launches.some(
							({ callee, args }) =>
								guarded.has(callee) || optionsGuarded(args, guarded),
						)
					: hasEffectiveGuard(body, guarded);
			if (isGuard) {
				guarded.add(name);
				grew = true;
			}
		}
	}
	return guarded;
}

/** Every call that launches an omarchy* command, and whether it injects OMARCHY_PATH. */
function findOmarchyCalls(source) {
	const code = stripComments(source);
	const guarded = guardedNames(code);
	return spawnerCalls(code)
		.filter(({ args, open }) =>
			args.some((arg) => isOmarchyCommand(arg, code, open)),
		)
		.map(({ callee, open, call, args }) => {
			// checkOmarchy*'s captureCommandImpl receives options already built by omarchyEnv.
			const gateForwarded =
				/captureCommandImpl:\s*async\s*\([^)]*\boptions\s*\)\s*=>\s*(?:await\s+)?[\w$.]*$/.test(
					code.slice(Math.max(0, open - 200), open),
				) && args.at(-1) === "options";
			return {
				call,
				guarded:
					guarded.has(callee) || gateForwarded || optionsGuarded(args, guarded),
			};
		});
}

function findUnguardedOmarchyCalls(source) {
	return findOmarchyCalls(source)
		.filter(({ guarded }) => !guarded)
		.map(({ call }) => call);
}

/** Inline OMARCHY_PATH assignments (quoted, unquoted or bracketed key). */
function findInlineOmarchyPath(source) {
	// Blank every string except a bare "OMARCHY_PATH" key so messages never match.
	const code = stripComments(source).replace(
		LITERAL,
		(_literal, _quote, body) =>
			body === "OMARCHY_PATH" ? "OMARCHY_PATH" : '""',
	);
	return code.match(/\bOMARCHY_PATH\]?\s*(?::|=(?!=))/g) ?? [];
}

describe("static OMARCHY_PATH guard predicate", () => {
	const unguarded = (code) => findUnguardedOmarchyCalls(code).length;

	it("flags an unguarded call appended to a file that already uses the guard", () => {
		const guarded =
			'import { omarchyEnv } from "./omarchy_command.js";\n' +
			'await runCommandImpl("omarchy update -y", { check: true, env: omarchyEnv(env) });\n';
		expect(unguarded(guarded)).toBe(0);
		expect(
			unguarded(`${guarded}await runCommand("omarchy update -y");\n`),
		).toBe(1);
		const cachyos = fs.readFileSync(
			path.resolve(import.meta.dir, "..", "src", "os_scripts", "cachyos.js"),
			"utf8",
		);
		expect(unguarded(cachyos)).toBe(0);
		expect(unguarded(`${cachyos}\nrunCommand("omarchy update -y");\n`)).toBe(1);
	});

	it("flags a bare omarchy command and argv arrays", () => {
		expect(unguarded('runCommand("omarchy");')).toBe(1);
		expect(unguarded('Bun.spawn(["omarchy-bar", "--json"]);')).toBe(1);
		const template = ["await run(`omarchy plugin disable $", "{id}`);"].join(
			"",
		);
		expect(unguarded(template)).toBe(1);
	});

	it("ignores binary lookups and non-command strings", () => {
		expect(
			unguarded('await commandExistsImpl("omarchy-install-gaming-gpu-lib32");'),
		).toBe(0);
		expect(
			unguarded('Bun.which("omarchy"); whichImpl("omarchy-bar", {});'),
		).toBe(0);
		expect(unguarded('path.join(home, ".config", "omarchy", "themes");')).toBe(
			0,
		);
		expect(
			unguarded('runCommand(["git", "clone", "omarchy-plugins.json"]);'),
		).toBe(0);
	});

	it("follows commands held in variables and loops", () => {
		expect(
			unguarded(
				'const cmd = isOmarchy ? "omarchy update -y" : "sudo pacman -Syu";\nawait runCommandImpl(cmd);',
			),
		).toBe(1);
		const loop =
			'const commands = [["omarchy", "theme", "set", name]];\nfor (const argv of commands) await commandOk(runCommandImpl, argv, OPTS);';
		expect(unguarded(loop.replace("OPTS", "{ env }"))).toBe(1);
		expect(unguarded(loop.replace("OPTS", "{ env: omarchyEnv(env) }"))).toBe(0);
	});

	it("accepts the shared runner, guarded wrappers and gate-forwarded options", () => {
		expect(unguarded('await runOmarchy(["omarchy", "version"]);')).toBe(0);
		const wrapper = (env) =>
			`const envFor = (c) => (c.startsWith("omarchy") ? ${env} : env);\n` +
			"const run = async (c) => {\n\tawait runCommandImpl(c, { env: envFor(c), check: false });\n};\n" +
			'await run("omarchy-dictation-use superwhisper");';
		expect(unguarded(wrapper("omarchyEnv(env)"))).toBe(0);
		expect(unguarded(wrapper("env"))).toBe(1);
		expect(
			unguarded(
				'const gate = await checkOmarchyV4({\n\tcaptureCommandImpl: async (_command, options) =>\n\t\tawait runCommandImpl(["omarchy", "version"], options),\n\tenv,\n});',
			),
		).toBe(0);
	});

	it("rejects an env whose OMARCHY_PATH a later spread or key can override", () => {
		const call = (options) =>
			unguarded(`await runCommand("omarchy update -y", ${options});`);
		expect(call("{ env: { ...omarchyEnv(env), ...env } }")).toBe(1);
		expect(call("{ env: { ...omarchyEnv(env), OMARCHY_PATH: shim } }")).toBe(1);
		expect(call("{ env: { ...omarchyEnv(env), [key]: shim } }")).toBe(1);
		expect(call("{ env: omarchyEnv(env), ...options }")).toBe(1);
		expect(call("{ env: live ? omarchyEnv(env) : env }")).toBe(1);
		expect(call("{ env: { ...env, ...omarchyEnv(env) } }")).toBe(0);
		expect(
			call("{ env: { ...omarchyEnv(env), HOME: home }, check: true }"),
		).toBe(0);
		const wrapper = (env) =>
			`const run = (c) => runCommandImpl(c, { env: ${env} });\nawait run("omarchy-x");`;
		expect(unguarded(wrapper("{ ...omarchyEnv(env), ...env }"))).toBe(1);
		expect(unguarded(wrapper("{ ...env, ...omarchyEnv(env) }"))).toBe(0);
		const cachyos = fs.readFileSync(
			path.resolve(import.meta.dir, "..", "src", "os_scripts", "cachyos.js"),
			"utf8",
		);
		expect(
			unguarded(
				`${cachyos}\nrunCommand("omarchy update -y", { env: { ...omarchyEnv(env), ...env } });\n`,
			),
		).toBe(1);
	});

	it("reads only cmd[0] of Bun's object-form spawn", () => {
		expect(
			unguarded('Bun.spawn({ cmd: ["omarchy", "version"], env: getEnv() });'),
		).toBe(1);
		expect(
			unguarded(
				'Bun.spawn({ cwd: dir(), cmd: ["omarchy-bar"], env: omarchyEnv(getEnv()) });',
			),
		).toBe(0);
		expect(unguarded('Bun.spawn({ cmd: ["echo", "omarchy"], env });')).toBe(0);
		expect(
			unguarded('Bun.spawn({ cmd: [tool(), "omarchy update -y"], env });'),
		).toBe(0);
	});

	it("flags quoted and unquoted inline OMARCHY_PATH assignments", () => {
		const inline = (code) => findInlineOmarchyPath(code).length;
		expect(inline('const e = { ...env, OMARCHY_PATH: "/x" };')).toBe(1);
		expect(inline('const e = { ...env, "OMARCHY_PATH": "/x" };')).toBe(1);
		expect(inline("const e = { ...env, 'OMARCHY_PATH': '/x' };")).toBe(1);
		expect(inline('env.OMARCHY_PATH = "/x";')).toBe(1);
		expect(inline('env["OMARCHY_PATH"] = "/x";')).toBe(1);
		expect(
			inline('if (env.OMARCHY_PATH === "/x") log("// OMARCHY_PATH: x");'),
		).toBe(0);
	});
});

describe("static OMARCHY_PATH guard", () => {
	const SRC = path.resolve(import.meta.dir, "..", "src");
	const sources = fs
		.readdirSync(SRC, { recursive: true })
		.filter((file) => file.endsWith(".js"))
		.map((file) => ({
			file,
			source: fs.readFileSync(path.join(SRC, file), "utf8"),
		}));

	it("finds the known Omarchy callers", () => {
		const callers = sources
			.filter(({ source }) => findOmarchyCalls(source).length > 0)
			.map(({ file }) => file)
			.sort();
		// New guarded callers may appear; the known ones must stay detected.
		expect(callers).toEqual(
			expect.arrayContaining([
				"common/omarchy_version.js",
				"helpers/configure_omarchy_appearance.js",
				"helpers/configure_omarchy_dictation.js",
				"helpers/configure_omarchy_plugins.js",
				"helpers/migrate_omarchy_3_to_4.js",
				"os_scripts/cachyos.js",
				"os_scripts/cachyos/packages.js",
			]),
		);
	});

	it("leaves no omarchy* call in src/ without the shared runner or omarchyEnv", () => {
		const unguarded = sources.flatMap(({ file, source }) =>
			findUnguardedOmarchyCalls(source).map((call) => `${file}: ${call}`),
		);
		expect(unguarded).toEqual([]);
	});

	it("sets OMARCHY_PATH only in the shared runner", () => {
		const inline = sources
			.filter(({ file }) => file !== "common/omarchy_command.js")
			.filter(({ source }) => findInlineOmarchyPath(source).length > 0)
			.map(({ file }) => file);
		expect(inline).toEqual([]);
	});
});

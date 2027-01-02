import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import chalk from "chalk";

const LOG_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.log$/;
const OUTPUT_LIMIT = 16_384;
let activeRun;

const MASK = "[REDACTED]";
const WITHHELD = "[remaining output withheld]";
// Stands in for a stripped control sequence that carried a quote or backslash.
const HIDDEN = "\uffff";

// Terminated string sequences (body captured), CSI, then short escapes.
const ESCAPES =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matches terminal control sequences
	/(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])([^\0\x07\n\r\x1b\x9c]*)(?:\x07|\x1b\\|\x9c)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: separators become spaces
const SEPARATORS = /[\v\f\x1c-\x1f]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: all remaining C0/C1 controls
const CONTROLS = /[\x01-\x08\x0e-\x1b\x7f-\x9f]/g;

const TOKEN =
	/(?:gh[posur]_|github_pat_|tskey-|(?<![A-Za-z0-9])sk-)[\w\uffff-]+/g;
const LOGIN_URL = /https:\/\/login\.tailscale\.com\/a\/[^\s"'\\]+/gi;
// Each match ends where its value starts, so a value is scanned for labels too.
const LABEL =
	/bearer\s+|(?:password|token)["'\\\]\uffff]*\s*[:=]+>?\s*|--(?:password|token)(?:["'\\\uffff]+\s*,\s*|["'\\\uffff]*\s+)/gi;
const AUTHORITY = /[^\s/?#"'`\\\uffff]*/y;
const PORT = /^\d*[.,)\];!:>}|`&]*$/;
const WORD = /[^\s&;]*/y;
const STRUCTURED = /["'`\\$\uffff]/;
const BLOCK_SCALAR = /^[|>][-+\d]*$/;
const LIST_STRING =
	/(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')(?=\s*(?:[,\]]|$))/my;
const ALREADY_MASKED = /["']?\[REDACTED\](?=[\s&;"',\]}]|$)/y;

function matchAt(pattern, text, index) {
	pattern.lastIndex = index;
	return pattern.exec(text)?.[0];
}

function normalize(value) {
	return String(value)
		.replace(ESCAPES, (sequence, body = sequence) =>
			/["'`\\]/.test(body) ? HIDDEN : "",
		)
		.replace(/\r\n?|\0/g, "\n")
		.replace(SEPARATORS, " ")
		.replace(CONTROLS, "");
}

/** Whether a line's quoting or trailing escape runs on past its end. */
function continuesPast(text, from, to, isPrivate) {
	const line = text.slice(from, to);
	if (line.includes(HIDDEN) || /(?<!\\)(?:\\\\)*\\$/.test(line)) return true;
	let open = "";
	let depth = 0;
	for (const match of line.matchAll(/(?<!\\)(\\*)(["'`])/g)) {
		const slashes = match[1].length;
		const quote = match[2];
		const at = match.index + slashes;
		const apostrophe =
			quote === "'" && /^\w'\w$/.test(line.slice(Math.max(0, at - 1), at + 2));
		if (apostrophe && !isPrivate(from + at)) continue;
		if (!open) {
			open = quote;
			depth = slashes;
		} else if (quote === open) {
			// A closer repeats its opener's escaping, after any escaped backslashes.
			if (slashes % (2 * (depth + 1)) === depth) open = "";
			// Shells and JSON disagree about these, so assume the quote is open.
			else if (quote === "'" || slashes < depth) return true;
		}
	}
	return open !== "";
}

/** Locate masked ranges, and the first line whose value may run past it. */
function scan(text) {
	const ranges = [];
	const words = [];
	let lineFrom = 0;
	let lineEnd = -1;
	let blockEnd = Number.POSITIVE_INFINITY;
	const endOfLine = (index) => {
		if (index < lineFrom || index > lineEnd) {
			lineFrom = index;
			const newline = text.indexOf("\n", index);
			lineEnd = newline < 0 ? text.length : newline;
		}
		return lineEnd;
	};
	const add = (start, end, wordEnd = end) => {
		ranges.push({ start, end });
		words.push({ start, end: wordEnd });
	};
	let valueFrom = 0;
	let valueEnd = 0;
	const addValue = (start, inList = false) => {
		// A label inside a masked value adds nothing and would rescan it.
		if (valueFrom <= start && start < valueEnd) return;
		if (matchAt(ALREADY_MASKED, text, start)) return;
		const item = inList && matchAt(LIST_STRING, text, start);
		if (item) {
			add(start + 1, start + item.length - 1);
			return;
		}
		const word = matchAt(WORD, text, start);
		if (!word) return;
		const wordEnd = start + word.length;
		valueFrom = start;
		valueEnd = STRUCTURED.test(word) ? endOfLine(start) : wordEnd;
		add(start, valueEnd, wordEnd);
		if (BLOCK_SCALAR.test(word))
			blockEnd = Math.min(blockEnd, endOfLine(start));
	};

	for (const pattern of [TOKEN, LOGIN_URL])
		for (const match of text.matchAll(pattern))
			add(match.index, match.index + match[0].length);
	let pending = false;
	for (const match of text.matchAll(LABEL)) {
		const start = match.index + match[0].length;
		pending = start === text.length;
		addValue(start, match[0].includes(","));
	}
	for (const match of text.matchAll(/:\/\//g)) {
		const start = match.index + 3;
		const authority = matchAt(AUTHORITY, text, start);
		const at = authority.lastIndexOf("@");
		const colon = authority.indexOf(":");
		if (at > 0) {
			if (authority.slice(0, at) !== MASK) add(start, start + at);
		} else if (
			colon >= 0 &&
			!authority.startsWith("[") &&
			!PORT.test(authority.slice(colon + 1))
		)
			addValue(start + colon + 1);
	}
	ranges.sort((a, b) => a.start - b.start);
	words.sort((a, b) => a.start - b.start);

	const isPrivate = (index) =>
		words.some(({ start, end }) => start <= index && index < end);
	let checked = -1;
	for (const { start } of words) {
		if (start <= checked) continue;
		const newline = text.indexOf("\n", start);
		checked = newline < 0 ? text.length : newline;
		const from = text.lastIndexOf("\n", start - 1) + 1;
		if (checked >= blockEnd || continuesPast(text, from, checked, isPrivate))
			return { ranges, cut: checked, pending };
	}
	return { ranges, cut: -1, pending };
}

export function redactLog(value) {
	const text = normalize(value);
	const { ranges, cut } = scan(text);
	const limit = cut < 0 ? text.length : cut;
	let safe = "";
	let covered = 0;
	for (const { start, end } of ranges) {
		if (start >= limit) break;
		if (start > covered || safe === "")
			safe += `${text.slice(covered, start)}${MASK}`;
		covered = Math.max(covered, end);
	}
	safe += text.slice(covered, limit);
	if (text.slice(limit).trim()) safe += `\n${WITHHELD}`;
	return safe.replaceAll(HIDDEN, "");
}

/** Redact arguments, including a value held in the element after its flag. */
export function redactArgv(argv) {
	let isValue = false;
	return argv.map((arg) => {
		const text = normalize(arg);
		const masked = isValue;
		isValue = /^--(?:password|token)$/i.test(text);
		if (masked) return MASK;
		// An argument's boundary is known, so a joined value owns all of it.
		const joined = /^\S*?(?:password|token)[:=](?=.)/is.exec(text);
		return joined ? `${redactLog(joined[0])}${MASK}` : redactLog(arg);
	});
}

const TAIL_LIMIT = 65_536;
const LABEL_OVERLAP = 256;

/**
 * Keep a bounded tail of streamed output, cut only at line breaks. Dropped text
 * is scanned first: when a value may continue into the tail, withhold the rest.
 */
export function createOutputTail() {
	let tail = "";
	let capped = false;
	let withheld = false;
	// Set while the tail starts inside a line too long to keep.
	let longLine = null;

	const drop = (end, keep = end) => {
		const text = tail.slice(0, end);
		const { ranges, cut, pending } = scan(normalize(text));
		const found = ranges.length > 0 || longLine?.found;
		const quoted = /["'`\\]/.test(text) || longLine?.quoted;
		withheld = cut >= 0 || pending || Boolean(longLine && found && quoted);
		tail = withheld ? "" : tail.slice(keep);
		return { found, quoted };
	};
	const finishLongLine = () => {
		const end = longLine ? tail.search(/[\r\n\0]/) : -1;
		if (end < 0) return;
		drop(end + 1);
		longLine = null;
	};

	return {
		push(text) {
			if (withheld) return;
			tail += text;
			if (tail.length <= TAIL_LIMIT) return;
			capped = true;
			finishLongLine();
			if (tail.length <= TAIL_LIMIT) return;
			const from = tail.length - TAIL_LIMIT;
			const end = tail.slice(from).search(/[\r\n\0]/);
			if (end >= 0) {
				drop(from + end + 1);
				return;
			}
			longLine ??= { found: false, quoted: false };
			longLine = drop(tail.length, tail.length - LABEL_OVERLAP);
		},
		toString() {
			finishLongLine();
			const kept = withheld ? WITHHELD : longLine ? "" : tail;
			return `${capped ? "[output capped]\n" : ""}${kept}`;
		},
	};
}

export function logDirectory(env = process.env) {
	return path.join(
		env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local/state"),
		"haoshoku/logs",
	);
}

export function listRunLogs(dir) {
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && LOG_NAME.test(entry.name))
		.map((entry) => entry.name)
		.sort();
}

function readOptional(file) {
	try {
		return fs.readFileSync(file, "utf8").trim();
	} catch {
		return "unknown";
	}
}

/** Bound redacted text, so truncation cannot expose a token suffix. */
function bounded(safe) {
	return safe.length <= OUTPUT_LIMIT
		? safe
		: `${safe.slice(0, OUTPUT_LIMIT)}\n[output capped]`;
}

export function startRunLog({
	version,
	argv = process.argv,
	env = process.env,
	now = new Date(),
	fsImpl = fs,
	warn = console.warn,
} = {}) {
	let warned = false;
	let writable = true;
	let finished = false;
	const unavailable = () => {
		writable = false;
		if (!warned) {
			warned = true;
			try {
				warn("Run logging unavailable; continuing without a log.");
			} catch {
				/* best effort */
			}
		}
	};
	const dir = logDirectory(env);
	const run = {
		path: null,
		failures: [],
		nextSteps: new Map(),
		finish(exitCode = 0, print = console.log) {
			if (finished) return;
			finished = true;
			if (exitCode !== 0 && run.failures.length === 0) {
				run.failures.push(
					`${redactArgv(argv.slice(2)).find((arg) => arg.startsWith("--")) || "run"} (exit ${exitCode})`,
				);
			}
			const names = [...new Set(run.failures)]
				.map((name) => name.slice(0, 200))
				.join("; ")
				.slice(0, 2000);
			const count = run.failures.length;
			const summary = count
				? `${count} failed ${count === 1 ? "command/step" : "commands/steps"}: ${names}. Log: ${run.path || "unavailable"}`
				: `Log: ${run.path || "unavailable"}`;
			run.write(summary);
			print(count ? chalk.yellow(summary) : chalk.dim(summary));
			if (run.nextSteps.size > 0) {
				const nextSteps = `Next steps:\n${[...run.nextSteps.values()].map((step) => `  - ${step}`).join("\n")}`;
				run.write(nextSteps);
				print(nextSteps);
			}
		},
		write(value) {
			run.append(redactLog(value));
		},
		/** Write text whose parts are already redacted. */
		append(safe) {
			if (!writable) return;
			try {
				fsImpl.appendFileSync(run.path, `${bounded(safe)}\n`);
			} catch {
				unavailable();
			}
		},
	};
	activeRun = run;
	try {
		fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (fsImpl.lstatSync(dir).isSymbolicLink())
			throw new Error("Symlink log directory");
		fsImpl.chmodSync(dir, 0o700);
		// Exclusive creation preserves earlier runs even within the same millisecond.
		for (let offset = 0; offset < 100; offset++) {
			const filename = `${new Date(now.getTime() + offset).toISOString().replaceAll(":", "-")}.log`;
			try {
				const file = path.join(dir, filename);
				const fd = fsImpl.openSync(file, "wx", 0o600);
				try {
					fsImpl.fchmodSync(fd, 0o600);
				} finally {
					fsImpl.closeSync(fd);
				}
				run.path = file;
				break;
			} catch (error) {
				if (error.code !== "EEXIST") throw error;
			}
		}
		if (!run.path) throw new Error("Log timestamp exhausted");
		for (const old of listRunLogs(dir).slice(0, -20)) {
			try {
				fsImpl.unlinkSync(path.join(dir, old));
			} catch {
				run.write(`[warning] Could not prune old log: ${old}`);
			}
		}
		const osRelease = readOptional("/etc/os-release");
		const field = (key) =>
			osRelease
				.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]
				?.replace(/^"|"$/g, "") || "unknown";
		const omarchyRoot = path.join(
			env.HOME || os.homedir(),
			".local/share/omarchy",
		);
		const omarchy = fs.existsSync(omarchyRoot) || Bun.which("omarchy") !== null;
		run.append(
			`Haoshoku ${version}\nArgv: ${JSON.stringify(redactArgv(argv))}\n${redactLog(`Date: ${now.toISOString()}\nOS NAME: ${field("NAME")}\nOS VERSION: ${field("VERSION")}\nOmarchy: ${omarchy ? `present (${readOptional(path.join(omarchyRoot, "version"))})` : "absent"}\nKernel: ${os.release()}\nArch: ${os.arch()}\nRuntime: ${import.meta.dir.startsWith("/$bunfs/") ? "compiled binary" : "source"}`)}`,
		);
	} catch {
		unavailable();
	}
	return run;
}

export function recordNextStep(step, guidance) {
	activeRun?.nextSteps.set(step, redactLog(guidance));
}

export function recordOutput(level, message, failure = true) {
	activeRun?.write(`[${level}] ${message}`);
	if (level === "error" && failure)
		activeRun?.failures.push(redactLog(message));
}

export function recordCommand(
	command,
	exitCode,
	duration,
	stdout = "",
	stderr = "",
	{ expectFailure = false } = {},
) {
	if (!activeRun) return;
	const name = redactLog(command);
	activeRun.append(
		`${expectFailure ? "Probe" : "Command"}: ${name}\nExit: ${exitCode}\nDuration: ${duration.toFixed(1)} ms`,
	);
	if (exitCode !== 0) {
		if (!expectFailure) activeRun.failures.push(name);
		activeRun.append(
			`Stdout (last 50 lines):\n${redactLog(stdout).trimEnd().split("\n").slice(-50).join("\n")}`,
		);
		activeRun.append(`Stderr:\n${redactLog(stderr)}`);
	}
}

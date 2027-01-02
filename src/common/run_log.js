import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import chalk from "chalk";

const LOG_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.log$/;
const OUTPUT_LIMIT = 16_384;
let activeRun;

const MASK = "[REDACTED]";
const WITHHELD = "[remaining output withheld]";
// Noncharacters that stand in for other characters while text is scanned.
const GLUE = "\ufdd0"; // a separator that does not end a value
const COVERED = "\ufdd1"; // a character inside a masked range

// A truncated control sequence must not take the first letter of these.
const START =
	"--(?:password|token)|password|token|bearer|gh[posur]_|github_pat_|sk-|tskey-|https:|@";
const PARAMETER = "[-\\w/#&.:=?%@~]";
const CONTROLS = new RegExp(
	[
		// Anything that a string terminator closes, then titles and links.
		`[\\x1b\\x9b][[\\]()#;?]*(?:(?:;${PARAMETER}+)*|[a-z\\d]+(?:;${PARAMETER}*)*)(?:\\x07|\\x1b\\\\|\\x9c)`,
		"\\x1b\\][^\\x07\\n\\x1b\\x9c]*(?:\\x07|\\x1b\\\\|\\x9c)",
		// Styles, other complete sequences, then truncated ones.
		"(?:\\x1b\\[|\\x9b)[\\d:;]*m",
		`(?:\\x1b\\[|\\x9b)[<=>?]?[\\d;]*(?:[ -.](?!${START}))?(?!${START})[@-Z^-~]`,
		`[\\x1b\\x9b][[\\]()#;?]*(?:\\d{1,4}(?:;\\d{0,4})*)?(?:(?=${START})|[\\d<=>A-Za-z~])`,
		`\\x1b(?:[ -/](?!${START}))?(?!${START})[0-~]`,
		"[\\x01-\\x08\\x0e-\\x1b\\x7f-\\x9f]",
	].join("|"),
	"gi",
);
// biome-ignore lint/suspicious/noControlCharactersInRegex: matches string terminators
const TERMINATOR = /(?:\x07|\x1b\\|\x9c)$/;
// The end of a stripped sequence whose value goes on in the output after it.
const UNFINISHED_URL =
	/(https:\/\/login\.tailscale\.com\/a\/)\S*$|(:\/\/)[^\s/:]*(:?)[^\s/]*$/i;
const UNFINISHED_FIELD =
	/((?:bearer|(?:--)?(?:password|token)["'\\]*)(?:[\s:=,]+|$))(?:(\\*["']).*|[^\s&;]*)$/i;
// NULs before a name, a line break or the end, as in `env -0` output.
const ENTRY = /(?<!\0)\0+(?=[\w.-]+=|[\r\n]|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: separators print as spaces
const SEPARATORS = /[\0\x1c-\x1f]/g;

const TOKEN = /(?:gh[posur]_|github_pat_|tskey-|(?<![A-Za-z0-9])sk-)[\w-]+/g;
// A prefix that also ends ordinary words counts mid-word only at a gap.
const SPLIT_TOKEN = /sk-[\w-]+/y;
const LOGIN_URL = /https:\/\/login\.tailscale\.com\/a\//gi;
const LINK = /[^\s"'\\]*/y;
// Each match ends where its value starts, so a value is scanned for labels too.
// The last form has no delimiter and counts only where a control sequence was.
const LABEL =
	/bearer[\s\ufdd0]+|(?:password|token)["'\\\]]*[\s\ufdd0]*[:=]+(?:>(?![-+\d]*[^\S\n]*(?:\n|$)))?[\s\ufdd0]*|--(?:password|token)(?!["'\\]*[\s\ufdd0]*[:=])(?:["'\\]+[\s\ufdd0]*,[\s\ufdd0]*|["'\\]*[\s\ufdd0]+)|(?:--(?:password|token)|bearer)(?!["'\\]+[\s\ufdd0]*[,\]]|["'\\\]]*(?:[\s:=\ufdd0]|$))/gi;
const AUTHORITY = /[^\s/]*/y;
const PORT = /^\d*[.,)\];!:>}|&]*$/;
const WORD = /[^\s&;]*/y;
const WHOLE_WORD = /\S*/y;
const STRUCTURED = /["'`\\$]/g;
const SPACE = /\s/g;
const BLOCK_SCALAR = /[|>][-+\d]*(?=[\s&;]|$)/y;
const LIST_STRING =
	/(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')(?=\s*(?:[,\]]|$))/my;
// An element of JSON argv whose value is already masked.
const MASKED_ARGUMENT = /\[REDACTED\](?="(?:,"|\]))/y;

function matchAt(pattern, text, index) {
	pattern.lastIndex = index;
	return pattern.exec(text)?.[0];
}

/** What a stripped sequence leaves behind for the field that it splits. */
function remainder(before, sequence) {
	const kept = [UNFINISHED_URL, UNFINISHED_FIELD].flatMap(
		(pattern) => pattern.exec(sequence)?.slice(1) ?? [],
	);
	if (kept.length > 0) return kept.join("");
	if (!/[:=@]/.test(sequence)) return "";
	const line = before.slice(-1000);
	if (/[:=]/.test(sequence) && /(?:password|token)\s*$/i.test(line)) return ":";
	return sequence.includes("@") && /:\/\/[^\s/]+$/.test(line) ? "@" : "";
}

/** Strip control characters, keeping the positions they were stripped from. */
function normalize(value) {
	const raw = String(value)
		.replace(ENTRY, "\n")
		.replace(/\r\n?/g, "\n")
		.replace(SEPARATORS, GLUE)
		.replace(/[\v\f]/g, " ");
	const gaps = new Set();
	const hidden = [];
	let text = "";
	let from = 0;
	for (const match of raw.matchAll(CONTROLS)) {
		text += raw.slice(from, match.index);
		from = match.index + match[0].length;
		const sequence = match[0].replace(TERMINATOR, "");
		// A stripped quote or backslash still counts as part of its line.
		if (/["'`\\]/.test(sequence)) hidden.push({ at: text.length });
		gaps.add(text.length);
		if (sequence.length > 1) text += remainder(text, sequence);
		gaps.add(text.length);
	}
	return { text: text + raw.slice(from), gaps, hidden };
}

/** Index of the first mark at or after a position. */
function firstFrom(marks, position) {
	let low = 0;
	let high = marks.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (marks[middle].at < position) low = middle + 1;
		else high = middle;
	}
	return low;
}

/** Locate quotes, each linked to the previous one of its kind on its line. */
function findQuotes(text) {
	const quotes = [];
	let previous = new Map();
	let scanned = 0;
	for (const match of text.matchAll(/(?<!\\)(\\*)(["'`])/g)) {
		const { index } = match;
		const depth = match[1].length;
		const at = index + depth;
		if (text.slice(scanned, index).includes("\n")) previous = new Map();
		scanned = at;
		const before = text[index - 1] ?? "\n";
		const after = text[at + 1] ?? "\n";
		const quote = {
			index,
			at,
			depth,
			mark: match[2],
			apostrophe: match[2] === "'" && /\w'\w/.test(text.slice(at - 1, at + 2)),
			// As in b'...', rather than can't.
			prefixed: /(?:^|\W)\w{1,2}$/.test(text.slice(Math.max(0, at - 3), at)),
			opens: /[\s=:,;(<>[{]/.test(before) && !/\s/.test(after),
			closes: /[\s,;:.!?)\]}>]/.test(after) && !/\s/.test(before),
			previous: previous.get(match[0]),
		};
		previous.set(match[0], quote);
		quotes.push(quote);
	}
	return quotes;
}

/** Whether a quote ends a string that was opened before a field's value. */
function encloses(quote, start) {
	return (
		quote.index !== start &&
		quote.closes &&
		quote.previous?.opens &&
		quote.previous.at < start
	);
}

/** Whether quoting read from a position is still open at the limit. */
function staysOpen(quotes, start, limit, isPrivate, seen) {
	let open;
	for (let i = firstFrom(quotes, start); quotes[i]?.at < limit; i++) {
		const quote = quotes[i];
		if (quote.apostrophe) {
			if (!isPrivate(quote.at)) continue;
			// An apostrophe, an opener and a closer can all look the same here.
			if (open ? open.mark === "'" : !quote.prefixed) return true;
		}
		if (!open) {
			// The rest was already read from an earlier position.
			if (encloses(quote, start) || seen.has(i)) return false;
			seen.add(i);
			open = quote;
		} else if (quote.mark === open.mark) {
			// A closer repeats its opener's escaping, after any escaped backslashes.
			if (quote.depth % (2 * (open.depth + 1)) === open.depth) open = undefined;
			// Shells and JSON disagree about these, so assume the quote is open.
			else if (quote.mark === "'" || quote.depth < open.depth) return true;
		}
	}
	return open !== undefined;
}

/** Blank out masked ranges, sorting them, without moving the other text. */
function cover(text, ranges) {
	let covered = "";
	let at = 0;
	for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
		if (end <= at) continue;
		const from = Math.max(start, at);
		covered += text.slice(at, from) + COVERED.repeat(end - from);
		at = end;
	}
	return covered + text.slice(at);
}

/** Find the next match at or after positions that are asked for in order. */
function finder(pattern, text) {
	let found = -1;
	return (from) => {
		if (found < from) {
			pattern.lastIndex = from;
			found = pattern.exec(text)?.index ?? Number.POSITIVE_INFINITY;
		}
		return found;
	};
}

/** Locate masked ranges, and the first line whose value may run past it. */
function scan({ text, gaps, hidden }) {
	const quotes = findQuotes(text);
	const ranges = [];
	const starts = [];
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
	const hides = (from, to) => hidden[firstFrom(hidden, from)]?.at <= to;
	let valueFrom = 0;
	let valueEnd = 0;
	const addValue = (start, wordPattern, from = start, inList = false) => {
		if (
			matchAt(MASKED_ARGUMENT, text, start) &&
			encloses(quotes[firstFrom(quotes, start)], start)
		)
			return;
		if (matchAt(BLOCK_SCALAR, text, start))
			blockEnd = Math.min(blockEnd, endOfLine(start));
		const item = inList && matchAt(LIST_STRING, text, start);
		if (!item) starts.push(start);
		// The value of a label inside a masked value is masked already.
		if (valueFrom <= start && start < valueEnd) return;
		if (item) {
			ranges.push({ start: start + 1, end: start + item.length - 1 });
			return;
		}
		const word = matchAt(wordPattern, text, start);
		const wordEnd = start + word.length;
		const structured = /["'`\\$]/.test(word) || hides(from, wordEnd);
		if (!word && !structured) return;
		valueFrom = start;
		valueEnd = structured ? endOfLine(start) : wordEnd;
		ranges.push({ start, end: valueEnd });
	};

	for (const { index, 0: token } of text.matchAll(TOKEN))
		ranges.push({ start: index, end: index + token.length });
	let tokenEnd = 0;
	for (const start of gaps) {
		const token = start >= tokenEnd && matchAt(SPLIT_TOKEN, text, start);
		if (!token) continue;
		tokenEnd = start + token.length;
		ranges.push({ start, end: tokenEnd });
	}
	let pending = false;
	for (const match of text.matchAll(LABEL)) {
		const [label] = match;
		const start = match.index + label.length;
		if (/\w$/.test(label) && !gaps.has(start)) continue;
		const delimiter = label.search(/[\s:=\ufdd0]/);
		pending = start === text.length;
		addValue(
			start,
			/^bearer/i.test(label) ? WHOLE_WORD : WORD,
			delimiter < 0 ? start : match.index + delimiter,
			label.includes(","),
		);
	}

	const masked = cover(text, ranges);
	let outerEnd = 0;
	for (const { index } of text.matchAll(/:\/\//g)) {
		const start = index + 3;
		// A mask does not end an authority, but it can hold further ones.
		const source = start < outerEnd ? text : masked;
		const authorityEnd = start + matchAt(AUTHORITY, source, start).length;
		outerEnd = Math.max(outerEnd, authorityEnd);
		const authority = text.slice(start, authorityEnd);
		const at = authority.lastIndexOf("@");
		if (at > 0) {
			if (authority.slice(0, at) === MASK) continue;
			const later = quotes[firstFrom(quotes, start + at)];
			const open =
				authority.endsWith("\\") ||
				(later?.at < authorityEnd && !encloses(later, start)) ||
				staysOpen(quotes, start, authorityEnd, () => true, new Set());
			ranges.push({ start, end: open ? endOfLine(start) : start + at });
			starts.push(start);
			continue;
		}
		const quote = quotes[firstFrom(quotes, start)];
		const end =
			quote?.at < authorityEnd && encloses(quote, start)
				? quote.index
				: authorityEnd;
		const host = text.slice(start, end).split(/[?#\ufdd0]/, 1)[0];
		const colon = host.indexOf(":");
		if (colon < 0 || host.startsWith("[")) continue;
		if (!PORT.test(host.slice(colon + 1)) || hides(start, end))
			addValue(start + colon + 1, WHOLE_WORD);
	}

	// A mask inside a login link does not end it.
	const linked = cover(text, ranges);
	let linkEnd = 0;
	for (const { index, 0: prefix } of text.matchAll(LOGIN_URL)) {
		if (index < linkEnd) continue;
		linkEnd = index + matchAt(LINK, linked, index).length;
		if (linkEnd > index + prefix.length)
			ranges.push({ start: index, end: linkEnd });
	}

	const view = cover(text, ranges);
	const isPrivate = (index) => view[index] === COVERED;
	starts.sort((a, b) => a - b);
	const nextStructured = finder(STRUCTURED, text);
	const nextSpace = finder(SPACE, text);
	const seen = new Set();
	let nextStart = 0;
	let checked = -1;
	for (const { start } of ranges) {
		if (start <= checked) continue;
		const from = text.lastIndexOf("\n", start - 1) + 1;
		checked = endOfLine(start);
		let open =
			checked >= blockEnd ||
			hides(from, checked) ||
			/(?<!\\)(?:\\\\)*\\$/.test(text.slice(from, checked)) ||
			staysOpen(quotes, from, checked, isPrivate, seen);
		// An earlier quote may have paired with one that opens a later value.
		for (; !open && starts[nextStart] <= checked; nextStart++) {
			const value = starts[nextStart];
			if (value >= from && nextStructured(value) < nextSpace(value))
				open = staysOpen(quotes, value, checked, isPrivate, seen);
		}
		if (open) return { ranges, cut: checked, pending };
	}
	return { ranges, cut: -1, pending };
}

export function redactLog(value) {
	const normalized = normalize(value);
	const { text } = normalized;
	const { ranges, cut } = scan(normalized);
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
	return safe.replaceAll(GLUE, " ");
}

/** Redact arguments, including a value held in the element after its flag. */
export function redactArgv(argv) {
	let isValue = false;
	return argv.map((arg) => {
		const { text } = normalize(arg);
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
		const end = longLine ? tail.search(/[\r\n]/) : -1;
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
			const end = tail.slice(from).search(/[\r\n]/);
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

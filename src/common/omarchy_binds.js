import fs from "node:fs";
import path from "node:path";

/**
 * Static reader for Omarchy 4.6 Lua bind calls, shared by the overlay tests and
 * future drift checks. It resolves the chord expressions Omarchy itself uses
 * (string concatenation, `keyboard.key("SLASH")`, locals and numeric for-loops)
 * and skips anything it cannot resolve rather than guessing.
 */

const MODIFIER_ORDER = ["SUPER", "CTRL", "SHIFT", "ALT"];

/** Bind APIs and the operations each one performs, in execution order. */
const CALL_OPERATIONS = {
	"hl.unbind": ["unbind"],
	"o.rebind": ["unbind", "bind"],
	"o.bind": ["bind"],
	"o.bind_toggle": ["bind"],
	"o.bind_hold": ["bind"],
};

const CALL_PATTERN =
	/(?<![\w.])(hl\.unbind|o\.rebind|o\.bind_toggle|o\.bind_hold|o\.bind)\s*\(/g;
const LOOP_PATTERN = /(?<![\w.])for\s+(\w+)\s*=\s*(\d+)\s*,\s*(\d+)\s+do\b/g;
const LOCAL_PATTERN = /(?<![\w.])local\s+(\w+)\s*=\s*([^\n]+)/g;
const BLOCK_WORD_PATTERN = /(?<![\w.])(if|do|function|repeat|end|until)\b/g;

export function canonicalChord(chord) {
	const parts = chord.split("+").map((part) => part.trim());
	const key = parts.pop();
	const rank = (modifier) => {
		const index = MODIFIER_ORDER.indexOf(modifier);
		return index < 0 ? MODIFIER_ORDER.length : index;
	};
	return [...parts.toSorted((left, right) => rank(left) - rank(right)), key]
		.filter(Boolean)
		.join(" + ");
}

/**
 * Blank comments (code view) and additionally string contents (structure
 * view) with spaces so offsets stay aligned with the original source.
 */
function maskSource(source) {
	let code = "";
	let structure = "";
	let quote = null;
	let comment = false;
	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		if (comment) {
			if (character === "\n") comment = false;
			const blank = character === "\n" ? "\n" : " ";
			code += blank;
			structure += blank;
			continue;
		}
		if (quote) {
			code += character;
			structure += character === quote ? character : " ";
			if (character === "\\") {
				code += source[index + 1] ?? "";
				structure += " ";
				index += 1;
			} else if (character === quote) quote = null;
			continue;
		}
		if (character === "-" && source[index + 1] === "-") {
			comment = true;
			code += " ";
			structure += " ";
			continue;
		}
		if (character === '"' || character === "'") quote = character;
		code += character;
		structure += character;
	}
	return { code, structure };
}

/** Numeric for-loops with their body span, found on the structure view. */
function findLoops(structure) {
	return [...structure.matchAll(LOOP_PATTERN)].map((match) => {
		const bodyStart = match.index + match[0].length;
		let depth = 1;
		let end = structure.length;
		for (const word of structure
			.slice(bodyStart)
			.matchAll(BLOCK_WORD_PATTERN)) {
			if (word[1] === "end" || word[1] === "until") depth -= 1;
			else depth += 1;
			if (depth === 0) {
				end = bodyStart + word.index;
				break;
			}
		}
		return {
			name: match[1],
			from: Number(match[2]),
			to: Number(match[3]),
			start: bodyStart,
			end,
		};
	});
}

/** The first call argument's source text, up to a top-level `,` or `)`. */
function firstArgument(code, start) {
	let depth = 0;
	let quote = null;
	for (let index = start; index < code.length; index += 1) {
		const character = code[index];
		if (quote) {
			if (character === "\\") index += 1;
			else if (character === quote) quote = null;
			continue;
		}
		if (character === '"' || character === "'") quote = character;
		else if ("([{".includes(character)) depth += 1;
		else if (")]}".includes(character)) {
			if (depth === 0) return code.slice(start, index).trim();
			depth -= 1;
		} else if (character === "," && depth === 0)
			return code.slice(start, index).trim();
	}
	return null;
}

function splitConcatenation(expression) {
	const terms = [];
	let depth = 0;
	let quote = null;
	let termStart = 0;
	for (let index = 0; index < expression.length; index += 1) {
		const character = expression[index];
		if (quote) {
			if (character === "\\") index += 1;
			else if (character === quote) quote = null;
			continue;
		}
		if (character === '"' || character === "'") quote = character;
		else if (character === "(") depth += 1;
		else if (character === ")") depth -= 1;
		else if (
			character === "." &&
			expression[index + 1] === "." &&
			depth === 0
		) {
			terms.push(expression.slice(termStart, index).trim());
			termStart = index + 2;
			index += 1;
		}
	}
	terms.push(expression.slice(termStart).trim());
	return terms;
}

function evaluate(expression, scope, depth = 0) {
	if (expression === null || depth > 8) return null;
	let value = "";
	for (const term of splitConcatenation(expression)) {
		const resolved = evaluateTerm(term, scope, depth);
		if (resolved === null) return null;
		value += resolved;
	}
	return value;
}

function evaluateTerm(term, scope, depth) {
	const literal = term.match(/^"((?:[^"\\]|\\.)*)"$|^'((?:[^'\\]|\\.)*)'$/);
	if (literal) return literal[1] ?? literal[2];
	const keysym = term.match(/^keyboard\.key\(\s*["'](\w+)["']\s*\)$/);
	if (keysym) return scope.keyMap[keysym[1]] ?? keysym[1];
	const tostring = term.match(/^tostring\((.+)\)$/);
	if (tostring) return evaluateNumber(tostring[1], scope);
	if (/^\d+$/.test(term)) return term;
	if (/^\w+$/.test(term)) {
		if (term in scope.loopValues) return String(scope.loopValues[term]);
		const definition = scope.locals
			.filter(({ name, index }) => name === term && index < scope.index)
			.at(-1);
		return definition
			? evaluate(
					definition.expression,
					{ ...scope, index: definition.index },
					depth + 1,
				)
			: null;
	}
	return null;
}

function evaluateNumber(expression, scope) {
	const sum = expression.match(/^\s*(\w+)\s*(?:\+\s*(\d+))?\s*$/);
	if (!sum) return null;
	const base = /^\d+$/.test(sum[1]) ? Number(sum[1]) : scope.loopValues[sum[1]];
	return base === undefined ? null : String(base + Number(sum[2] ?? 0));
}

function loopValueCombinations(loops) {
	return loops.reduce(
		(combinations, loop) =>
			combinations.flatMap((values) =>
				Array.from(
					{ length: Math.max(0, loop.to - loop.from + 1) },
					(_, step) => ({
						...values,
						[loop.name]: loop.from + step,
					}),
				),
			),
		[{}],
	);
}

/**
 * Ordered bind/unbind operations with canonical chords. `o.rebind` yields an
 * unbind then a bind of the same chord; unresolvable chords are skipped.
 * `keyMap` models Omarchy's layout-dependent `keyboard.key()`: it maps a
 * keysym such as SLASH to the keycode a layout binds instead (e.g.
 * `{ SLASH: "code:61" }` on German); unmapped keysyms resolve to themselves.
 */
export function parseBindOperations(source, { keyMap = {} } = {}) {
	const { code, structure } = maskSource(source);
	const loops = findLoops(structure);
	const locals = [...code.matchAll(LOCAL_PATTERN)].map((match) => ({
		name: match[1],
		expression: match[2].trim(),
		index: match.index,
	}));
	const operations = [];
	for (const call of code.matchAll(CALL_PATTERN)) {
		const api = call[1];
		const argument = firstArgument(code, call.index + call[0].length);
		const enclosing = loops.filter(
			(loop) => loop.start <= call.index && call.index < loop.end,
		);
		for (const loopValues of loopValueCombinations(enclosing)) {
			const chord = evaluate(argument, {
				index: call.index,
				locals,
				loopValues,
				keyMap,
			});
			if (chord === null) continue;
			CALL_OPERATIONS[api].forEach((type, offset) => {
				operations.push({
					type,
					chord: canonicalChord(chord),
					api,
					index: call.index + offset,
				});
			});
		}
	}
	return operations;
}

function luaFilesBelow(fsImpl, directory) {
	return fsImpl
		.readdirSync(directory, { withFileTypes: true })
		.toSorted((left, right) => left.name.localeCompare(right.name))
		.flatMap((entry) => {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) return luaFilesBelow(fsImpl, entryPath);
			return entry.isFile() && entry.name.endsWith(".lua") ? [entryPath] : [];
		});
}

/**
 * Canonical chords bound by every stock Lua file below `hyprDirectory`,
 * resolving `keyboard.key()` through `keyMap` as parseBindOperations does.
 */
export function stockBindChords(
	hyprDirectory,
	{ fsImpl = fs, keyMap = {} } = {},
) {
	return new Set(
		luaFilesBelow(fsImpl, hyprDirectory).flatMap((file) =>
			parseBindOperations(fsImpl.readFileSync(file, "utf8"), { keyMap })
				.filter(({ type }) => type === "bind")
				.map(({ chord }) => chord),
		),
	);
}

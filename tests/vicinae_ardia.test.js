import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { createArdiaClient } from "../configs/vicinae/ardia/ardia.js";

const extension = new URL("../configs/vicinae/ardia/", import.meta.url);

test("Vicinae discovers four separate Ardia searches and Ask Gemini", () => {
	const manifestPath = new URL("package.json", extension);
	const commands = existsSync(manifestPath)
		? JSON.parse(readFileSync(manifestPath, "utf8")).commands
		: [];
	expect(commands.map(({ name, mode }) => [name, mode])).toEqual([
		["personal-tabs", "view"],
		["work-tabs", "view"],
		["personal-bookmarks", "view"],
		["work-bookmarks", "view"],
		["ask-gemini", "view"],
	]);
	for (const { name } of commands) {
		expect(existsSync(new URL(`${name}.js`, extension))).toBe(true);
	}
});

const profiles = [
	{ name: "Personal", id: "default", sharesDataWith: [] },
	{ name: "Work", id: "p-work", sharesDataWith: [] },
];
const workTab = {
	id: "tab-1",
	profile: "p-work",
	container: null,
	title: "Example",
	customTitle: "Work docs",
	url: "https://work.example/document",
};
const bookmark = {
	id: "bookmark-1",
	kind: "url",
	title: "Example bookmark",
	url: "https://work.example/?a=1&b=$(literal)",
};

let home;
let client;
let callsPath;
let repliesPath;

function replies(overrides = {}) {
	writeFileSync(
		repliesPath,
		JSON.stringify({
			"profiles.list": profiles,
			"tabs.get": workTab,
			"tabs.focus": { ok: true, focused: true },
			"bookmarks.search": { items: [bookmark] },
			"tabs.open": { ok: true, results: [{ op: "open", tabs: [workTab.id] }] },
			...overrides,
		}),
	);
}

function calls() {
	return readFileSync(callsPath, "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function call(method, params) {
	const args = ["call", method];
	if (params) args.push("--params", JSON.stringify(params));
	return [...args, "--json"];
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "haoshoku-vicinae-ardia-"));
	callsPath = join(home, "calls.jsonl");
	repliesPath = join(home, "replies.json");
	const fakeArdia = join(
		home,
		".local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia",
	);
	const fakeHyprctl = join(home, "hyprctl");
	mkdirSync(dirname(fakeArdia), { recursive: true });
	writeFileSync(callsPath, "");
	const source = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n");
const replies = JSON.parse(readFileSync(${JSON.stringify(repliesPath)}, "utf8"));
const key = args[0] === "tabs" ? "tabs.open" : args[1];
const reply = replies[key];
if (reply?.invalidUtf8) process.stdout.write(Buffer.from([0x22, 0xff, 0x22]));
else if (reply?.stderr) { process.stderr.write(reply.stderr); process.exitCode = 1; }
else if (args[0] !== "dispatch") process.stdout.write(JSON.stringify(reply));
`;
	for (const file of [fakeArdia, fakeHyprctl])
		writeFileSync(file, source, { mode: 0o700 });
	replies();
	client = createArdiaClient({ home, hyprland: false });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

test("tab queries send the exact profile ID and hide private, container and unsafe tabs", async () => {
	const personalTab = { ...workTab, id: "tab-2", profile: "default" };
	replies({
		"tabs.list": [
			workTab,
			personalTab,
			{ ...workTab, id: "tab-3", profile: "incognito:w-1@p-work" },
			{ ...workTab, id: "tab-4", container: "finance" },
			{ ...workTab, id: "tab-5", container: undefined },
			{ ...workTab, id: "tab-6", url: "file:///private" },
			{ ...workTab, id: "--bad-id" },
		],
	});
	expect(await client.listTabs("Work")).toEqual([
		{
			id: "tab-1",
			profile: "p-work",
			title: "Work docs",
			host: "work.example",
		},
	]);
	expect((await client.listTabs("Personal")).map((row) => row.id)).toEqual([
		"tab-2",
	]);
	expect(calls()).toEqual([
		call("profiles.list"),
		call("tabs.list", { profile: "p-work" }),
		call("profiles.list"),
		call("tabs.list", { profile: "default" }),
	]);
});

test("missing, ambiguous and private profiles stop before any query", async () => {
	for (const rows of [
		[profiles[0]],
		[...profiles, { ...profiles[1], id: "p-other" }],
		[{ name: "Work", id: "incognito:w-1@p-work" }],
	]) {
		replies({ "profiles.list": rows });
		await expect(client.listTabs("Work")).rejects.toThrow(
			"single profile named Work",
		);
	}
	expect(calls()).toEqual(Array(3).fill(call("profiles.list")));
});

test("focus rechecks both the current profile ID and the selected tab", async () => {
	const item = { id: workTab.id, profile: workTab.profile };
	replies({
		"profiles.list": [profiles[0], { name: "Work", id: "p-replaced" }],
	});
	await expect(client.focusTab("Work", item)).rejects.toThrow(
		"profile changed",
	);
	replies({ "tabs.get": { ...workTab, container: "other" } });
	await expect(client.focusTab("Work", item)).rejects.toThrow(
		"no longer available",
	);
	replies({ "tabs.get": { ...workTab, profile: "default" } });
	await expect(client.focusTab("Work", item)).rejects.toThrow(
		"no longer available",
	);
	expect(calls()).toEqual([
		call("profiles.list"),
		call("profiles.list"),
		call("tabs.get", { tab: workTab.id }),
		call("profiles.list"),
		call("tabs.get", { tab: workTab.id }),
	]);
});

test("bookmark queries and URLs reach the native CLI as single arguments", async () => {
	const query = '"; $(literal)';
	replies({
		"bookmarks.search": {
			items: [
				bookmark,
				{ ...bookmark, id: "bm-2", kind: "folder" },
				{ ...bookmark, id: "bm-3", url: "javascript:alert(1)" },
				{ ...bookmark, id: "bm-4", url: "https://user:pass@work.example/" },
				{ ...bookmark, id: "bm-5", url: "http:///work.example/" },
			],
		},
	});
	const items = await client.searchBookmarks("Work", query);
	expect(items.map((item) => item.id)).toEqual([bookmark.id]);
	await client.openBookmark("Work", items[0]);
	await expect(
		client.openBookmark("Work", { ...items[0], url: "file:///private" }),
	).rejects.toThrow("HTTP or HTTPS");
	expect(calls()).toEqual([
		call("profiles.list"),
		call("bookmarks.search", { profile: "p-work", query }),
		call("profiles.list"),
		[
			"tabs",
			"open",
			"--profile",
			"p-work",
			"--activate",
			bookmark.url,
			"--json",
		],
		call("tabs.get", { tab: workTab.id }),
		call("tabs.focus", { tab: workTab.id }),
		call("profiles.list"),
	]);
});

test("shared Ardia stores cannot expose another profile's bookmarks", async () => {
	replies({
		"profiles.list": [
			{ ...profiles[0], sharesDataWith: ["p-work"] },
			{ ...profiles[1], sharesDataWith: ["default"] },
		],
	});
	await expect(client.searchBookmarks("Work", "")).rejects.toThrow(
		"shares browser data",
	);
	await expect(
		client.openBookmark("Personal", { ...bookmark, profile: "default" }),
	).rejects.toThrow("shares browser data");
	expect(calls()).toEqual([call("profiles.list"), call("profiles.list")]);
});

test("focus reveals the Ardia overlay only when it is hidden", async () => {
	const hyprland = createArdiaClient({
		home,
		hyprland: true,
		hyprctl: join(home, "hyprctl"),
	});
	const clients = [
		{
			class: "ardia",
			workspace: { address: "special:browser-flux", name: "Browser" },
		},
	];
	const target = { profile: workTab.profile, id: workTab.id };
	replies({ clients, monitors: [{ specialWorkspace: { name: "" } }] });
	await hyprland.focusTab("Work", target);
	replies({
		clients,
		monitors: [
			{ specialWorkspace: { name: "" } },
			{
				specialWorkspace: { address: "special:browser-flux", name: "Browser" },
			},
		],
	});
	await hyprland.focusTab("Work", target);
	const common = [
		call("profiles.list"),
		call("tabs.get", { tab: workTab.id }),
		["-j", "clients"],
		["-j", "monitors"],
	];
	expect(calls()).toEqual([
		...common,
		["dispatch", 'hl.dsp.workspace.toggle_special("browser-flux")'],
		call("tabs.focus", { tab: workTab.id }),
		...common,
		call("tabs.focus", { tab: workTab.id }),
	]);
});

test("CLI refusals and invalid UTF-8 surface without browser data", async () => {
	replies({ "tabs.list": { stderr: "https://private.example/refused" } });
	await expect(client.listTabs("Work")).rejects.toThrow(
		/^Ardia did not respond\./,
	);
	replies({ "tabs.list": { invalidUtf8: true } });
	await expect(client.listTabs("Work")).rejects.toThrow(
		/^Ardia did not respond\./,
	);
});

const geminiUrl = "https://gemini.google.com/app";
const geminiTab = { ...workTab, profile: "p-personal", url: geminiUrl };
const geminiReplies = {
	"profiles.list": [
		{ name: "Personal", id: geminiTab.profile, sharesDataWith: ["p-work"] },
		profiles[1],
	],
	"tabs.get": geminiTab,
};
const openGemini = [
	"tabs",
	"open",
	"--profile",
	geminiTab.profile,
	geminiUrl,
	"--json",
];
const question = '  Explain "$USER" & $(literal)\nQué significa? 🤔  ';

function geminiView() {
	const entry = new URL("ask-gemini.js", extension);
	expect(existsSync(entry)).toBe(true);
	const exports = {};
	const events = [];
	const refs = [];
	let fieldValue;
	let refIndex;
	let cleanup;
	const react = {
		createElement: (type, props, ...children) => ({ type, props, children }),
		useState: (initial) => [
			fieldValue ?? initial,
			(value) => {
				fieldValue = value;
			},
		],
		useRef(initial) {
			refs[refIndex] ??= { current: initial };
			return refs[refIndex++];
		},
		useEffect: (mount) => {
			cleanup ??= mount();
		},
	};
	const modules = {
		react,
		"./ardia.js": { createArdiaClient: () => client },
		"@vicinae/api": {
			Action: Object.assign(() => {}, { SubmitForm: "SubmitForm" }),
			ActionPanel: "ActionPanel",
			Form: { TextArea: "TextArea", Description: "Description" },
			Clipboard: {
				copy: async (text, options) =>
					events.push(["copy", text, options, calls()]),
			},
			Toast: { Style: { Failure: "failure" } },
			showToast: async ({ title }) => events.push(["toast", title]),
			closeMainWindow: async () => events.push(["close"]),
		},
	};
	runInNewContext(readFileSync(entry, "utf8"), {
		AbortController,
		exports,
		require(name) {
			if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
			return modules[name];
		},
	});

	const render = () => {
		refIndex = 0;
		return exports.default();
	};
	const actions = () => render().props.actions.children;
	return {
		render,
		events,
		unmount: () => cleanup?.(),
		type: (text) => render().children[0].props.onChange(text),
		submit: () => actions()[0].props.onSubmit(),
		cancel: () => actions()[1].props.onAction(),
	};
}

test("Ask Gemini copies exactly the submitted text after a verified Personal tab focus", async () => {
	replies(geminiReplies);
	const view = geminiView();
	const form = view.render();
	expect(form.props.enableDrafts).toBe(false);
	expect(form.children[0].props.storeValue).toBe(false);
	expect(form.children[1].props.text).toContain("Ctrl+V");
	expect(form.children[1].props.text).toContain("Enter");
	expect(form.props.actions.children[0].props.title).toBe(
		"Copy Question & Open Gemini",
	);
	view.type(question);
	expect(calls()).toEqual([]);
	expect(view.events).toEqual([]);

	await view.submit();

	const expected = [
		call("profiles.list"),
		openGemini,
		call("tabs.get", { tab: geminiTab.id }),
		call("tabs.focus", { tab: geminiTab.id }),
	];
	expect(calls()).toEqual(expected);
	expect(view.events).toEqual([
		["copy", question, { concealed: true }, expected],
		["close"],
	]);
	expect(view.render().children[0].props.value).toBe("");
});

test("Ask Gemini leaves the clipboard and browser alone on blank input or cancellation", async () => {
	const view = geminiView();
	view.type(" \t\n ");
	await view.submit();
	expect(view.events).toEqual([["toast", "Enter a question."]]);
	view.type(question);
	await view.cancel();
	expect(view.events).toEqual([["toast", "Enter a question."], ["close"]]);
	expect(view.render().children[0].props.value).toBe("");
	expect(calls()).toEqual([]);
});

test("unmounting Ask Gemini during an action prevents any clipboard write", async () => {
	replies(geminiReplies);
	const view = geminiView();
	view.type(question);
	const pending = view.submit();
	view.unmount();
	await pending;
	expect(view.events).toEqual([]);
});

test.each([
	["the launch failed", { "tabs.open": { ok: false } }, []],
	[
		"tabs.get returned Work",
		{ "tabs.get": workTab },
		[call("tabs.get", { tab: geminiTab.id })],
	],
	[
		"tabs.get returned a container",
		{ "tabs.get": { ...geminiTab, container: "another" } },
		[call("tabs.get", { tab: geminiTab.id })],
	],
	[
		"focus failed",
		{ "tabs.focus": { ok: true, focused: false } },
		[
			call("tabs.get", { tab: geminiTab.id }),
			call("tabs.focus", { tab: geminiTab.id }),
		],
	],
])("Ask Gemini keeps the question local when %s", async (_reason, overrides, followup) => {
	replies({ ...geminiReplies, ...overrides });
	const view = geminiView();
	view.type(question);
	await view.submit();
	expect(calls()).toEqual([call("profiles.list"), openGemini, ...followup]);
	expect(view.events).toEqual([
		["toast", "Could not open Gemini or copy the question."],
	]);
	expect(view.render().children[0].props.value).toBe(question);
});

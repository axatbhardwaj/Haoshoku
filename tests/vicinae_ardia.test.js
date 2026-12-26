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
import { createArdiaClient } from "../configs/vicinae/ardia/ardia.js";

const extension = new URL("../configs/vicinae/ardia/", import.meta.url);

test("Vicinae discovers separate Personal and Work tab and bookmark views", () => {
	const manifestPath = new URL("package.json", extension);
	const commands = existsSync(manifestPath)
		? JSON.parse(readFileSync(manifestPath, "utf8")).commands
		: [];
	expect(commands.map(({ name, mode }) => [name, mode])).toEqual([
		["personal-tabs", "view"],
		["work-tabs", "view"],
		["personal-bookmarks", "view"],
		["work-bookmarks", "view"],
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

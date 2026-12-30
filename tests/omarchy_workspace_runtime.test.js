import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OMAKADE_AUTOSTART_LINE } from "../src/helpers/configure_gaming.js";
import {
	lua,
	runWorkspacesLua,
	workspacesModule,
} from "./workspaces_lua_harness.js";

const luaIt = lua ? it : it.skip;

// Three monitors listed out of geometric order with connector names that no
// longer match any table: placement must follow monitor.x alone.
const threeMonitors = `
monitors = {
  { name = "HDMI-A-1", x = 5000, block = 2, transform = 0 },
  { name = "DP-2", x = 0, block = 4, transform = 1 },
  { name = "DP-1", x = 1440, block = 3, transform = 0 },
}
active_monitor = "DP-1"
`;
const appClasses = [
	"notion",
	"com.haoshoku.ws7",
	"com.t3tools.T3Code",
	"dev.zed.Zed",
	"io.github.tsouth89.Omakade",
	"vesktop",
	"teams-for-linux",
];

function run(scenario, options) {
	const result = runWorkspacesLua(scenario, options);
	if (result.exitCode !== 0) console.error(result.stderr);
	return result;
}

function placements(setup) {
	const opens = appClasses
		.map((cls) => `open(${JSON.stringify(cls)}, ${JSON.stringify(cls)})`)
		.join("\n");
	return run(`${setup}\nload_workspaces()\n${opens}\nreport(obs.moves)`)
		.reports[0];
}

function moves(entries) {
	return entries.map(([cls, workspace]) => ({
		follow: false,
		window: `address:${cls}`,
		workspace: String(workspace),
	}));
}

describe("workspaces.lua geometric placement", () => {
	luaIt(
		"places 3-monitor apps by monitor.x with Gaming on middle slot 2",
		() => {
			expect(placements(threeMonitors)).toEqual(
				moves([
					["notion", 41],
					["com.haoshoku.ws7", 42],
					["com.t3tools.T3Code", 31],
					["dev.zed.Zed", 33],
					["io.github.tsouth89.Omakade", 32],
					["vesktop", 21],
					["teams-for-linux", 22],
				]),
			);
		},
	);

	luaIt(
		"uses the 2-monitor default: primary on left, secondary on right",
		() => {
			expect(
				placements(`monitors = {
  { name = "DP-9", x = 2560, block = 5 },
  { name = "eDP-1", x = 0, block = 1 },
}`),
			).toEqual(
				moves([
					["notion", 53],
					["com.haoshoku.ws7", 14],
					["com.t3tools.T3Code", 11],
					["dev.zed.Zed", 13],
					["io.github.tsouth89.Omakade", 12],
					["vesktop", 51],
					["teams-for-linux", 52],
				]),
			);
		},
	);

	luaIt(
		"places all single-monitor apps inside 1-7 with Gaming on slot 2",
		() => {
			expect(
				placements('monitors = { { name = "eDP-1", x = 0, block = 0 } }'),
			).toEqual(
				moves([
					["notion", 7],
					["com.haoshoku.ws7", 4],
					["com.t3tools.T3Code", 1],
					["dev.zed.Zed", 3],
					["io.github.tsouth89.Omakade", 2],
					["vesktop", 5],
					["teams-for-linux", 6],
				]),
			);
		},
	);

	luaIt("skips mirrors and breaks equal-x ties by monitor name", () => {
		const result = run(`
monitors = {
  { name = "DP-3", x = 0, block = 7 },
  { name = "DP-2", x = 0, block = 6 },
  { name = "HDMI-A-2", x = -1920, block = 9, is_mirror = true },
}
load_workspaces()
open("notion", "notion")
open("com.t3tools.T3Code", "t3")
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{ follow: false, window: "address:notion", workspace: "73" },
			{ follow: false, window: "address:t3", workspace: "61" },
		]);
	});

	luaIt("never hijacks generic Ghostty or near-miss classes", () => {
		const result = run(`${threeMonitors}
load_workspaces()
for _, class in ipairs({
  "com.mitchellh.ghostty", "brave-www.notion.so__-Default", "Notion",
  "notion-desktop", "teams-for-linux2", "Vesktop", "dev.zed.Zed-preview",
}) do open(class) end
report(obs.moves)`);
		expect(result.reports).toEqual([{}]);
	});

	luaIt(
		"leaves windows alone without monitors or with native workspaces off",
		() => {
			const result = run(`
load_workspaces()
open("vesktop")
report(obs.moves)
report(active_rules())
o.workspaces.enabled = false
${threeMonitors}
emit("config.reloaded")
open("vesktop")
report(obs.moves)
report(active_rules())`);
			const scrolling = {
				"special:browser-flux": {
					layout: "scrolling",
					workspace: "special:browser-flux",
				},
				"special:communication": {
					layout: "scrolling",
					workspace: "special:communication",
				},
				"special:stash": {
					layout: "scrolling",
					workspace: "special:stash",
				},
			};
			expect(result.reports).toEqual([{}, scrolling, {}, scrolling]);
		},
	);
});

describe("workspaces.lua workspace rules", () => {
	const owned = (workspace, monitor) => ({
		monitor,
		persistent: true,
		workspace,
	});
	const portrait = (range) => ({
		layout: "lua:haoshoku-portrait-rows",
		workspace: range,
	});
	const scrollingRule = (workspace) => ({
		layout: "scrolling",
		workspace,
	});

	luaIt(
		"pins 5 left, 7 middle and 5 right, with portrait rows and scrolling overlays",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
report(active_rules())`);
			const expected = {
				"r[41-50] m[DP-2]": portrait("r[41-50] m[DP-2]"),
				"special:browser-flux": scrollingRule("special:browser-flux"),
				"special:communication": scrollingRule("special:communication"),
				"special:stash": scrollingRule("special:stash"),
			};
			for (let s = 1; s <= 5; s++)
				expected[String(20 + s)] = owned(String(20 + s), "HDMI-A-1");
			for (let s = 1; s <= 7; s++)
				expected[String(30 + s)] = owned(String(30 + s), "DP-1");
			for (let s = 1; s <= 5; s++)
				expected[String(40 + s)] = owned(String(40 + s), "DP-2");
			expect(result.reports[0]).toEqual(expected);
		},
	);

	luaIt("pins 7 on the primary of two monitors and 7 on a single one", () => {
		const pinnedIds = (monitors) =>
			Object.values(
				run(`${monitors}
load_workspaces()
report(active_rules())`).reports[0],
			)
				.filter((rule) => rule.persistent)
				.map((rule) => Number(rule.workspace))
				.sort((left, right) => left - right);
		expect(
			pinnedIds(`monitors = {
  { name = "DP-9", x = 2560, block = 5 },
  { name = "eDP-1", x = 0, block = 1 },
}`),
		).toEqual([11, 12, 13, 14, 15, 16, 17, 51, 52, 53, 54, 55]);
		expect(
			pinnedIds('monitors = { { name = "eDP-1", x = 0, block = 0 } }'),
		).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});

	luaIt(
		"moves the portrait layout when monitors rotate (transforms 3, 5 and 7)",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
for _, transform in ipairs({ 3, 5, 7 }) do
  monitors[2].transform = 0
  monitors[3].transform = transform
  emit("monitor.layout_changed")
  report(active_rules())
end`);
			expect(result.reports).toHaveLength(3);
			for (const rules of result.reports) {
				expect(rules["r[41-50] m[DP-2]"]).toBeUndefined();
				expect(rules["r[31-40] m[DP-1]"]).toEqual(portrait("r[31-40] m[DP-1]"));
				expect(rules["41"]).toEqual(owned("41", "DP-2"));
				expect(rules["26"]).toBeUndefined();
			}
		},
	);

	luaIt(
		"keeps stock and user rules sharing a selector enabled across rebuilds",
		() => {
			const result = run(`${threeMonitors}
-- o.workspace_mode saves numeric selectors like these before the module loads.
local saved = hl.workspace_rule({ workspace = "31", layout = "scrolling", gaps_in = 12 })
local spare = hl.workspace_rule({ workspace = "29", layout = "monocle" })
load_workspaces()
monitors[2].transform = 0
emit("monitor.layout_changed")
emit("monitor.removed", { name = "DP-1" })
table.remove(monitors, 3)
fire_timers()
emit("config.reloaded")
report({ saved = saved:is_enabled(), spare = spare:is_enabled(), rules = active_rules() })`);
			const [{ saved, spare, rules }] = result.reports;
			expect({ saved, spare }).toEqual({ saved: true, spare: true });
			// DP-1 left: its slots stop being persistent, but the saved mode stays.
			expect(rules["31"]).toEqual({
				gaps_in: 12,
				layout: "scrolling",
				monitor: "DP-1",
				persistent: false,
				workspace: "31",
			});
			expect(rules["29"]).toEqual({ layout: "monocle", workspace: "29" });
		},
	);

	luaIt(
		"leaves a user rule on the same bare range enabled through rotation and unplug",
		() => {
			const result = run(`${threeMonitors}
local user = hl.workspace_rule({ workspace = "r[41-50]", gaps_out = 8 })
load_workspaces()
monitors[2].transform = 0
emit("monitor.layout_changed")
monitors[2].transform = 1
emit("monitor.layout_changed")
emit("monitor.removed", { name = "DP-2" })
table.remove(monitors, 2)
fire_timers()
report({ user = user:is_enabled(), rules = active_rules() })`);
			const [{ user, rules }] = result.reports;
			expect(user).toBe(true);
			expect(rules["r[41-50]"]).toEqual({ gaps_out: 8, workspace: "r[41-50]" });
			expect(rules["r[41-50] m[DP-2]"]).toBeUndefined();
		},
	);

	luaIt("defers monitor.removed work until Hyprland's teardown returns", () => {
		const result = run(`${threeMonitors}
load_workspaces()
emit("monitor.removed", { name = "HDMI-A-1" })
report({ pending = pending_timers(), still_pinned = active_rules()["21"].persistent })
fire_timers()
report(active_rules())`);
		expect(result.reports[0]).toEqual({ pending: 1, still_pinned: true });
		const after = result.reports[1];
		for (const id of ["21", "22", "23", "24", "25"])
			expect(after[id].persistent).toBe(false);
		expect(after["41"]).toEqual(owned("41", "DP-2"));
		expect(after["47"]).toEqual(owned("47", "DP-2"));
		expect(after["48"]).toBeUndefined();
		expect(after["35"]).toEqual(owned("35", "DP-1"));
		expect(after["36"].persistent).toBe(false);
	});
});

describe("workspaces.lua overlays", () => {
	luaIt(
		"moves already-mapped members silently, launches missing ones, then reveals",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = {
  { class = "com.onepassword.OnePassword", address = "0xop", workspace = { id = 31, name = "31" } },
  { class = "brave-web.whatsapp.com__-Default", address = "0xwa", workspace = { id = 22, name = "22" } },
  { class = "Spotify", address = "0xsp", workspace = { id = -98, name = "special:music" } },
}
press("SUPER + O")
report(obs)
reset()
press("SUPER + G")
report(obs)
reset()
press("SUPER + M")
report(obs)`);
			const [onePassword, communication, music] = result.reports;
			expect(onePassword.moves).toEqual([
				{
					follow: false,
					window: "address:0xop",
					workspace: "special:1password",
				},
			]);
			expect(onePassword.exec).toEqual({});
			expect(onePassword.toggles).toEqual(["1password"]);
			expect(communication.moves).toEqual([
				{
					follow: false,
					window: "address:0xwa",
					workspace: "special:communication",
				},
			]);
			expect(communication.exec).toEqual([
				"[workspace special:communication silent] uwsm-app -- signal-desktop",
				"[workspace special:communication silent] uwsm-app -- Telegram",
			]);
			expect(communication.focus).toEqual([{ monitor: "HDMI-A-1" }]);
			expect(communication.toggles).toEqual(["communication"]);
			expect(music.moves).toEqual({});
			expect(music.exec).toEqual({});
			expect(music.toggles).toEqual(["music"]);
		},
	);

	luaIt(
		"hides an overlay shown on the focused monitor without moving or launching",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = { { class = "steam", address = "0xst", workspace = { id = 31, name = "31" } } }
visible_special["special:steam"] = "DP-1"
press("SUPER + S")
report(obs)`);
			expect(result.reports[0].toggles).toEqual(["steam"]);
			expect(result.reports[0].moves).toEqual({});
			expect(result.reports[0].exec).toEqual({});
		},
	);

	luaIt("guards a launch in flight against repeated presses", () => {
		const result = run(`${threeMonitors}
load_workspaces()
active_monitor = "DP-2"
press("SUPER + M")
visible_special["special:music"] = "DP-2"
press("SUPER + M")
visible_special["special:music"] = nil
advance(3)
press("SUPER + M")
report(obs)
reset()
advance(30)
press("SUPER + M")
report(obs.exec)`);
		const [burst, later] = result.reports;
		expect(burst.exec).toEqual([
			"[workspace special:music silent] uwsm-app -- spotify",
		]);
		expect(burst.toggles).toEqual(["music", "music", "music"]);
		expect(later).toEqual([
			"[workspace special:music silent] uwsm-app -- spotify",
		]);
	});

	luaIt("matches 1Password and WhatsApp by exact class only", () => {
		const result = run(`${threeMonitors}
load_workspaces()
windows = {
  { class = "com.onepassword.OnePasswordX", address = "0xa", workspace = { id = 31, name = "31" } },
  { class = "brave-web.whatsapp.com__-Defaultz", address = "0xb", workspace = { id = 31, name = "31" } },
  { class = "brave-webXwhatsapp.com__-Default", address = "0xc", workspace = { id = 31, name = "31" } },
}
press("SUPER + O")
press("SUPER + G")
report(obs.moves)
report(obs.exec)`);
		expect(result.reports[0]).toEqual({});
		expect(result.reports[1]).toEqual([
			"[workspace special:1password silent] uwsm-app -- 1password",
			"[workspace special:communication silent] uwsm-app -- signal-desktop",
			"[workspace special:communication silent] uwsm-app -- haoshoku-chromium-flux --app=https://web.whatsapp.com/",
			"[workspace special:communication silent] uwsm-app -- Telegram",
		]);
	});

	luaIt("relocates the reclaimed stock chords and keeps the stash pair", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + ALT + S")
press("SUPER + SHIFT + S")
press("SUPER + CTRL + SHIFT + S")
press("SUPER + CTRL + SHIFT + G")
press("SUPER + CTRL + SHIFT + O")
report(obs)`);
		const observed = result.reports[0];
		expect(observed.toggles).toEqual(["stash", "scratchpad"]);
		expect(observed.moves).toEqual([
			{ follow: false, workspace: "special:stash" },
		]);
		expect(observed.other).toEqual([{ kind: "group_toggle" }]);
		expect(observed.exec).toEqual(["omarchy-hyprland-window-pop"]);
	});

	luaIt("floats, pins and centers both portal chooser classes only", () => {
		const result = run(`${threeMonitors}
load_workspaces()
report(obs.window_rules)`);
		const pinned = result.reports[0]
			.filter((rule) => rule.pin)
			.map(({ match, float, pin, center }) => ({ match, float, pin, center }));
		expect(pinned).toEqual([
			{
				match: "^xdg-desktop-portal-gtk$",
				float: true,
				pin: true,
				center: true,
			},
			{ match: "^folio-chooser$", float: true, pin: true, center: true },
		]);
	});

	luaIt("launches and gathers only Ardia on SUPER + B", () => {
		const result = run(`${threeMonitors}
load_workspaces()
report(obs.window_rules)
windows = {
  { class = "chromium-flux", address = "0xflux", workspace = { id = 31, name = "31" } },
  { class = "ardia-little", address = "0xlittle", workspace = { id = 31, name = "31" } },
}
press("SUPER + B")
report(obs)
reset()
table.insert(windows, { class = "ardia", address = "0xbr", workspace = { id = 31, name = "31" } })
press("SUPER + B")
report(obs)
reset()
visible_special["special:browser-flux"] = "DP-1"
press("SUPER + B")
report(obs)`);
		const [windowRules, coldLaunch, gather, hide] = result.reports;
		expect(
			windowRules.filter((rule) => rule.workspace === "special:browser-flux"),
		).toEqual([{ match: "^ardia$", workspace: "special:browser-flux" }]);
		expect(coldLaunch.moves).toEqual({});
		expect(coldLaunch.exec).toEqual([
			"[workspace special:browser-flux silent] uwsm-app -- ardia",
		]);
		expect(coldLaunch.toggles).toEqual(["browser-flux"]);
		expect(gather.moves).toEqual([
			{
				follow: false,
				window: "address:0xbr",
				workspace: "special:browser-flux",
			},
		]);
		expect(gather.exec).toEqual({});
		expect(gather.toggles).toEqual(["browser-flux"]);
		expect(hide.moves).toEqual({});
		expect(hide.exec).toEqual({});
		expect(hide.toggles).toEqual(["browser-flux"]);
	});

	luaIt("keeps Ardia opaque and applies Brave glass before streaming", () => {
		const [rules] = run(`${threeMonitors}
load_workspaces()
report(obs.window_rules)`).reports;
		const glass = "0.88 override 0.84 override";
		const opaque = "1 override 1 override";
		expect(rules.filter((rule) => rule.opacity)).toEqual([
			{ match: "^(ardia|ardia-little)$", opacity: opaque },
			{ match: "^brave-.*__-Default$", opacity: glass },
			{
				match:
					"^(brave-www\\.jiohotstar\\.com__-Default|brave-reanime\\.to__home-Default|brave-www\\.fancode\\.com__-Default|brave-www\\.twitch\\.tv__-Default)$",
				opacity: opaque,
			},
		]);
	});

	luaIt(
		"toggles active streaming overlays, relocates F/J, and keeps assistants, YouTube, Netflix, Crunchyroll, and X retired",
		() => {
			const [observed, iBound, yBound, nBound, xBound] = run(`${threeMonitors}
load_workspaces()
press("SUPER + J")
press("SUPER + R")
press("SUPER + F")
press("SUPER + SHIFT + T")
press("SUPER + CTRL + SHIFT + J")
press("SUPER + CTRL + SHIFT + F")
report(obs)
report(bound("SUPER + I"))
report(bound("SUPER + Y"))
report(bound("SUPER + N"))
report(bound("SUPER + SHIFT + X"))`).reports;
			expect(iBound).toBe(false);
			expect(yBound).toBe(false);
			expect(nBound).toBe(false);
			expect(xBound).toBe(false);
			expect(observed.unbinds).not.toContain("SUPER + I");
			expect(observed.toggles).toEqual([
				"jiohotstar",
				"reanime",
				"fancode",
				"twitch",
			]);
			expect(observed.other).toEqual([
				{ kind: "layout", value: "togglesplit" },
				{ kind: "fullscreen", value: { mode: "fullscreen" } },
			]);
			expect(observed.exec).toEqual([
				"[workspace special:jiohotstar silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.jiohotstar.com/",
				"[workspace special:reanime silent] uwsm-app -- haoshoku-chromium-flux --app=https://reanime.to/home",
				"[workspace special:fancode silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.fancode.com/",
				"[workspace special:twitch silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.twitch.tv/",
			]);
			for (const retiredCommand of [
				"codex-desktop",
				"claude-desktop",
				"antigravity",
			]) {
				expect(observed.exec.join("\n")).not.toContain(retiredCommand);
				expect(observed.start.join("\n")).not.toContain(retiredCommand);
			}
			const streamingWorkspaces = new Set([
				"special:jiohotstar",
				"special:reanime",
				"special:fancode",
				"special:twitch",
			]);
			expect(
				observed.window_rules.filter(({ workspace }) =>
					streamingWorkspaces.has(workspace),
				),
			).toEqual([
				{
					match: "^brave-www\\.jiohotstar\\.com__-Default$",
					workspace: "special:jiohotstar",
				},
				{
					match: "^brave-reanime\\.to__home-Default$",
					workspace: "special:reanime",
				},
				{
					match: "^brave-www\\.fancode\\.com__-Default$",
					workspace: "special:fancode",
				},
				{
					match: "^brave-www\\.twitch\\.tv__-Default$",
					workspace: "special:twitch",
				},
			]);
			const retiredWorkspaces = new Set([
				"special:assistants",
				"special:assistants silent",
				"special:youtube",
				"special:netflix",
				"special:crunchyroll",
				"special:x",
			]);
			expect(
				observed.window_rules.filter(({ workspace }) =>
					retiredWorkspaces.has(workspace),
				),
			).toEqual([]);
			const retiredClasses = new Set([
				"^chatgpt$",
				"^com\\.anthropic\\.Claude$",
				"^[Aa]ntigravity$",
			]);
			expect(
				observed.window_rules.filter(({ match }) => retiredClasses.has(match)),
			).toEqual([]);
		},
	);

	luaIt(
		"orders special:communication left-to-right as Signal, WhatsApp, Telegram",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = {
  { class = "brave-web.whatsapp.com__-Default", address = "0xwa", workspace = { id = -98, name = "special:communication" }, at = { x = 100, y = 0 } },
  { class = "signal", address = "0xsg", workspace = { id = -98, name = "special:communication" }, at = { x = 200, y = 0 } },
  { class = "org.telegram.desktop", address = "0xtg", workspace = { id = -98, name = "special:communication" }, at = { x = 300, y = 0 } },
}
press("SUPER + G")
report(obs)`);
			const [observed] = result.reports;
			expect(observed.focus).toEqual([
				{ monitor: "HDMI-A-1" },
				{ window: "address:0xsg" },
			]);
			expect(observed.other).toEqual([
				{ kind: "swap", value: { direction: "l" } },
			]);
		},
	);

	luaIt("opens Spotify on the portrait monitor when one is connected", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + M")
report(obs.focus)`);
		expect(result.reports[0]).toEqual([{ monitor: "DP-2" }]);
	});

	const t3Window = (id) =>
		`{ class = "com.t3tools.T3Code", address = "0xt3", workspace = { id = ${id}, name = "${id}" } }`;

	luaIt.each([
		["SUPER + T", 43, 31],
		["SUPER + ALT + T", 31, 43],
	])(
		"%s brings T3 Code over and a second press keeps it there",
		(keys, from, to) => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = { ${t3Window(from)} }
press("${keys}")
report({ moves = obs.moves, focus = obs.focus, exec = obs.exec })
reset()
windows[1].workspace = { id = ${to}, name = "${to}" }
press("${keys}")
report({ moves = obs.moves, focus = obs.focus, exec = obs.exec })`);
			const [first, second] = result.reports;
			const focus = [{ workspace: `${to}` }, { window: "address:0xt3" }];
			expect(first).toEqual({
				moves: [{ follow: false, window: "address:0xt3", workspace: `${to}` }],
				focus,
				exec: {},
			});
			expect(second).toEqual({ moves: {}, focus, exec: {} });
		},
	);

	luaIt.each([
		["SUPER + T", 31],
		["SUPER + ALT + T", 43],
	])("%s launches T3 Code once, on its own monitor", (keys, to) => {
		const result = run(`${threeMonitors}
load_workspaces()
press("${keys}")
press("${keys}")
report(obs.exec)
open("com.t3tools.T3Code", "0xt3", { id = 21, name = "21" })
report(obs.moves)`);
		expect(result.reports).toEqual([
			["uwsm-app -- t3code.desktop"],
			[{ follow: false, window: "address:0xt3", workspace: `${to}` }],
		]);
	});

	luaIt("sends a T3 Code still starting to the monitor asked for last", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + T")
press("SUPER + ALT + T")
report(obs.exec)
open("com.t3tools.T3Code", "0xt3", { id = 21, name = "21" })
report(obs.moves)`);
		expect(result.reports).toEqual([
			["uwsm-app -- t3code.desktop"],
			[{ follow: false, window: "address:0xt3", workspace: "43" }],
		]);
	});

	luaIt("remembers the monitor asked for when T3 Code starts slowly", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + ALT + T")
advance(11)
local window = open("com.t3tools.T3Code", "0xt3", { id = 21, name = "21" })
report(obs.moves)
reset()
windows = {}
emit("window.open", window)
report(obs.moves)`);
		const move = { follow: false, window: "address:0xt3" };
		expect(result.reports).toEqual([
			[{ ...move, workspace: "43" }],
			[{ ...move, workspace: "31" }],
		]);
	});

	luaIt(
		"only switches to slot 3 of a leftmost monitor that is not rotated",
		() => {
			const result = run(`${threeMonitors}
monitors[2].transform = 0
load_workspaces()
windows = { ${t3Window(31)} }
emit("workspace.active", { id = 43 })
report(obs.moves)`);
			expect(result.reports[0]).toEqual({});
		},
	);

	luaIt("picks the leftmost monitor by position, not rotation", () => {
		const result = run(`${threeMonitors}
monitors[1].transform, monitors[2].transform = 1, 0
load_workspaces()
windows = { ${t3Window(31)} }
press("SUPER + ALT + T")
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{ follow: false, window: "address:0xt3", workspace: "43" },
		]);
	});

	luaIt("keeps T3 Code in its own slot with fewer than three monitors", () => {
		const result = run(`${threeMonitors}
table.remove(monitors, 1)
load_workspaces()
windows = { ${t3Window(33)} }
press("SUPER + ALT + T")
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{ follow: false, window: "address:0xt3", workspace: "41" },
		]);
	});

	luaIt("runs both T3 Code keys from the keybindings menu", () => {
		const result = run(`${threeMonitors}
load_workspaces()
windows = { ${t3Window(21)} }
replay("SUPER + T")
replay("SUPER + ALT + T")
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{ follow: false, window: "address:0xt3", workspace: "31" },
			{ follow: false, window: "address:0xt3", workspace: "43" },
		]);
	});

	luaIt("brings T3 Code along when either of its workspaces is opened", () => {
		const result = run(`${threeMonitors}
load_workspaces()
windows = { ${t3Window(31)} }
emit("workspace.active", { id = 43 })
windows[1].workspace = { id = 43, name = "43" }
emit("workspace.active", { id = 31 })
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{ follow: false, window: "address:0xt3", workspace: "43" },
			{ follow: false, window: "address:0xt3", workspace: "31" },
		]);
	});
});

describe("workspaces.lua runtime essentials", () => {
	luaIt("focuses leftmost, middle and rightmost monitors by geometry", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + CTRL + F1")
press("SUPER + CTRL + F2")
press("SUPER + CTRL + F3")
report(obs.focus)`);
		expect(result.reports[0]).toEqual([
			{ monitor: "DP-2" },
			{ monitor: "DP-1" },
			{ monitor: "HDMI-A-1" },
		]);
	});

	luaIt("guards SUPER + L on portrait workspaces only", () => {
		const result = run(`${threeMonitors}
load_workspaces()
active_workspace = { id = 47 }
press("SUPER + L")
active_workspace = { id = 33 }
press("SUPER + L")
report(obs.exec)`);
		expect(result.reports[0]).toEqual([
			"omarchy-hyprland-workspace-layout-toggle",
		]);
	});

	luaIt(
		"keeps login services and T3/gaming keys while retiring legacy shortcuts",
		() => {
			const retired = [
				"SUPER + V",
				...Array.from({ length: 10 }, (_, index) => `SUPER + F${index + 1}`),
			];
			const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + T")
press("SUPER + SHIFT + G")
local still_bound = {}
for _, keys in ipairs(${JSON.stringify(retired).replace("[", "{").replace(/]$/, "}")}) do
  if bound(keys) then table.insert(still_bound, keys) end
end
report({ start = obs.start, exec = obs.exec, retired = still_bound })`);
			expect(result.reports[0]).toEqual({
				exec: [
					"uwsm-app -- t3code.desktop",
					"haoshoku-gaming-workspace toggle",
				],
				retired: {},
				start: [
					"haoshoku-default-browser",
					"/usr/bin/kdeconnectd",
					"[workspace special:steam silent] uwsm-app -- steam",
					"uwsm-app -- t3code.desktop",
					"uwsm-app -- vesktop",
					"uwsm-app -- teams-for-linux",
					"uwsm-app -- notion-desktop",
					"uwsm-app -- ghostty --class=com.haoshoku.ws7",
				],
			});
		},
	);

	luaIt(
		"writes nothing while being parsed, so a passive --verify-config cannot cut over",
		() => {
			const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-hypr-"));
			try {
				fs.mkdirSync(path.join(runtime, "hypr", "sig"), { recursive: true });
				const result = run(`${threeMonitors}\nload_workspaces()`, {
					env: { XDG_RUNTIME_DIR: runtime, HYPRLAND_INSTANCE_SIGNATURE: "sig" },
				});
				expect(result.exitCode).toBe(0);
				expect(fs.readdirSync(path.join(runtime, "hypr", "sig"))).toEqual([]);
			} finally {
				fs.rmSync(runtime, { recursive: true, force: true });
			}
		},
	);

	luaIt(
		"names the gaming toggle with the cutover description the gaming helper reads",
		() => {
			const helper = fs.readFileSync(
				path.join(
					import.meta.dir,
					"../configs/scripts/haoshoku-gaming-workspace",
				),
				"utf8",
			);
			const description = helper.match(
				/^CUTOVER_BIND_DESCRIPTION="([^"]+)"$/m,
			)?.[1];
			const source = fs.readFileSync(
				path.join(
					import.meta.dir,
					"../configs/omarchy/haoshoku/workspaces.lua",
				),
				"utf8",
			);

			expect(description).toBe("Toggle gaming slot 2");
			expect(source).toContain(
				`o.bind("SUPER + SHIFT + G", "${description}", "haoshoku-gaming-workspace toggle")`,
			);
		},
	);

	luaIt("stacks portrait rows at full width with equal visible heights", () => {
		const result = run(`${threeMonitors}
load_workspaces()
local layout = obs.layouts["haoshoku-portrait-rows"]
local rows = {}
for count = 1, 3 do
  local boxes, targets = {}, {}
  for index = 1, count do
    targets[index] = { place = function(_, box) boxes[index] = box end }
  end
  layout.recalculate({ area = { x = 20, y = 30, w = 1200, h = 900 }, targets = targets })
  rows[count] = boxes
end
report(rows)`);
		const rows = result.reports[0];
		expect(rows[0]).toEqual([{ x: 20, y: 30, w: 1200, h: 900 }]);
		expect(rows[2].map(({ y, h }) => [y, h])).toEqual([
			[30, 300],
			[330, 300],
			[630, 300],
		]);
	});
});

const numberKeys = Array.from(
	{ length: 7 },
	(_, index) => `SUPER + code:${index + 10}`,
);
const oneMonitor =
	'monitors = { { name = "eDP-1", x = 0, block = 0 } }\nactive_monitor = "eDP-1"';
const twoMonitors = `monitors = {
  { name = "eDP-1", x = 0, block = 1 },
  { name = "DP-9", x = 2560, block = 5 },
}`;

// `at` puts a window on a workspace, a negative id being an overlay.
const numberKeyHelpers = `
function at(class, address, id, extra)
  local window = { class = class, address = address, workspace = { id = id, name = tostring(id) } }
  if id < 0 then window.workspace.special = true end
  for key, value in pairs(extra or {}) do window[key] = value end
  table.insert(windows, window)
  return window
end
function outcome()
  return { stock = obs.stock, moves = obs.moves, focus = obs.focus, exec = obs.exec }
end
`;

describe("workspaces.lua number keys", () => {
	const nothing = { exec: {}, focus: {}, moves: {} };

	function launchesOn(setup) {
		return run(`${setup}
load_workspaces()
local launched = {}
for slot = 1, 7 do
  reset()
  press("SUPER + code:" .. (slot + 9))
  assert(#obs.stock == 1 and obs.stock[1] == slot, "stock action")
  assert(#obs.exec <= 1, "one launch")
  launched[slot] = obs.exec[1] or ""
end
report(launched)`).reports[0];
	}
	const t3code = "uwsm-app -- t3code.desktop";
	const omakade = "uwsm-app -- omakade";
	const zed = "uwsm-app -- zeditor";
	const ghostty = "uwsm-app -- ghostty --class=com.haoshoku.ws7";
	const vesktop = "uwsm-app -- vesktop";
	const teams = "uwsm-app -- teams-for-linux";
	const notion = "uwsm-app -- notion-desktop";

	for (const [name, setup, expected] of [
		[
			"leftmost of three",
			`${threeMonitors}\nactive_monitor = "DP-2"`,
			[notion, ghostty, "", "", "", "", ""],
		],
		["middle of three", threeMonitors, [t3code, omakade, zed, "", "", "", ""]],
		[
			"rightmost of three",
			`${threeMonitors}\nactive_monitor = "HDMI-A-1"`,
			[vesktop, teams, "", "", "", "", ""],
		],
		[
			"left of two",
			`${twoMonitors}\nactive_monitor = "eDP-1"`,
			[t3code, omakade, zed, ghostty, "", "", ""],
		],
		[
			"right of two",
			`${twoMonitors}\nactive_monitor = "DP-9"`,
			[vesktop, teams, notion, "", "", "", ""],
		],
		[
			"the only one",
			oneMonitor,
			[t3code, omakade, zed, ghostty, vesktop, teams, notion],
		],
	]) {
		luaIt(`opens the app of each closed slot on the monitor ${name}`, () => {
			expect(launchesOn(setup)).toEqual(expected);
		});
	}

	luaIt("opens a closed app beside another window", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("com.mitchellh.ghostty", "0xterm", 33)
press("SUPER + code:12")
report(outcome())`);
		expect(result.reports[0]).toEqual({ ...nothing, exec: [zed], stock: [3] });
	});

	luaIt("brings every window from other workspaces and overlays", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("dev.zed.Zed", "0xolder", 35, { focus_history_id = 4 })
at("dev.zed.Zed", "0xstashed", -98, { focus_history_id = 2 })
at("com.mitchellh.ghostty", "0xterm", 35, { focus_history_id = 1 })
press("SUPER + code:12")
report(outcome())`);
		expect(result.reports[0]).toEqual({
			exec: {},
			focus: [{ window: "address:0xstashed" }],
			moves: [
				{ follow: false, window: "address:0xolder", workspace: "33" },
				{ follow: false, window: "address:0xstashed", workspace: "33" },
			],
			stock: [3],
		});
	});

	luaIt("focuses an app already there and leaves its other windows", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("dev.zed.Zed", "0xaway", 35, { focus_history_id = 0 })
at("dev.zed.Zed", "0xolder", 33, { focus_history_id = 5 })
at("dev.zed.Zed", "0xhome", 33, { focus_history_id = 3 })
press("SUPER + code:12")
report(outcome())`);
		expect(result.reports[0]).toEqual({
			...nothing,
			focus: [{ window: "address:0xhome" }],
			stock: [3],
		});
	});

	luaIt("prefers the last used window to one never focused", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("dev.zed.Zed", "0xnever", 33, { focus_history_id = -1 })
at("dev.zed.Zed", "0xused", 33, { focus_history_id = 2 })
press("SUPER + code:12")
report(obs.focus)`);
		expect(result.reports[0]).toEqual([{ window: "address:0xused" }]);
	});

	luaIt("keeps focus on a window of the app that already has it", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("dev.zed.Zed", "0xother", 33, { focus_history_id = 1 })
active_window = at("dev.zed.Zed", "0xactive", 33, { focus_history_id = 0 })
press("SUPER + code:12")
report(outcome())`);
		expect(result.reports[0]).toEqual({ ...nothing, stock: [3] });
	});

	luaIt("counts only the dedicated Ghostty window", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
active_monitor = "DP-2"
load_workspaces()
at("com.mitchellh.ghostty", "0xterm", 42)
press("SUPER + code:11")
report(outcome())`);
		expect(result.reports[0]).toEqual({
			...nothing,
			exec: [ghostty],
			stock: [2],
		});
	});

	luaIt("only switches while a game is on the gaming workspace", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
local game = at("steam_app_620", "0xgame", 32)
press("SUPER + code:11")
report(outcome())
at("io.github.tsouth89.Omakade", "0xomakade", 35)
reset()
press("SUPER + code:11")
report(outcome())
game.class, game.tags = "retro", { "game" }
reset()
press("SUPER + code:11")
report(outcome())
game.workspace.id = 34
reset()
press("SUPER + code:11")
report(outcome())`);
		const switched = { ...nothing, stock: [2] };
		expect(result.reports).toEqual([
			switched,
			switched,
			switched,
			{
				exec: {},
				focus: [{ window: "address:0xomakade" }],
				moves: [
					{ follow: false, window: "address:0xomakade", workspace: "32" },
				],
				stock: [2],
			},
		]);
	});

	luaIt("a game on another app's workspace does not block that app", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("steam_app_620", "0xgame", 33)
press("SUPER + code:12")
report(obs.exec)`);
		expect(result.reports[0]).toEqual([zed]);
	});

	luaIt("launches once for ten seconds, then tries again", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + code:12")
press("SUPER + code:12")
advance(9)
press("SUPER + code:12")
report(#obs.exec)
advance(1)
press("SUPER + code:12")
report(#obs.exec)`);
		expect(result.reports).toEqual([1, 2]);
	});

	luaIt("holds a second launch for the full ten seconds", () => {
		const result = run(`${threeMonitors}
clock = 1000.88
load_workspaces()
press("SUPER + code:12")
advance(9.25)
press("SUPER + code:12")
report(#obs.exec)
advance(0.75)
press("SUPER + code:12")
report(#obs.exec)`);
		expect(result.reports).toEqual([1, 2]);
	});

	luaIt("times each launch on its own", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + code:12")
advance(6)
open("dev.zed.Zed", "0xzed")
windows = {}
press("SUPER + code:12")
advance(6)
press("SUPER + code:12")
report(#obs.exec)`);
		expect(result.reports).toEqual([2]);
	});

	luaIt("keeps no more actions however often a number is used", () => {
		const result = run(`${oneMonitor}
require("hypr.haoshoku.workspaces")
local function kept()
  local count = 0
  for _ in pairs(o.bind_expressions) do count = count + 1 end
  return count
end
local function use()
  for code = 10, 16 do
    press("SUPER + code:" .. code)
    replay("SUPER + code:" .. code)
  end
end
use()
local before = kept()
for _ = 1, 20 do use() end
report(kept() - before)`);
		expect(result.reports).toEqual([0]);
	});

	luaIt("opens an app again once its window has come and gone", () => {
		const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + code:12")
open("dev.zed.Zed", "0xzed")
windows = {}
press("SUPER + code:12")
report(#obs.exec)`);
		expect(result.reports).toEqual([2]);
	});

	luaIt("waits ten seconds for the apps that start at login", () => {
		const result = run(`${oneMonitor}
load_workspaces()
emit("hyprland.start")
for code = 10, 16 do press("SUPER + code:" .. code) end
report(obs.exec)
advance(10)
reset()
for code = 10, 16 do press("SUPER + code:" .. code) end
report(obs.exec)`);
		expect(result.reports).toEqual([
			[omakade, zed],
			[t3code, omakade, zed, ghostty, vesktop, teams, notion],
		]);
	});

	luaIt("also waits for Omakade when its login autostart is enabled", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-ws-"));
		try {
			const source = fs.readFileSync(workspacesModule, "utf8");
			const patched = path.join(directory, "workspaces.lua");
			fs.writeFileSync(
				patched,
				source.replace(
					"o.launch_on_start(T3_LAUNCH)\n",
					`${OMAKADE_AUTOSTART_LINE}\n$&`,
				),
			);
			const result = run(`${threeMonitors}
local stock = o.launch_on_start
dofile(${JSON.stringify(patched)})
emit("hyprland.start")
press("SUPER + code:11")
report(obs.exec)
report(o.launch_on_start == stock)
report(obs.start)`);
			expect(result.reports[0]).toEqual({});
			expect(result.reports[1]).toBe(true);
			expect(result.reports[2]).toContain(omakade);
		} finally {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	luaIt("brings T3 Code to a portrait slot 3 but never opens it there", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
active_monitor = "DP-2"
load_workspaces()
press("SUPER + code:12")
report(outcome())
at("com.t3tools.T3Code", "0xt3", 31)
reset()
press("SUPER + code:12")
report(outcome())`);
		expect(result.reports).toEqual([
			{ ...nothing, stock: [3] },
			{
				...nothing,
				moves: [{ follow: false, window: "address:0xt3", workspace: "43" }],
				stock: [3],
			},
		]);
	});

	luaIt("is the stock action alone with native workspaces off", () => {
		const result = run(`${threeMonitors}${numberKeyHelpers}
load_workspaces()
at("dev.zed.Zed", "0xzed", 35)
o.workspaces.enabled = false
for code = 10, 16 do press("SUPER + code:" .. code) end
report(outcome())`);
		expect(result.reports[0]).toEqual({
			...nothing,
			stock: [1, 2, 3, 4, 5, 6, 7],
		});
	});

	luaIt("does nothing more on a mirror or a monitor without app slots", () => {
		const result = run(`monitors = {
  { name = "A", x = 0, block = 0 }, { name = "B", x = 1, block = 1 },
  { name = "C", x = 2, block = 2 }, { name = "D", x = 3, block = 3 },
  { name = "M", x = 4, block = 4, is_mirror = true },
}${numberKeyHelpers}
load_workspaces()
active_monitor = "C"
press("SUPER + code:10")
active_monitor = "M"
press("SUPER + code:10")
report(outcome())`);
		expect(result.reports[0]).toEqual({ ...nothing, stock: [1, 1] });
	});

	luaIt("launches nothing when the workspace changes any other way", () => {
		const result = run(`${threeMonitors}
load_workspaces()
for id = 31, 37 do emit("workspace.active", { id = id }) end
report(obs.exec)`);
		expect(result.reports[0]).toEqual({});
	});

	luaIt("takes over exactly the seven plain number keys", () => {
		const result = run(`${threeMonitors}
load_workspaces()
report(obs.unbinds)
for code = 17, 19 do press("SUPER + code:" .. code) end
report({ stock = obs.stock, exec = obs.exec })`);
		expect(result.reports[0].filter((keys) => keys.includes("code:"))).toEqual(
			numberKeys,
		);
		expect(result.reports[1]).toEqual({ exec: {}, stock: [8, 9, 10] });
	});

	luaIt("does the same from the keybindings menu as from the key", () => {
		const result = run(`${oneMonitor}${numberKeyHelpers}
require("hypr.haoshoku.workspaces")
for code = 10, 16 do
  reset()
  replay("SUPER + code:" .. code)
  report(outcome())
end
reset()
press("SUPER + code:12")
report(obs.exec)`);
		expect(result.reports.slice(0, 7)).toEqual(
			[t3code, omakade, zed, ghostty, vesktop, teams, notion].map(
				(command, index) => ({
					...nothing,
					exec: [command],
					stock: [index + 1],
				}),
			),
		);
		// The menu and the key share one launch guard.
		expect(result.reports[7]).toEqual({});
	});
});

// Fake pids above Linux's pid_max, so /proc lookups never hit a real process.
// A visible special:browser-flux owned by Ardia, for popup scenarios.
const fluxOwner = `${threeMonitors}
load_workspaces()
flux = { class = "ardia", address = "0xflux", pid = 9000001,
  workspace = { id = -97, name = "special:browser-flux" } }
windows = { flux }
visible_special["special:browser-flux"] = "DP-1"
function open_popup(popup)
  popup.address = popup.address or "0xpop" .. #windows
  popup.pid = popup.pid or 9000001
  popup.workspace = popup.workspace or { id = 31, name = "31" }
  table.insert(windows, popup)
  emit("window.open", popup)
end`;

describe("workspaces.lua special-workspace popups", () => {
	luaIt(
		"tiles only the main Steam window and floats secondary Steam windows at the pointer",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
report(obs.window_rules)`);
			const steam = result.reports[0].filter((rule) =>
				JSON.stringify(rule.match).includes("team"),
			);
			expect(steam).toEqual([
				{ match: "^[Ss]team$", workspace: "special:steam silent", float: true },
				{ match: "^SteamWebhelper$", workspace: "special:steam", float: true },
				{
					match: { class: "^[Ss]team$", title: "^Steam$" },
					workspace: "special:steam silent",
					tile: true,
				},
			]);
			expect(steam.some((rule) => rule.pin || rule.center)).toBe(false);
		},
	);

	luaIt(
		"leaves windows opening inside a visible or hidden special workspace alone",
		() => {
			const result = run(`${fluxOwner}
local steam = { id = -99, name = "special:steam" }
visible_special["special:steam"] = "DP-1"
open_popup({ class = "steam", title = "Properties", workspace = steam })
-- Shares the visible flux owner's pid, so only the special: guard keeps it put.
open_popup({ class = "", title = "Sign in", workspace = steam })
visible_special["special:steam"] = nil
open_popup({ class = "steam", title = "Properties", workspace = steam })
report(obs)`);
			expect(result.reports[0].focus).toEqual({});
			expect(result.reports[0].moves).toEqual({});
		},
	);

	luaIt("never moves or focuses untitled popups on XWayland or Wayland", () => {
		const result = run(`${fluxOwner}
for _, popup in ipairs({
  { class = "steam", title = "", xwayland = true },
  { class = "", title = "", xwayland = true },
  { class = "", xwayland = true },
  { class = "", title = "", xwayland = false },
  { class = "", xwayland = false },
  { class = "", title = "" },
  { class = "" },
}) do open_popup(popup) end
report(obs)`);
		expect(result.reports[0].moves).toEqual({});
		expect(result.reports[0].focus).toEqual({});
	});

	luaIt(
		"leaves Little Ardia independent even when it shares the visible browser's pid",
		() => {
			const result = run(`${fluxOwner}
open_popup({ class = "ardia-little", title = "Quick search" })
report(obs)`);
			expect(result.reports[0].moves).toEqual({});
			expect(result.reports[0].focus).toEqual({});
		},
	);

	luaIt(
		"moves and focuses Ardia dialogs into the visible overlay of its owner",
		() => {
			const result = run(`${fluxOwner}
open_popup({ class = "", title = "Sign in" })
open_popup({ class = "ardia-dialog", title = "Save page", xwayland = true })
report(obs)
reset()
visible_special["special:browser-flux"] = nil
open_popup({ class = "", title = "Sign in", address = "0xlate" })
report(obs)`);
			const [shown, hidden] = result.reports;
			expect(shown.moves).toEqual([
				{
					follow: false,
					window: "address:0xpop1",
					workspace: "special:browser-flux",
				},
				{
					follow: false,
					window: "address:0xpop2",
					workspace: "special:browser-flux",
				},
			]);
			expect(shown.focus).toEqual([
				{ window: "address:0xpop1" },
				{ window: "address:0xpop2" },
			]);
			expect(hidden.moves).toEqual({});
			expect(hidden.focus).toEqual({});
		},
	);

	luaIt(
		"never hijacks games, pinned windows, placed roles or sibling declared overlays",
		() => {
			const result = run(`${fluxOwner}
o.has_tag = function(window, tag) return window.tags ~= nil and window.tags[tag] == true end
for _, popup in ipairs({
  { class = "gamescope", title = "Game" },
  { class = "steam_app_753640", title = "Game" },
  { class = "steam_proton", title = "Game" },
  { class = "", title = "Game", tags = { game = true } },
  { class = "", title = "Game", tags = { ["steam-game"] = true } },
  { class = "", title = "Picture in picture", pinned = true },
  { class = "notion", title = "Notion" },
  { class = "brave-web.whatsapp.com__-Default", title = "WhatsApp" },
}) do open_popup(popup) end
report(obs)`);
			// The notion role is still placed on its app slot by the role handler.
			expect(result.reports[0].moves).toEqual([
				{ follow: false, window: "address:0xpop7", workspace: "41" },
			]);
			expect(result.reports[0].focus).toEqual({});
		},
	);

	luaIt(
		"routes a shared-pid popup to the overlay on its own monitor, never an ambiguous one",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
local flux = { class = "chromium-flux", address = "0xflux", pid = 9000001,
  workspace = { id = -97, name = "special:browser-flux" } }
local whatsapp = { class = "brave-web.whatsapp.com__-Default", address = "0xwa", pid = 9000001,
  workspace = { id = -96, name = "special:communication" } }
visible_special["special:browser-flux"] = "DP-1"
visible_special["special:communication"] = "DP-2"
local cases = {
  { order = { flux, whatsapp }, monitor = "DP-1" },
  { order = { whatsapp, flux }, monitor = "DP-1" },
  { order = { flux, whatsapp }, monitor = "HDMI-A-1" },
  { order = { whatsapp, flux } },
}
for index, case in ipairs(cases) do
  reset()
  local popup = { class = "", title = "Sign in", address = "0xpop" .. index, pid = 9000001,
    monitor = case.monitor and { name = case.monitor } or nil, workspace = { id = 31, name = "31" } }
  windows = { case.order[1], case.order[2], popup }
  emit("window.open", popup)
  report(obs.moves)
end`);
			const [fluxFirst, whatsappFirst, otherMonitor, unknownMonitor] =
				result.reports;
			expect(fluxFirst).toEqual([
				{
					follow: false,
					window: "address:0xpop1",
					workspace: "special:browser-flux",
				},
			]);
			expect(whatsappFirst).toEqual([
				{
					follow: false,
					window: "address:0xpop2",
					workspace: "special:browser-flux",
				},
			]);
			expect(otherMonitor).toEqual({});
			expect(unknownMonitor).toEqual({});
		},
	);

	luaIt("counts one overlay once even when its monitor is unknown", () => {
		const result = run(`${fluxOwner}
visible_special["special:browser-flux"] = "UNKNOWN-1"
table.insert(windows, { class = "ardia", address = "0xflux2", pid = 9000001,
  workspace = { id = -97, name = "special:browser-flux" } })
open_popup({ class = "", title = "Sign in" })
report(obs.moves)`);
		expect(result.reports[0]).toEqual([
			{
				follow: false,
				window: "address:0xpop2",
				workspace: "special:browser-flux",
			},
		]);
	});

	luaIt(
		"skips popups with an unknown pid without reading procfs or erroring",
		() => {
			const result = run(`${fluxOwner}
local reads = 0
local real_open = io.open
io.open = function(file_path, mode)
  if file_path:sub(1, 6) == "/proc/" then reads = reads + 1 end
  return real_open(file_path, mode)
end
open_popup({ class = "", title = "Sign in", pid = 0 })
open_popup({ class = "", title = "Sign in", pid = -1 })
report({ reads = reads, moves = #obs.moves, focus = #obs.focus })`);
			expect(result.exitCode).toBe(0);
			expect(result.reports[0]).toEqual({ focus: 0, moves: 0, reads: 0 });
		},
	);

	luaIt(
		"routes by the canonical special address when a workspace has a custom label",
		() => {
			const result = run(`${fluxOwner}
local labelled = { id = -97, name = "Flux", addressable_name = "special:browser-flux", special = true }
flux.workspace = labelled
open_popup({ class = "", title = "Sign in" })
report(obs)
reset()
table.insert(windows, { class = "brave-web.whatsapp.com__-Default", address = "0xwa", pid = 9000001,
  workspace = { id = -96, name = "special:communication" } })
visible_special["special:communication"] = "DP-2"
open_popup({ class = "", title = "Sign in", workspace = labelled })
report(obs)`);
			const [buried, inside] = result.reports;
			expect(buried.moves).toEqual([
				{
					follow: false,
					window: "address:0xpop1",
					workspace: "special:browser-flux",
				},
			]);
			expect(buried.focus).toEqual([{ window: "address:0xpop1" }]);
			expect(inside.moves).toEqual({});
			expect(inside.focus).toEqual({});
		},
	);

	luaIt(
		"reads parent pids and SteamGameId from procfs in both process directions",
		() => {
			const result = run(`${fluxOwner}
local proc = {}
local real_open = io.open
io.open = function(file_path, mode)
  local content = proc[file_path]
  if content then
    return { read = function() return content end, close = function() end }
  end
  if file_path:sub(1, 6) == "/proc/" then return nil end
  return real_open(file_path, mode)
end
local moved = {}
local function try(label, owner_pid, popup_pid, files)
  proc, flux.pid = files, owner_pid
  reset()
  open_popup({ class = "", title = "Sign in", pid = popup_pid, address = "0x" .. label })
  moved[label] = #obs.moves
end
try("empty_comm", 41, 42, { ["/proc/42/stat"] = "42 () S 41 41 41 0" })
try("spaced_comm", 41, 42, { ["/proc/42/stat"] = "42 (my ) name) S 41 41 41 0" })
try("malformed", 41, 42, { ["/proc/42/stat"] = "42 malformed" })
try("popup_is_parent", 51, 50, { ["/proc/51/stat"] = "51 (owner) S 50 1 1 0" })
try("steam_game", 41, 41, { ["/proc/41/environ"] = "A=1\\0SteamGameId=753640\\0" })
try("steam_zero", 41, 41, { ["/proc/41/environ"] = "A=1\\0SteamGameId=0\\0" })
try("steam_zeros", 41, 41, { ["/proc/41/environ"] = "SteamGameId=000\\0B=2\\0" })
report(moved)`);
			expect(result.reports[0]).toEqual({
				empty_comm: 1,
				malformed: 0,
				popup_is_parent: 1,
				spaced_comm: 1,
				steam_game: 0,
				steam_zero: 1,
				steam_zeros: 1,
			});
		},
	);
});

describe("workspaces.lua border resizing under overlays", () => {
	const setResize = (value) => ({ general: { resize_on_border: value } });

	luaIt("turns border resizing off only while an overlay is showing", () => {
		const result = run(`${threeMonitors}
load_workspaces()
emit("workspace.special_active", nil, monitors[1])
report(#obs.configs)
monitors[3].active_special_workspace = { name = "special:browser-flux" }
emit("workspace.special_active", monitors[3].active_special_workspace, monitors[3])
monitors[1].active_special_workspace = { name = "special:communication" }
emit("workspace.special_active", monitors[1].active_special_workspace, monitors[1])
monitors[3].active_special_workspace = nil
emit("workspace.special_active", nil, monitors[3])
report(obs.configs)
monitors[1].active_special_workspace = nil
emit("workspace.special_active", nil, monitors[1])
report(obs.configs)`);
		expect(result.reports).toEqual([
			0,
			[setResize(false)],
			[setResize(false), setResize(true)],
		]);
	});

	luaIt("reapplies after a reload with an overlay showing", () => {
		const result = run(`${threeMonitors}
monitors[3].active_special_workspace = { name = "special:browser-flux" }
load_workspaces()
emit("config.reloaded")
report(obs.configs)`);
		expect(result.reports[0]).toEqual([setResize(false)]);
	});

	luaIt("never enables border resizing the user turned off", () => {
		const result = run(`${threeMonitors}
resize_on_border = false
load_workspaces()
monitors[3].active_special_workspace = { name = "special:browser-flux" }
emit("workspace.special_active", monitors[3].active_special_workspace, monitors[3])
monitors[3].active_special_workspace = nil
emit("workspace.special_active", nil, monitors[3])
report(#obs.configs)`);
		expect(result.reports[0]).toBe(0);
	});

	const toggleOverlay = `
monitors[3].active_special_workspace = { name = "special:browser-flux" }
emit("workspace.special_active", monitors[3].active_special_workspace, monitors[3])
report(resize_on_border)
monitors[3].active_special_workspace = nil
emit("workspace.special_active", nil, monitors[3])
report(resize_on_border)`;

	luaIt("honours a setting changed after the module loads", () => {
		for (const [atLoad, final] of [
			[true, false],
			[false, true],
		]) {
			const result = run(`${threeMonitors}
resize_on_border = ${atLoad}
load_workspaces()
resize_on_border = ${final}
emit("config.reloaded")
${toggleOverlay}`);
			expect(result.reports).toEqual([false, final]);
		}
	});

	luaIt("restores the setting when an overlay closes after a reload", () => {
		const result = run(`${threeMonitors}
load_workspaces()
monitors[3].active_special_workspace = { name = "special:browser-flux" }
emit("workspace.special_active", monitors[3].active_special_workspace, monitors[3])
resize_on_border = true
emit("config.reloaded")
report(resize_on_border)
monitors[3].active_special_workspace = nil
emit("workspace.special_active", nil, monitors[3])
report(resize_on_border)`);
		expect(result.reports).toEqual([false, true]);
	});

	luaIt("restores the setting when the only monitor is unplugged", () => {
		const result = run(`
monitors = { { name = "DP-1", x = 0, block = 1, transform = 0,
  active_special_workspace = { name = "special:browser-flux" } } }
active_monitor = "DP-1"
load_workspaces()
emit("workspace.special_active", monitors[1].active_special_workspace, monitors[1])
local gone = monitors[1]
monitors = {}
emit("monitor.removed", gone)
fire_timers()
report(resize_on_border)`);
		expect(result.reports[0]).toBe(true);
	});
});

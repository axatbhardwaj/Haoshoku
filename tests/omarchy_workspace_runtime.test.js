import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lua, runWorkspacesLua } from "./workspaces_lua_harness.js";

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
		"uses the 2-monitor default: primary (1-10) on left, secondary (1-5) on right",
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
		"places all single-monitor apps inside 1-10 with Gaming on slot 2",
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
				"special:assistants": {
					layout: "scrolling",
					workspace: "special:assistants",
				},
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
		"pins 1-10 on primary and 1-5 on side monitors, with portrait rows and scrolling overlays",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
report(active_rules())`);
			const expected = {
				"r[41-50] m[DP-2]": portrait("r[41-50] m[DP-2]"),
				"special:assistants": scrollingRule("special:assistants"),
				"special:browser-flux": scrollingRule("special:browser-flux"),
				"special:communication": scrollingRule("special:communication"),
				"special:stash": scrollingRule("special:stash"),
			};
			for (let s = 1; s <= 5; s++) expected[String(20 + s)] = owned(String(20 + s), "HDMI-A-1");
			for (let s = 1; s <= 10; s++) expected[String(30 + s)] = owned(String(30 + s), "DP-1");
			for (let s = 1; s <= 5; s++) expected[String(40 + s)] = owned(String(40 + s), "DP-2");
			expect(result.reports[0]).toEqual(expected);
		},
	);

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
		expect(after["50"]).toEqual(owned("50", "DP-2"));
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
clock = clock + 3
press("SUPER + M")
report(obs)
reset()
clock = clock + 30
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

	luaIt(
		"toggles the special:browser-flux overlay on SUPER + B and routes chromium-flux",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
report(obs.window_rules)
press("SUPER + B")
report(obs)
reset()
windows = {
  { class = "chromium-flux", address = "0xbr", workspace = { id = 31, name = "31" } },
}
press("SUPER + B")
report(obs)
reset()
visible_special["special:browser-flux"] = "DP-1"
press("SUPER + B")
report(obs)`);
			const [windowRules, coldLaunch, gather, hide] = result.reports;
			expect(
				windowRules.find((rule) => rule.match === "^chromium-flux$"),
			).toEqual({
				match: "^chromium-flux$",
				workspace: "special:browser-flux",
			});
			expect(coldLaunch.exec).toEqual([
				"[workspace special:browser-flux silent] uwsm-app -- haoshoku-chromium-flux",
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
		},
	);

	luaIt(
		"toggles restored media and assistant overlays and relocates F/J stock binds",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + Y")
press("SUPER + N")
press("SUPER + J")
press("SUPER + R")
press("SUPER + F")
press("SUPER + SHIFT + T")
press("SUPER + SHIFT + X")
press("SUPER + I")
report(obs)`);
			const [observed] = result.reports;
			expect(observed.toggles).toEqual([
				"youtube",
				"netflix",
				"jiohotstar",
				"crunchyroll",
				"reanime",
				"twitch",
				"x",
				"assistants",
			]);
			expect(observed.exec).toEqual([
				"[workspace special:youtube silent] uwsm-app -- haoshoku-chromium-flux --app=https://youtube.com/",
				"[workspace special:netflix silent] uwsm-app -- brave-origin --user-data-dir=$HOME/.config/brave-haoshoku/netflix --disable-gpu --no-first-run --no-default-browser-check --app=https://www.netflix.com/",
				"[workspace special:jiohotstar silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.jiohotstar.com/",
				"[workspace special:crunchyroll silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.crunchyroll.com/",
				"[workspace special:reanime silent] uwsm-app -- haoshoku-chromium-flux --app=https://reanime.to/home",
				"[workspace special:twitch silent] uwsm-app -- haoshoku-chromium-flux --app=https://www.twitch.tv/",
				"[workspace special:x silent] uwsm-app -- haoshoku-chromium-flux --app=https://x.com/",
				"[workspace special:assistants silent] uwsm-app -- codex-desktop",
				"[workspace special:assistants silent] uwsm-app -- claude-desktop",
				"[workspace special:assistants silent] uwsm-app -- antigravity",
			]);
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
			expect(observed.other).toEqual([{ kind: "swap", value: { direction: "l" } }]);
		},
	);

	luaIt(
		"opens X and Spotify on the portrait monitor when one is connected",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
press("SUPER + SHIFT + X")
press("SUPER + M")
report(obs.focus)`);
			expect(result.reports[0]).toEqual([
				{ monitor: "DP-2" },
				{ monitor: "DP-2" },
			]);
		},
	);

	luaIt(
		"shifts T3 Code between Primary slot 1 and Portrait slot 3 via Meta+Alt+T or workspace click",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = {
  { class = "com.t3tools.T3Code", address = "0xt3", workspace = { id = 31, name = "31" } },
}
press("SUPER + ALT + T")
report({ moves = obs.moves, focus = obs.focus })
reset()
windows[1].workspace = { id = 43, name = "43" }
press("SUPER + ALT + T")
report({ moves = obs.moves, focus = obs.focus })
reset()
windows[1].workspace = { id = 31, name = "31" }
emit("workspace.active", { id = 43 })
report(obs.moves)
reset()
windows[1].workspace = { id = 43, name = "43" }
emit("workspace.active", { id = 31 })
report(obs.moves)`);
			const [toPortrait, toPrimary, clickPortrait, clickPrimary] =
				result.reports;
			expect(toPortrait).toEqual({
				moves: [{ follow: false, window: "address:0xt3", workspace: "43" }],
				focus: [{ workspace: "43" }],
			});
			expect(toPrimary).toEqual({
				moves: [{ follow: false, window: "address:0xt3", workspace: "31" }],
				focus: [{ workspace: "31" }],
			});
			expect(clickPortrait).toEqual([
				{ follow: false, window: "address:0xt3", workspace: "43" },
			]);
			expect(clickPrimary).toEqual([
				{ follow: false, window: "address:0xt3", workspace: "31" },
			]);
		},
	);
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
					"omarchy-launch-or-focus ^com\\.t3tools\\.T3Code$ t3code",
					"haoshoku-gaming-workspace toggle",
				],
				retired: {},
				start: [
					"haoshoku-default-browser",
					"/usr/bin/kdeconnectd",
					"[workspace special:steam silent] uwsm-app -- steam",
					"uwsm-app -- t3code",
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

// Fake pids above Linux's pid_max, so /proc lookups never hit a real process.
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
			const result = run(`${threeMonitors}
load_workspaces()
local steam = { id = -99, name = "special:steam" }
visible_special["special:steam"] = "DP-1"
open("steam", "0xdlg", steam)
visible_special["special:steam"] = nil
open("steam", "0xdlg2", steam)
report(obs)`);
			expect(result.reports[0].focus).toEqual({});
			expect(result.reports[0].moves).toEqual({});
		},
	);

	luaIt(
		"never moves or focuses untitled XWayland popups such as Steam tooltips",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
windows = { { class = "steam", address = "0xsteam", pid = 9000001,
  workspace = { id = -99, name = "special:steam" } } }
visible_special["special:steam"] = "DP-1"
for index, tip in ipairs({
  { class = "steam", title = "" },
  { class = "", title = "" },
  { class = "" },
}) do
  tip.address = "0xtip" .. index
  tip.pid = 9000001
  tip.xwayland = true
  tip.workspace = { id = 31, name = "31" }
  table.insert(windows, tip)
  emit("window.open", tip)
end
report(obs)`);
			expect(result.reports[0].moves).toEqual({});
			expect(result.reports[0].focus).toEqual({});
		},
	);

	luaIt(
		"moves a titled child popup into the visible overlay of its owner and focuses it",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
local flux = { class = "chromium-flux", address = "0xflux", pid = 9000001,
  workspace = { id = -97, name = "special:browser-flux" } }
windows = { flux }
visible_special["special:browser-flux"] = "DP-1"
for _, popup in ipairs({
  { class = "", title = "Sign in" },
  { class = "brave-oauth-popup", title = "Steam Dialog", xwayland = true },
}) do
  popup.address = "0xpop" .. #windows
  popup.pid = 9000001
  popup.workspace = { id = 31, name = "31" }
  table.insert(windows, popup)
  emit("window.open", popup)
end
report(obs)
reset()
visible_special["special:browser-flux"] = nil
local late = { class = "", title = "Sign in", address = "0xlate", pid = 9000001,
  workspace = { id = 31, name = "31" } }
table.insert(windows, late)
emit("window.open", late)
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
		"never hijacks games or sibling declared overlays sharing the owner's process",
		() => {
			const result = run(`${threeMonitors}
load_workspaces()
o.has_tag = function(window, tag) return window.tags ~= nil and window.tags[tag] == true end
windows = { { class = "chromium-flux", address = "0xflux", pid = 9000001,
  workspace = { id = -97, name = "special:browser-flux" } } }
visible_special["special:browser-flux"] = "DP-1"
local candidates = {
  { class = "gamescope", address = "0xg1" },
  { class = "steam_app_753640", address = "0xg2" },
  { class = "steam_proton", address = "0xg3" },
  { class = "", address = "0xg4", tags = { game = true } },
  { class = "", address = "0xg5", tags = { ["steam-game"] = true } },
  { class = "brave-x.com__-Default", address = "0xx" },
}
for _, window in ipairs(candidates) do
  window.pid = 9000001
  window.workspace = { id = 31, name = "31" }
  table.insert(windows, window)
  emit("window.open", window)
end
report(obs)`);
			expect(result.reports[0].moves).toEqual({});
			expect(result.reports[0].focus).toEqual({});
		},
	);
});

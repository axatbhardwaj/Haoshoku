import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const shippedScripts = path.join(import.meta.dir, "..", "configs", "scripts");

const privateArguments = [
	"--inprivate",
	"--temporary-profile",
	"--incognito",
	"--new-window",
	"--",
	"--inprivate",
	"--temporary-profile",
	"--",
	"https://example.test/private",
];
const normalizedPrivate = [
	"--incognito",
	"--incognito",
	"--incognito",
	"--new-window",
	"--",
	"--inprivate",
	"--temporary-profile",
	"--",
	"https://example.test/private",
];

describe("haoshoku-browser Ardia routing and Brave Origin fallback", () => {
	let directory;
	let call;
	let scriptDir;
	let browserRouter;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-chromium-"));
		call = path.join(directory, "special-workspace-call");
		// Run a copy outside PATH so the shipped sibling Flux helper never runs
		// and each test controls which siblings exist.
		scriptDir = path.join(directory, "scripts");
		fs.mkdirSync(scriptDir);
		for (const script of ["haoshoku-browser", "haoshoku-chromium-profiles"]) {
			fs.copyFileSync(
				path.join(shippedScripts, script),
				path.join(scriptDir, script),
			);
			fs.chmodSync(path.join(scriptDir, script), 0o755);
		}
		browserRouter = path.join(scriptDir, "haoshoku-browser");
		// Desktop hosts deploy workspaces.lua; worker tests remove it.
		fs.mkdirSync(path.join(directory, ".config", "hypr", "haoshoku"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(directory, ".config", "hypr", "haoshoku", "workspaces.lua"),
			"",
		);
		// Never discover a real browser, even on a host with Ardia installed.
		for (const tool of [
			"bash",
			"dirname",
			"head",
			"id",
			"jq",
			"ls",
			"mkdir",
			"rm",
			"touch",
		]) {
			fs.symlinkSync(Bun.which(tool), path.join(directory, tool));
		}
		const hyprctl = path.join(directory, "hyprctl");
		const specialWorkspace = path.join(directory, "haoshoku-special-workspace");

		fs.writeFileSync(
			hyprctl,
			`#!/usr/bin/env bash
if [[ "\${HYPR_REQUIRE_SIGNATURE:-}" == 1 && -z "\${HYPRLAND_INSTANCE_SIGNATURE:-}" ]]; then
  exit 1
fi
if [[ "$1 $2" == "clients -j" ]]; then
  printf '%s\\n' "$HYPR_CLIENTS"
elif [[ "$1 $2" == "monitors -j" && -n "\${HYPR_MONITORS:-}" ]]; then
  printf '%s\\n' "$HYPR_MONITORS"
elif [[ "$1" == "dispatch" && -n "\${HYPR_DISPATCH_LOG:-}" ]]; then
  printf '%s\\n' "$2" >> "$HYPR_DISPATCH_LOG"
fi
`,
		);
		const braveOrigin = path.join(directory, "brave-origin");
		fs.writeFileSync(
			braveOrigin,
			`#!/usr/bin/env bash
printf '%s\\0' "$@" > "$ROUTER_CALL"
`,
		);
		// The retired helper must never be reached, even while still installed.
		fs.writeFileSync(
			specialWorkspace,
			`#!/usr/bin/env bash
touch "$ROUTER_CALL.legacy"
`,
		);
		fs.chmodSync(hyprctl, 0o755);
		fs.chmodSync(braveOrigin, 0o755);
		fs.chmodSync(specialWorkspace, 0o755);
		fs.writeFileSync(
			path.join(directory, "haoshoku-chromium-flux"),
			`#!/usr/bin/env bash
printf '%s\\0' flux-wrapper "$@" > "$ROUTER_CALL"
`,
			{ mode: 0o755 },
		);
	});

	afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

	async function run(
		clients,
		urls,
		{ chromiumProfiles, clock, env: extraEnv = {}, dropEnv = [] } = {},
	) {
		if (chromiumProfiles !== undefined) {
			fs.writeFileSync(
				path.join(directory, ".haoshoku.json"),
				JSON.stringify({ chromiumProfiles }),
			);
		}
		const env = {
			...process.env,
			HOME: directory,
			HYPR_CLIENTS: clients,
			HYPRLAND_INSTANCE_SIGNATURE: "fixture",
			PATH: directory,
			ROUTER_CALL: call,
			XDG_CONFIG_HOME: path.join(directory, ".config"),
			...extraEnv,
		};
		for (const key of dropEnv) {
			delete env[key];
		}
		// A fixed clock keeps second boundaries out of time limit checks.
		const command = clock
			? [
					"-c",
					`unset EPOCHSECONDS; EPOCHSECONDS=${clock}; source "$0" "$@"`,
					browserRouter,
				]
			: [browserRouter];
		const proc = Bun.spawn(["bash", ...command, ...urls], {
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		return {
			exitCode: await proc.exited,
			stderr: await new Response(proc.stderr).text(),
		};
	}

	function forwardedArguments() {
		expect(fs.existsSync(`${call}.legacy`)).toBe(false);
		return fs.readFileSync(call, "utf8").split("\0").filter(Boolean);
	}

	const fluxLaunch = () => [
		`--user-data-dir=${directory}/.config/brave-haoshoku/flux`,
		"--class=chromium-flux",
	];

	describe("with Ardia on PATH", () => {
		let log;
		const urls = ["https://example.test/a b", "https://example.test/?q=$HOME"];
		beforeEach(() => {
			log = path.join(directory, "dispatch.log");
			fs.writeFileSync(
				path.join(directory, "ardia"),
				`#!/usr/bin/env bash
printf '%s\\n' "ardia \${HYPRLAND_INSTANCE_SIGNATURE:-none}" >> "$HYPR_DISPATCH_LOG"
printf '%s\\0' ardia "$@" >> "$ROUTER_CALL"
`,
				{ mode: 0o755 },
			);
		});

		// Mutation caught: toggling an overlay that shows on another monitor, or
		// focusing its window before that monitor, makes Hyprland pull it over
		// to the monitor where the link was clicked.
		it("leaves an overlay showing on another monitor there and focuses the most recent Ardia", async () => {
			const result = await run(
				JSON.stringify([
					{ class: "ardia-little", address: "0x1", focusHistoryID: 0 },
					{ class: "chromium-flux", address: "0x2", focusHistoryID: 1 },
					{ class: "ardia", address: "0x3", focusHistoryID: -1 },
					{ class: "ardia", address: "0x4", focusHistoryID: 5 },
					{
						class: "ardia",
						address: "0x5",
						focusHistoryID: 2,
						workspace: { name: "special:browser-flux" },
					},
				]),
				urls,
				{
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{
								name: "DP-1",
								focused: false,
								specialWorkspace: { name: "special:browser-flux" },
							},
							{ focused: true, specialWorkspace: { name: "" } },
						]),
					},
				},
			);
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["ardia", ...urls]);
			expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual([
				'hl.dsp.focus({ monitor = "DP-1" })',
				'hl.dsp.focus({ window = "address:0x5" })',
				"ardia fixture",
			]);
		});

		describe("with two monitors and the link clicked on HDMI-A-1", () => {
			const open = async (workspace, other, browserClass = "ardia") => {
				const result = await run(
					JSON.stringify([
						{
							class: browserClass,
							address: "0xb",
							focusHistoryID: 0,
							workspace:
								typeof workspace === "string" ? { name: workspace } : workspace,
						},
					]),
					urls,
					{
						env: {
							HYPR_DISPATCH_LOG: log,
							HYPR_MONITORS: JSON.stringify([
								{
									name: "DP-1",
									focused: false,
									activeWorkspace: { name: "11" },
									specialWorkspace: { name: "" },
									...other,
								},
								{
									name: "HDMI-A-1",
									focused: true,
									activeWorkspace: { name: "2" },
									specialWorkspace: { name: "" },
								},
							]),
						},
					},
				);
				expect(result.exitCode).toBe(0);
				expect(forwardedArguments()).toEqual(["ardia", ...urls]);
				return fs.readFileSync(log, "utf8").trim().split("\n");
			};
			const overlay = { specialWorkspace: { name: "special:browser-flux" } };
			const move =
				'hl.dsp.window.move({ workspace = "special:browser-flux", window = "address:0xb", follow = false })';
			const toggle = 'hl.dsp.workspace.toggle_special("browser-flux")';
			const focusOther = 'hl.dsp.focus({ monitor = "DP-1" })';
			const focusAndLaunch = [
				'hl.dsp.focus({ window = "address:0xb" })',
				"ardia fixture",
			];

			it("opens a hidden overlay on the clicked monitor", async () => {
				expect(await open("special:browser-flux", {})).toEqual([
					toggle,
					...focusAndLaunch,
				]);
			});

			// Mutation caught: checking only the overlay pulls a browser that is
			// on screen in a regular workspace of the other monitor.
			it("leaves a browser on the other monitor's visible workspace there", async () => {
				expect(await open("11", {})).toEqual([focusOther, ...focusAndLaunch]);
			});

			it("moves a browser from a hidden workspace to the clicked monitor", async () => {
				expect(await open("12", {})).toEqual([move, toggle, ...focusAndLaunch]);
			});

			it("moves a hidden browser into an overlay showing on the other monitor", async () => {
				expect(await open("12", overlay)).toEqual([
					move,
					focusOther,
					...focusAndLaunch,
				]);
			});

			// Mutation caught: a workspace under another overlay is not on screen;
			// focusing a window there dismisses that overlay.
			it("treats a browser covered by another overlay as hidden", async () => {
				expect(
					await open("11", {
						specialWorkspace: { name: "special:communication" },
					}),
				).toEqual([move, toggle, ...focusAndLaunch]);
			});

			it("moves a browser covered by its own overlay into that overlay", async () => {
				expect(await open("11", overlay)).toEqual([
					move,
					focusOther,
					...focusAndLaunch,
				]);
			});

			// Mutation caught: names are display labels and can repeat.
			it("tells workspaces with the same label apart by address", async () => {
				expect(
					await open(
						{ address: "12", name: "Work" },
						{ activeWorkspace: { address: "11", name: "Work" } },
					),
				).toEqual([move, toggle, ...focusAndLaunch]);
			});

			it("recognizes a relabeled browser overlay by address", async () => {
				const relabeled = { address: "special:browser-flux", name: "Flux" };
				expect(await open(relabeled, { specialWorkspace: relabeled })).toEqual([
					focusOther,
					...focusAndLaunch,
				]);
			});

			// Mutation caught: an overlay holding only other windows must not
			// decide where a browser that is not running opens.
			it("cold-launches on the clicked monitor", async () => {
				expect(
					await open("special:browser-flux", overlay, "other-app"),
				).toEqual([toggle, "ardia fixture"]);
			});

			// Mutation caught: toggling without a readable monitor list can hide
			// an overlay that is already showing.
			it("does not toggle when the monitor list is malformed", async () => {
				const result = await run("[]", urls, {
					env: { HYPR_DISPATCH_LOG: log, HYPR_MONITORS: "not-json" },
				});
				expect(result.exitCode).toBe(0);
				expect(fs.readFileSync(log, "utf8").trim()).toBe("ardia fixture");
			});
		});

		it("recovers the portal session and leaves a visible overlay open", async () => {
			fs.mkdirSync(path.join(directory, "hypr", "abc123"), { recursive: true });
			const result = await run(
				JSON.stringify([
					{
						class: "ardia",
						address: "0x6",
						focusHistoryID: 0,
						workspace: { name: "special:browser-flux" },
					},
				]),
				urls,
				{
					dropEnv: ["HYPRLAND_INSTANCE_SIGNATURE"],
					env: {
						XDG_RUNTIME_DIR: directory,
						HYPR_REQUIRE_SIGNATURE: "1",
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{
								focused: true,
								specialWorkspace: { name: "special:browser-flux" },
							},
						]),
					},
				},
			);
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["ardia", ...urls]);
			expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual([
				'hl.dsp.focus({ window = "address:0x6" })',
				"ardia abc123",
			]);
		});

		// Mutation caught: toggling the overlay without first moving an Ardia
		// window parked on a regular workspace reveals an empty overlay and the
		// focus dispatch then jumps away to that workspace.
		it("moves Ardia from a regular workspace into the overlay before reveal and focus", async () => {
			const result = await run(
				JSON.stringify([
					{
						class: "ardia",
						address: "0x7",
						focusHistoryID: 0,
						workspace: { name: "23" },
					},
				]),
				urls,
				{
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{ focused: true, specialWorkspace: { name: "" } },
						]),
					},
				},
			);
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["ardia", ...urls]);
			expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual([
				'hl.dsp.window.move({ workspace = "special:browser-flux", window = "address:0x7", follow = false })',
				'hl.dsp.workspace.toggle_special("browser-flux")',
				'hl.dsp.focus({ window = "address:0x7" })',
				"ardia fixture",
			]);
		});

		it("does not move Ardia that already lives in the overlay", async () => {
			const result = await run(
				JSON.stringify([
					{
						class: "ardia",
						address: "0x8",
						focusHistoryID: 0,
						workspace: { name: "special:browser-flux" },
					},
				]),
				urls,
				{
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{ focused: true, specialWorkspace: { name: "" } },
						]),
					},
				},
			);
			expect(result.exitCode).toBe(0);
			const dispatches = fs.readFileSync(log, "utf8").trim().split("\n");
			expect(dispatches).toEqual([
				'hl.dsp.workspace.toggle_special("browser-flux")',
				'hl.dsp.focus({ window = "address:0x8" })',
				"ardia fixture",
			]);
			expect(dispatches.some((line) => line.includes("window.move"))).toBe(
				false,
			);
		});

		// Mutation caught: an empty address sorted first used to win, so the
		// router skipped focus and the URL opened behind the active workspace.
		it("ignores an Ardia client with an empty address", async () => {
			const result = await run(
				JSON.stringify([
					{ class: "ardia", address: "", focusHistoryID: 0 },
					{
						class: "ardia",
						address: "0x9",
						focusHistoryID: 1,
						workspace: { name: "special:browser-flux" },
					},
				]),
				urls,
				{
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{
								focused: true,
								specialWorkspace: { name: "special:browser-flux" },
							},
						]),
					},
				},
			);
			expect(result.exitCode).toBe(0);
			expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual([
				'hl.dsp.focus({ window = "address:0x9" })',
				"ardia fixture",
			]);
		});

		describe("on a worker host without workspaces.lua", () => {
			const workerClients = JSON.stringify([
				{
					class: "ardia",
					address: "0xa",
					focusHistoryID: 0,
					workspace: { name: "3" },
				},
			]);
			const hiddenOverlay = JSON.stringify([
				{ focused: true, specialWorkspace: { name: "" } },
			]);

			beforeEach(() => {
				fs.rmSync(path.join(directory, ".config", "hypr"), {
					recursive: true,
					force: true,
				});
			});

			// Mutation caught: workers have no Super+B bind, so a move or
			// toggle into special:browser-flux traps Ardia out of reach.
			it("focuses Ardia without moving it or revealing the overlay", async () => {
				const result = await run(workerClients, urls, {
					env: { HYPR_DISPATCH_LOG: log, HYPR_MONITORS: hiddenOverlay },
				});
				expect(result.exitCode).toBe(0);
				expect(forwardedArguments()).toEqual(["ardia", ...urls]);
				const dispatches = fs.readFileSync(log, "utf8").trim().split("\n");
				expect(dispatches).toEqual([
					'hl.dsp.focus({ window = "address:0xa" })',
					"ardia fixture",
				]);
				expect(dispatches.some((line) => line.includes("window.move"))).toBe(
					false,
				);
				expect(dispatches.some((line) => line.includes("toggle_special"))).toBe(
					false,
				);
			});

			it("launches Ardia with the URL when no window exists", async () => {
				const result = await run("[]", urls, {
					env: { HYPR_DISPATCH_LOG: log, HYPR_MONITORS: hiddenOverlay },
				});
				expect(result.exitCode).toBe(0);
				expect(forwardedArguments()).toEqual(["ardia", ...urls]);
				expect(fs.readFileSync(log, "utf8").trim()).toBe("ardia fixture");
			});

			it("uses the overlay when XDG_CONFIG_HOME holds workspaces.lua", async () => {
				const config = path.join(directory, "xdg");
				fs.mkdirSync(path.join(config, "hypr", "haoshoku"), {
					recursive: true,
				});
				fs.writeFileSync(
					path.join(config, "hypr", "haoshoku", "workspaces.lua"),
					"",
				);
				const result = await run(workerClients, urls, {
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: hiddenOverlay,
						XDG_CONFIG_HOME: config,
					},
				});
				expect(result.exitCode).toBe(0);
				expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual([
					'hl.dsp.window.move({ workspace = "special:browser-flux", window = "address:0xa", follow = false })',
					'hl.dsp.workspace.toggle_special("browser-flux")',
					'hl.dsp.focus({ window = "address:0xa" })',
					"ardia fixture",
				]);
			});
		});

		it("launches Ardia directly outside Hyprland", async () => {
			const result = await run("[]", urls, {
				dropEnv: ["HYPRLAND_INSTANCE_SIGNATURE"],
				env: {
					XDG_RUNTIME_DIR: directory,
					HYPR_DISPATCH_LOG: log,
					HYPR_MONITORS: "[]",
				},
			});
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["ardia", ...urls]);
			expect(fs.readFileSync(log, "utf8").trim()).toBe("ardia none");
		});

		// Omarchy's launcher can rewrite --private for Edge/Ladybird home paths.
		it("normalizes private flags before -- and keeps later arguments verbatim", async () => {
			const result = await run("[]", privateArguments, {
				env: { HYPR_DISPATCH_LOG: log, HYPR_MONITORS: "[]" },
			});
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["ardia", ...normalizedPrivate]);
		});

		describe("with the native Notion app on PATH", () => {
			const id = "28ffdd083dc3473e9c2da6ec011b58ac";
			beforeEach(() => {
				fs.writeFileSync(
					path.join(directory, "notion-desktop"),
					`#!/usr/bin/env bash
printf '%s\\0' notion-desktop "$@" >> "$ROUTER_CALL"
`,
					{ mode: 0o755 },
				);
			});
			// A hidden Ardia window makes any browser step show up in the log.
			const clients = JSON.stringify([
				{
					class: "ardia",
					address: "0xb",
					focusHistoryID: 0,
					workspace: { name: "12" },
				},
			]);
			const open = async (...args) => {
				fs.rmSync(call, { force: true });
				const result = await run(clients, args, {
					env: {
						HYPR_DISPATCH_LOG: log,
						HYPR_MONITORS: JSON.stringify([
							{ focused: true, specialWorkspace: { name: "" } },
						]),
						LC_ALL: "C.UTF-8",
						XDG_RUNTIME_DIR: directory,
					},
				});
				expect(result).toEqual({ exitCode: 0, stderr: "" });
				return forwardedArguments();
			};
			const inApp = (url) => [
				"notion-desktop",
				url.replace(/^https/i, "notion"),
			];
			const marker = () => path.join(directory, "haoshoku-notion", id);
			const mark = (content) => {
				fs.mkdirSync(path.dirname(marker()), { recursive: true });
				fs.writeFileSync(marker(), content);
			};
			const now = () => Math.floor(Date.now() / 1000);

			const uuid = "28ffdd08-3dc3-473e-9c2d-a6ec011b58ac";
			for (const link of [
				`www.notion.so/${id}`,
				`notion.so/Some-Page-${id}`,
				`www.notion.so/${uuid}`,
				`www.notion.so/${uuid.replace("28", "a8").toUpperCase()}`,
				`www.notion.so/p/acme/Plan-${id}`,
				`app.notion.com/p/${id}`,
				`app.notion.com/p/acme/Plan-${id}?v=${id}&pvs=4#${id}`,
				`app.notion.com/p/acme-Plan-${id}/`,
				"app.notion.com/p/acme/ENG-123",
				"www.notion.so/p/eng-123",
				`WWW.Notion.SO/Plan-${id}?source=copy_link`,
				`www.notion.so/Plan-${id}?ref=(chat)`,
				`www.notion.so/Plan-${id}/`,
				`www.notion.so/${uuid.replace("473e", "833e")}`,
				`www.notion.so/${uuid.replace("9c2d", "bc2d")}`,
				`www.notion.so/${uuid.replace("9c2d", "bc2d").toUpperCase()}`,
				`www.notion.so/Plan-(Q4)-C++-${id}`,
				`app.notion.com/p/acme/It's,-a@b:c;d=e!*$&-${id}`,
				`notion.so/p/acme/Plan-${id}`,
				`notion.so/p/${uuid}`,
				"notion.so/p/acme/ENG-123",
			]) {
				it(`opens ${link} in the app and leaves the browser alone`, async () => {
					expect(await open(`https://${link}`)).toEqual([
						"notion-desktop",
						`notion://${link}`,
					]);
					// No overlay reveal or browser focus for a link it never gets.
					expect(fs.existsSync(log)).toBe(false);
				});
			}

			// Mutation caught: a loose host or path match sends sign-in, public
			// site or lookalike links to an app that cannot open them.
			for (const url of [
				"https://www.notion.so/login",
				"https://app.notion.com/install-integration?client_id=x",
				`https://www.notion.so/login?next=${id}`,
				`https://www.notion.com/help/${id}`,
				// A route and a workspace look the same without /p/.
				...[
					`acme/Roadmap-${id}`,
					`acme/${id}`,
					"acme/ENG-123",
					"ENG-123",
					`team/${id}`,
					`space/${id}`,
					`invoice/${uuid}`,
					`profiles/${uuid}`,
					`ebd/${id}`,
					`ebd/Plan-${id}`,
					`__export/${id}`,
					`chat/acme-${id}`,
					`agent/acme-${id}`,
					`code/acme-${id}`,
					`collection/acme-${id}`,
					`native/Plan-${id}`,
					`p/../${id}`,
					`p/%2e%2e/${id}`,
					`p//${id}`,
					`p/a/b/${id}`,
					`p/Plan-${uuid}`,
					`p/${id.toUpperCase()}`,
					"p/12345678-1234-1234-1234-123456789abc",
					`p/${uuid.replace("473e", "843e")}`,
					`p/${uuid.replace("473e", "173e")}`,
					`p/${uuid.replace("9c2d", "7c2d")}`,
					`p/${uuid}0`,
				].map((route) => `https://www.notion.so/${route}`),
				`https://app.notion.com/${id}`,
				`https://app.notion.com/chat/acme-${id}`,
				`https://www.notion.so:8443/${id}`,
				`https://team.notion.site/${id}`,
				`https://www.notion.so.evil.test/${id}`,
				`https://evil.test/www.notion.so/${id}`,
				`https://evil.test/?next=https://www.notion.so/${id}`,
				`https://www.notion.so/a\\b-${id}`,
				`https://www.notion.so/a b-${id}`,
				`https://www.notion.so/${id}?q=a b`,
				`https://www.notion.so/${id}?q=\u00e9`,
				`https://www.notion.so/${id}#\u00e9`,
				`https://www.notion.so/\u00e9-${id}`,
				`https://www.notion.so/a(b/${id}`,
				`https://www.notion.so/p/a+b/${id}`,
				`https://www.notion.so@evil.test/${id}`,
				`http://www.notion.so/${id}`,
				`https://www.notion.so/${id}0`,
				`https://www.notion.so/${id} --flag`,
				`https://www.notion.so/${id}\n--flag`,
			]) {
				it(`keeps ${JSON.stringify(url)} in the browser`, async () => {
					expect(await open(url)).toEqual(["ardia", url]);
				});
			}

			it("keeps a private or multi-link request in the browser", async () => {
				const link = `https://www.notion.so/${id}`;
				expect(await open("--incognito", link)).toEqual([
					"ardia",
					"--incognito",
					link,
				]);
				expect(await open(link, link)).toEqual(["ardia", link, link]);
			});

			// Mutation caught: Notion can send a page back out as an https link,
			// which would bounce between the app and this script forever.
			it("sends a page that comes straight back to the browser", async () => {
				const link = `https://app.notion.com/p/Plan-${id}`;
				const returned = `https://www.notion.so/28ffdd08-3dc3-473e-9c2d-a6ec011b58ac?pvs=4`;
				expect(await open(link)).toEqual(inApp(link));
				expect(await open(returned)).toEqual(["ardia", returned]);
			});

			// Mutation caught: remembering only the last page lets two pages
			// opened together keep resetting each other's guard.
			it("remembers every page opened in the last 5 seconds", async () => {
				const a = `https://www.notion.so/${id}`;
				const b = `https://www.notion.so/${id.replace("28", "39")}`;
				expect(await open(a)).toEqual(inApp(a));
				expect(await open(b)).toEqual(inApp(b));
				expect(await open(a)).toEqual(["ardia", a]);
				expect(await open(b)).toEqual(["ardia", b]);
			});

			it("knows a page by any spelling of its ID", async () => {
				const first = `https://www.notion.so/${uuid.toUpperCase()}`;
				const returned = `https://app.notion.com/p/Plan-${id}`;
				expect(await open(first)).toEqual(inApp(first));
				expect(await open(returned)).toEqual(["ardia", returned]);
			});

			it("keeps the same task number apart in two workspaces", async () => {
				const a = "https://app.notion.com/p/acme/ENG-123";
				const b = "https://app.notion.com/p/beta/ENG-123";
				const returned = "https://www.notion.so/p/acme/eng-123";
				expect(await open(a)).toEqual(inApp(a));
				expect(await open(b)).toEqual(inApp(b));
				expect(await open(returned)).toEqual(["ardia", returned]);
			});

			it("uses the browser for exactly 5 seconds after opening the app", async () => {
				const link = `https://www.notion.so/${id}`;
				const at = async (clock) => {
					fs.rmSync(call, { force: true });
					mark("10000\n");
					const env = { HYPR_DISPATCH_LOG: log, XDG_RUNTIME_DIR: directory };
					const result = await run("[]", [link], { clock, env });
					expect(result).toEqual({ exitCode: 0, stderr: "" });
					return forwardedArguments();
				};
				expect(await at(9999)).toEqual(inApp(link));
				expect(await at(10000)).toEqual(["ardia", link]);
				expect(await at(10005)).toEqual(["ardia", link]);
				expect(await at(10006)).toEqual(inApp(link));
			});

			it("reads a marker with leading zeros as a decimal number", async () => {
				const link = `https://www.notion.so/${id}`;
				mark("000000000008\n");
				const env = { HYPR_DISPATCH_LOG: log, XDG_RUNTIME_DIR: directory };
				const result = await run("[]", [link], { clock: 10, env });
				expect(result).toEqual({ exitCode: 0, stderr: "" });
				expect(forwardedArguments()).toEqual(["ardia", link]);
			});

			it("opens the app when Ardia is not installed", async () => {
				fs.rmSync(path.join(directory, "ardia"));
				const link = `https://www.notion.so/${id}`;
				expect(await open(link)).toEqual(inApp(link));
			});

			it("accepts an uppercase scheme", async () => {
				const link = `HTTPS://www.notion.so/${id}`;
				expect(await open(link)).toEqual(inApp(link));
			});

			// Mutation caught: exec replaces the router, so a half-installed app
			// would swallow the click.
			for (const [name, script] of [
				["interpreter", "#!/missing/interpreter\n"],
				["program", "#!/usr/bin/env bash\nexec /missing/Notion\n"],
			]) {
				it(`uses the browser when the app's ${name} is missing`, async () => {
					fs.writeFileSync(path.join(directory, "notion-desktop"), script);
					const link = `https://www.notion.so/${id}`;
					const env = { HYPR_DISPATCH_LOG: log, XDG_RUNTIME_DIR: directory };
					const result = await run("[]", [link], { env });
					expect(result.exitCode).toBe(0);
					expect(forwardedArguments()).toEqual(["ardia", link]);
					expect(fs.existsSync(marker())).toBe(false);
				});
			}

			it("uses the browser when the app and marker cleanup both fail", async () => {
				fs.writeFileSync(
					path.join(directory, "notion-desktop"),
					"#!/missing/interpreter\n",
				);
				const link = `https://www.notion.so/${id}`;
				mark("0\n");
				fs.chmodSync(path.dirname(marker()), 0o500);
				const env = { HYPR_DISPATCH_LOG: log, XDG_RUNTIME_DIR: directory };
				const result = await run("[]", [link], { env });
				fs.chmodSync(path.dirname(marker()), 0o700);
				expect(result.exitCode).toBe(0);
				expect(forwardedArguments()).toEqual(["ardia", link]);
			});

			it("does not open the browser when the app itself exits with an error", async () => {
				fs.writeFileSync(
					path.join(directory, "notion-desktop"),
					"#!/usr/bin/env bash\nexit 3\n",
				);
				const env = { HYPR_DISPATCH_LOG: log, XDG_RUNTIME_DIR: directory };
				const result = await run("[]", [`https://www.notion.so/${id}`], {
					env,
				});
				expect(result.exitCode).toBe(3);
				expect(fs.existsSync(call)).toBe(false);
			});

			for (const [name, content] of [
				["older than 5 seconds", () => `${now() - 6}\n`],
				["in the future after a clock change", () => `${now() + 3600}\n`],
				["malformed", () => `a[$(touch ${directory}/evaluated)]\n`],
				["empty", () => ""],
			]) {
				it(`opens the app and renews a marker that is ${name}`, async () => {
					const link = `https://www.notion.so/${id}`;
					mark(content());
					expect(await open(link)).toEqual(inApp(link));
					expect(fs.existsSync(path.join(directory, "evaluated"))).toBe(false);
					expect(await open(link)).toEqual(["ardia", link]);
				});
			}

			it("uses the browser when it cannot read or record the page", async () => {
				const link = `https://www.notion.so/${id}`;
				fs.mkdirSync(marker(), { recursive: true });
				expect(await open(link)).toEqual(["ardia", link]);
				fs.rmdirSync(marker());
				mark("0\n");
				for (const mode of [0o200, 0o400]) {
					fs.chmodSync(marker(), mode);
					expect(await open(link)).toEqual(["ardia", link]);
				}
				fs.rmSync(path.dirname(marker()), { recursive: true });
				fs.writeFileSync(path.dirname(marker()), "");
				expect(await open(link)).toEqual(["ardia", link]);
			});

			for (const [name, change] of [
				["missing", () => {}],
				[
					"not executable",
					(app) =>
						fs.writeFileSync(app, "#!/usr/bin/env bash\n", { mode: 0o644 }),
				],
				["a directory", (app) => fs.mkdirSync(app)],
				["empty", (app) => fs.writeFileSync(app, "", { mode: 0o755 })],
			]) {
				it(`uses the browser when the app is ${name}`, async () => {
					const app = path.join(directory, "notion-desktop");
					fs.rmSync(app);
					change(app);
					const link = `https://www.notion.so/${id}`;
					expect(await open(link)).toEqual(["ardia", link]);
					expect(fs.existsSync(marker())).toBe(false);
				});
			}
		});

		it("launches Ardia with no arguments", async () => {
			const result = await run("[]", [], {
				env: { HYPR_DISPATCH_LOG: log, HYPR_MONITORS: "[]" },
			});
			expect(result.exitCode).toBe(0);
			expect(result.stderr).toBe("");
			expect(forwardedArguments()).toEqual(["ardia"]);
		});
	});

	describe("outside Hyprland without Ardia", () => {
		const outside = () => ({
			env: { HYPRLAND_INSTANCE_SIGNATURE: "", XDG_RUNTIME_DIR: directory },
		});
		const url = "https://example.test/minimal path?q=$HOME";
		const pathFlux = () => path.join(directory, "haoshoku-chromium-flux");
		const siblingFlux = () => path.join(scriptDir, "haoshoku-chromium-flux");
		const writeFlux = (file, label) =>
			fs.writeFileSync(
				file,
				`#!/usr/bin/env bash
printf '%s\\0' ${label} "$@" > "$ROUTER_CALL"
`,
				{ mode: 0o755 },
			);

		// Minimal-PATH callers (portals, systemd units) cannot see ~/.local/bin.
		it("runs the sibling Flux helper when PATH excludes the script directory", async () => {
			fs.rmSync(pathFlux());
			writeFlux(siblingFlux(), "sibling-flux");
			const result = await run("[]", [url], outside());
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["sibling-flux", url]);
		});

		it("runs a sibling symlink that points to a regular executable", async () => {
			fs.rmSync(pathFlux());
			const target = path.join(directory, "real-flux");
			writeFlux(target, "linked-flux");
			fs.symlinkSync(target, siblingFlux());
			const result = await run("[]", [url], outside());
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual(["linked-flux", url]);
		});

		for (const [name, makeSibling] of [
			["a 0755 directory", () => fs.mkdirSync(siblingFlux(), { mode: 0o755 })],
			[
				"a symlink to a directory",
				() => {
					const target = path.join(directory, "flux-dir");
					fs.mkdirSync(target, { mode: 0o755 });
					fs.symlinkSync(target, siblingFlux());
				},
			],
		]) {
			it(`falls back to Flux on PATH when the sibling is ${name}`, async () => {
				makeSibling();
				const result = await run("[]", [url], outside());
				expect(result.exitCode).toBe(0);
				expect(forwardedArguments()).toEqual(["flux-wrapper", url]);
			});
		}

		it("normalizes private flags before -- for Flux and keeps later arguments verbatim", async () => {
			const result = await run("[]", privateArguments, outside());
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual([
				"flux-wrapper",
				...normalizedPrivate,
			]);
		});

		it("normalizes private flags for the sibling Flux helper", async () => {
			fs.rmSync(pathFlux());
			writeFlux(siblingFlux(), "sibling-flux");
			const result = await run("[]", privateArguments, outside());
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual([
				"sibling-flux",
				...normalizedPrivate,
			]);
		});

		it("launches Flux with no arguments", async () => {
			const result = await run("[]", [], outside());
			expect(result.exitCode).toBe(0);
			expect(result.stderr).toBe("");
			expect(forwardedArguments()).toEqual(["flux-wrapper"]);
		});
	});

	it("exits 1 when the sibling profiles helper is a 0755 directory", async () => {
		const profiles = path.join(scriptDir, "haoshoku-chromium-profiles");
		fs.rmSync(profiles);
		fs.mkdirSync(profiles, { mode: 0o755 });
		const result = await run("[]", ["https://example.test/"]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain(
			"missing haoshoku-chromium-profiles helper",
		);
		expect(fs.existsSync(call)).toBe(false);
	});

	it("normalizes private flags before -- for Brave Origin Flux", async () => {
		const result = await run("[]", privateArguments);
		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			...normalizedPrivate,
		]);
	});

	// A focused legacy custom profile must not divert URLs away from Flux.
	it("routes multiple URLs to Flux despite a more recently focused custom profile", async () => {
		const result = await run(
			JSON.stringify([
				{ class: "chromium-flux", focusHistoryID: -1 },
				{ class: "chromium-flux", focusHistoryID: 12 },
				{ class: "chromium-research", focusHistoryID: 3 },
			]),
			[
				"https://research.example/portfolio",
				"https://research.example/trade?pair=ETH%2FUSD",
			],
			{
				chromiumProfiles: [
					{
						id: "flux",
						class: "chromium-flux",
						monitor: "DP-1",
						default: true,
					},
					{ id: "research", class: "chromium-research", monitor: "DP-2" },
				],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://research.example/portfolio",
			"https://research.example/trade?pair=ETH%2FUSD",
		]);
	});

	// Existing custom defaults are preserved as config, not launch authority.
	it("ignores a focused secondary profile even when configured as default", async () => {
		const result = await run(
			JSON.stringify([
				{ class: "chromium-flux", focusHistoryID: 8 },
				{ class: "chromium-research", focusHistoryID: 2 },
			]),
			["https://research.example/brief"],
			{
				chromiumProfiles: [
					{
						id: "flux",
						class: "chromium-flux",
						monitor: "DP-1",
					},
					{
						id: "research",
						class: "chromium-research",
						monitor: "DP-2",
						default: true,
					},
				],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://research.example/brief",
		]);
	});

	// No running browser still means Flux, regardless of old defaults.
	it("uses Flux instead of a configured secondary default", async () => {
		const result = await run(
			JSON.stringify([{ class: "chromium-unmanaged", focusHistoryID: 0 }]),
			["https://default.example/"],
			{
				chromiumProfiles: [
					{
						id: "flux",
						class: "chromium-flux",
						monitor: "DP-1",
					},
					{
						id: "research",
						class: "chromium-research",
						monitor: "DP-2",
						default: true,
					},
				],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://default.example/",
		]);
	});

	// A registry without Flux cannot enable another managed directory.
	it("uses Flux when a zero-default custom profile is focused", async () => {
		const result = await run(
			JSON.stringify([{ class: "chromium-research", focusHistoryID: 0 }]),
			["https://research.example/zero-default"],
			{
				chromiumProfiles: [
					{
						id: "research",
						class: "chromium-research",
						monitor: "DP-2",
					},
				],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://research.example/zero-default",
		]);
	});

	// Mutation caught: choosing an arbitrary custom entry when no configured
	// default exists loses the explicit Flux compatibility fallback.
	it("falls back to Flux when a zero-default registry has no focused profile", async () => {
		const result = await run(
			JSON.stringify([{ class: "chromium-unmanaged", focusHistoryID: 0 }]),
			["https://fallback.example/zero-default"],
			{
				chromiumProfiles: [
					{
						id: "research",
						class: "chromium-research",
						monitor: "DP-2",
					},
				],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://fallback.example/zero-default",
		]);
	});

	// Mutation caught: trusting a malformed registry can route to an arbitrary
	// class; invalid configuration must restore the shipped Flux-only registry,
	// so a leftover retired DeFi window is no longer a routing target.
	it("falls back to the shipped registry when configured profiles are invalid", async () => {
		const invalidRegistry = [
			{
				id: "research;not-safe",
				class: "chromium-research",
				monitor: "DP-2",
				default: true,
			},
		];
		const result = await run(
			JSON.stringify([{ class: "chromium-defi", focusHistoryID: 0 }]),
			["https://fallback.example/"],
			{ chromiumProfiles: invalidRegistry },
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://fallback.example/",
		]);
	});

	// Mutation caught: treating a Flux window as newer than DeFi forwards the URL
	// to the wrong special workspace even though Flux owns the newest focus.
	it("routes a URL verbatim to Flux when Flux has the newest focus", async () => {
		const result = await run(
			JSON.stringify([
				{ class: "chromium-flux", focusHistoryID: 1 },
				{ class: "chromium-defi", focusHistoryID: 8 },
			]),
			["https://flux.example/research?q=one%20two"],
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://flux.example/research?q=one%20two",
		]);
	});

	// Mutation caught: no registered client falling through to an arbitrary profile
	// removes the deliberate Flux fallback for ordinary default-browser launches.
	it("falls back to Flux when no registered browser window is running", async () => {
		const result = await run(
			JSON.stringify([{ class: "chromium-notion", focusHistoryID: 0 }]),
			["https://fallback.example/"],
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://fallback.example/",
		]);
	});

	// Mutation caught: interpolating an unknown Hyprland class as shell code can
	// execute a client-controlled payload instead of ignoring that profile.
	it("ignores unknown profile classes without evaluating them as shell code", async () => {
		const marker = path.join(directory, "evaluated-unknown-profile");
		const result = await run(
			JSON.stringify([
				{
					class: `chromium-unknown$(touch ${marker})`,
					focusHistoryID: 0,
				},
			]),
			["https://safe.example/unknown-profile"],
		);

		expect(result.exitCode).toBe(0);
		expect(fs.existsSync(marker)).toBe(false);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://safe.example/unknown-profile",
		]);
	});

	// Mutation caught: evaluating a malformed Hyprland response can run embedded
	// shell syntax instead of safely taking the Flux fallback.
	it("handles malformed Hyprland JSON without evaluating it as shell code", async () => {
		const marker = path.join(directory, "evaluated-malformed-json");
		const result = await run(`not-json $(touch ${marker})`, [
			"https://safe.example/malformed-json",
		]);

		expect(result.exitCode).toBe(0);
		expect(fs.existsSync(marker)).toBe(false);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://safe.example/malformed-json",
		]);
	});

	// Portal callers without a compositor signature must still reach Flux.
	it("routes portal URLs to Flux when the Hyprland signature is unset", async () => {
		fs.mkdirSync(path.join(directory, "hypr", "abc123"), { recursive: true });
		const result = await run(
			JSON.stringify([
				{ class: "chromium-flux", focusHistoryID: 5 },
				{ class: "chromium-research", focusHistoryID: 1 },
			]),
			["https://recovered.example/"],
			{
				chromiumProfiles: [
					{
						id: "flux",
						class: "chromium-flux",
						monitor: "DP-1",
						default: true,
					},
					{ id: "research", class: "chromium-research", monitor: "DP-2" },
				],
				env: { HYPR_REQUIRE_SIGNATURE: "1", XDG_RUNTIME_DIR: directory },
				dropEnv: ["HYPRLAND_INSTANCE_SIGNATURE"],
			},
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://recovered.example/",
		]);
	});

	it("launches Flux directly outside Hyprland, including KDE", async () => {
		const urls = [
			"https://example.test/one path",
			"https://example.test/two?q=$HOME",
		];
		const result = await run("[]", urls, {
			env: { HYPRLAND_INSTANCE_SIGNATURE: "", XDG_RUNTIME_DIR: directory },
		});
		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual(["flux-wrapper", ...urls]);
	});

	// Mutation caught: accepting jq's partial stdout after a parse failure can send
	// URLs to DeFi based on malformed client data instead of taking the Flux fallback.
	it("falls back to Flux when valid client JSON has malformed trailing data", async () => {
		const result = await run(
			`${JSON.stringify([
				{ class: "chromium-defi", focusHistoryID: 0 },
			])} trailing-garbage`,
			["https://safe.example/trailing-data"],
		);

		expect(result.exitCode).toBe(0);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://safe.example/trailing-data",
		]);
	});

	it("reveals special:browser-flux and focuses the existing window before opening a link", async () => {
		const dispatchLog = path.join(directory, "dispatch.log");
		const result = await run(
			JSON.stringify([
				{ class: "chromium-flux", address: "0xold", focusHistoryID: 5 },
				{
					class: "chromium-flux",
					address: "0xrecent",
					focusHistoryID: 2,
					workspace: { name: "special:browser-flux" },
				},
			]),
			["https://example.test/from-link"],
			{
				env: {
					HYPR_DISPATCH_LOG: dispatchLog,
					HYPR_MONITORS: JSON.stringify([
						{ name: "DP-1", focused: true, specialWorkspace: { name: "" } },
					]),
				},
			},
		);

		expect(result.exitCode).toBe(0);
		expect(fs.readFileSync(dispatchLog, "utf8").trim().split("\n")).toEqual([
			'hl.dsp.workspace.toggle_special("browser-flux")',
			'hl.dsp.focus({ window = "address:0xrecent" })',
		]);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://example.test/from-link",
		]);
	});

	it("does not hide special:browser-flux when it is already visible on the focused monitor", async () => {
		const dispatchLog = path.join(directory, "dispatch.log");
		const result = await run(
			JSON.stringify([
				{
					class: "chromium-flux",
					address: "0xrecent",
					focusHistoryID: 1,
					workspace: { name: "special:browser-flux" },
				},
			]),
			["https://example.test/already-open"],
			{
				env: {
					HYPR_DISPATCH_LOG: dispatchLog,
					HYPR_MONITORS: JSON.stringify([
						{
							name: "DP-1",
							focused: true,
							specialWorkspace: { name: "special:browser-flux" },
						},
					]),
				},
			},
		);

		expect(result.exitCode).toBe(0);
		expect(fs.readFileSync(dispatchLog, "utf8").trim().split("\n")).toEqual([
			'hl.dsp.focus({ window = "address:0xrecent" })',
		]);
		expect(forwardedArguments()).toEqual([
			...fluxLaunch(),
			"https://example.test/already-open",
		]);
	});
});

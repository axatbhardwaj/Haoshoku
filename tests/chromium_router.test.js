import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncMimeappsConfig } from "../src/helpers/configure_mimeapps.js";

const projectRoot = path.join(import.meta.dir, "..");
const browserRouter = path.join(
	projectRoot,
	"configs",
	"scripts",
	"haoshoku-browser",
);
const fluxScript = path.join(
	projectRoot,
	"configs",
	"scripts",
	"haoshoku-chromium-flux",
);
const omarchyLaunchBrowser = "/usr/share/omarchy/bin/omarchy-launch-browser";
const omarchyDefaultBrowser =
	"/usr/share/omarchy/bin/omarchy-cmd-default-browser";

describe("haoshoku-browser Ardia routing and Brave Origin fallback", () => {
	let directory;
	let call;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-chromium-"));
		call = path.join(directory, "special-workspace-call");
		// Desktop hosts deploy workspaces.lua; worker tests remove it.
		fs.mkdirSync(path.join(directory, ".config", "hypr", "haoshoku"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(directory, ".config", "hypr", "haoshoku", "workspaces.lua"),
			"",
		);
		// Never discover a real browser, even on a host with Ardia installed.
		for (const tool of ["bash", "dirname", "head", "id", "jq", "ls", "touch"]) {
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
		{ chromiumProfiles, env: extraEnv = {}, dropEnv = [] } = {},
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
		const proc = Bun.spawn(["bash", browserRouter, ...urls], {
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
printf '%s\\0' ardia "$@" > "$ROUTER_CALL"
`,
				{ mode: 0o755 },
			);
		});

		it("reveals the focused monitor's overlay and focuses the most recent Ardia before launch", async () => {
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
				'hl.dsp.workspace.toggle_special("browser-flux")',
				'hl.dsp.focus({ window = "address:0x5" })',
				"ardia fixture",
			]);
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
		// The repo's sibling haoshoku-chromium-flux wins over the PATH mock.
		expect(forwardedArguments()).toEqual([...fluxLaunch(), ...urls]);
	});

	// Mutation caught: a bare `exec haoshoku-chromium-flux` exits 127 when a
	// portal or systemd unit runs the router with ~/.local/bin off PATH.
	it("runs the sibling Flux wrapper when PATH excludes the script directory", async () => {
		const localBin = path.join(directory, "local-bin");
		fs.mkdirSync(localBin);
		const router = path.join(localBin, "haoshoku-browser");
		fs.copyFileSync(browserRouter, router);
		fs.chmodSync(router, 0o755);
		fs.renameSync(
			path.join(directory, "haoshoku-chromium-flux"),
			path.join(localBin, "haoshoku-chromium-flux"),
		);
		const proc = Bun.spawn(["bash", router, "https://example.test/"], {
			env: {
				HOME: directory,
				HYPRLAND_INSTANCE_SIGNATURE: "",
				PATH: directory,
				ROUTER_CALL: call,
				XDG_RUNTIME_DIR: directory,
			},
		});

		expect(await proc.exited).toBe(0);
		expect(forwardedArguments()).toEqual([
			"flux-wrapper",
			"https://example.test/",
		]);
	});

	// Mutation caught: [[ -x ]] matches a 0755 directory and exits 126 instead of
	// falling back to haoshoku-chromium-flux on PATH.
	it("falls back to PATH when sibling Flux helper is a directory or symlink to one", async () => {
		for (const kind of ["directory", "symlink-to-directory"]) {
			const localBin = path.join(directory, `local-bin-${kind}`);
			fs.mkdirSync(localBin);
			const router = path.join(localBin, "haoshoku-browser");
			fs.copyFileSync(browserRouter, router);
			fs.chmodSync(router, 0o755);
			const sibling = path.join(localBin, "haoshoku-chromium-flux");
			if (kind === "directory") {
				fs.mkdirSync(sibling, { mode: 0o755 });
			} else {
				const targetDir = path.join(directory, "flux-target-dir");
				fs.mkdirSync(targetDir, { mode: 0o755 });
				fs.symlinkSync(targetDir, sibling);
			}
			fs.rmSync(call, { force: true });

			const proc = Bun.spawn(["bash", router, `https://example.test/${kind}`], {
				env: {
					HOME: directory,
					HYPRLAND_INSTANCE_SIGNATURE: "",
					PATH: directory,
					ROUTER_CALL: call,
					XDG_RUNTIME_DIR: directory,
				},
			});

			expect(await proc.exited).toBe(0);
			expect(forwardedArguments()).toEqual([
				"flux-wrapper",
				`https://example.test/${kind}`,
			]);
		}
	});

	it("follows a symlinked sibling Flux wrapper and rejects a profiles directory cleanly", async () => {
		const localBin = path.join(directory, "local-bin-symlink");
		fs.mkdirSync(localBin);
		const router = path.join(localBin, "haoshoku-browser");
		fs.copyFileSync(browserRouter, router);
		fs.chmodSync(router, 0o755);
		const realFlux = path.join(directory, "real-flux-wrapper");
		fs.renameSync(path.join(directory, "haoshoku-chromium-flux"), realFlux);
		fs.symlinkSync(realFlux, path.join(localBin, "haoshoku-chromium-flux"));
		fs.mkdirSync(path.join(localBin, "haoshoku-chromium-profiles"), {
			mode: 0o755,
		});

		const outsideHypr = Bun.spawn(
			["bash", router, "https://example.test/symlink"],
			{
				env: {
					HOME: directory,
					HYPRLAND_INSTANCE_SIGNATURE: "",
					PATH: directory,
					ROUTER_CALL: call,
					XDG_RUNTIME_DIR: directory,
				},
			},
		);
		expect(await outsideHypr.exited).toBe(0);
		expect(forwardedArguments()).toEqual([
			"flux-wrapper",
			"https://example.test/symlink",
		]);

		const insideHypr = Bun.spawn(
			["bash", router, "https://example.test/profiles-dir"],
			{
				env: {
					HOME: directory,
					HYPRLAND_INSTANCE_SIGNATURE: "sig-test",
					PATH: directory,
					ROUTER_CALL: call,
					XDG_RUNTIME_DIR: directory,
				},
				stderr: "pipe",
			},
		);
		expect(await insideHypr.exited).toBe(1);
		expect(await new Response(insideHypr.stderr).text()).toContain(
			"missing haoshoku-chromium-profiles helper",
		);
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

	// Mutation caught: omarchy-launch-browser matches edge/[Ll]adybird against
	// an expanded Exec= path, turning --private into --inprivate or
	// --temporary-profile instead of --incognito.
	it("normalizes Omarchy private-mode aliases to --incognito before --", async () => {
		for (const flag of ["--inprivate", "--temporary-profile"]) {
			fs.rmSync(call, { force: true });
			const result = await run("[]", [
				flag,
				"https://example.test/private",
				"--",
				"--inprivate",
				"--temporary-profile",
			]);
			expect(result.exitCode).toBe(0);
			expect(forwardedArguments()).toEqual([
				...fluxLaunch(),
				"--incognito",
				"https://example.test/private",
				"--",
				"--inprivate",
				"--temporary-profile",
			]);
		}
	});

	it.skipIf(
		!fs.existsSync(omarchyLaunchBrowser) ||
			!fs.existsSync(omarchyDefaultBrowser),
	)(
		"keeps --incognito through real omarchy-launch-browser for edge/ladybird homes",
		async () => {
			const stubBin = path.join(directory, "omarchy-stubs");
			fs.mkdirSync(stubBin, { recursive: true });
			for (const tool of [
				"bash",
				"basename",
				"date",
				"dirname",
				"grep",
				"head",
				"id",
				"ls",
			]) {
				fs.symlinkSync(Bun.which(tool), path.join(stubBin, tool));
			}
			fs.symlinkSync(
				omarchyDefaultBrowser,
				path.join(stubBin, "omarchy-cmd-default-browser"),
			);
			fs.writeFileSync(
				path.join(stubBin, "omarchy-cmd-browser-handoff"),
				"#!/usr/bin/env bash\nexit 1\n",
				{ mode: 0o755 },
			);
			fs.writeFileSync(
				path.join(stubBin, "systemd-run"),
				'#!/usr/bin/env bash\nwhile [[ $# -gt 0 ]]; do\n  case "$1" in\n    --user|--quiet|--collect) shift ;;\n    --unit=*|--property=*) shift ;;\n    *) break ;;\n  esac\ndone\nexec "$@"\n',
				{ mode: 0o755 },
			);
			fs.writeFileSync(
				path.join(stubBin, "uwsm-app"),
				`#!/usr/bin/env bash\n[[ "\${1:-}" == "--" ]] && shift\nexec "$@"\n`,
				{ mode: 0o755 },
			);
			fs.writeFileSync(
				path.join(stubBin, "brave-origin"),
				'#!/usr/bin/env bash\nprintf \'%s\\0\' "$@" > "$ROUTER_CALL"\n',
				{ mode: 0o755 },
			);
			const empty = path.join(directory, "empty-xdg");
			fs.mkdirSync(empty, { recursive: true });

			for (const homeName of ["plain", "hedgehog", "ladybird"]) {
				const home = path.join(directory, homeName);
				const localBin = path.join(home, ".local", "bin");
				fs.mkdirSync(localBin, { recursive: true });
				for (const [src, dest] of [
					[browserRouter, path.join(localBin, "haoshoku-browser")],
					[fluxScript, path.join(localBin, "haoshoku-chromium-flux")],
				]) {
					fs.copyFileSync(src, dest);
					fs.chmodSync(dest, 0o755);
				}
				await syncMimeappsConfig({ home, projectRoot });
				fs.rmSync(call, { force: true });

				const proc = Bun.spawn(
					[
						"bash",
						omarchyLaunchBrowser,
						"--private",
						`https://example.test/${homeName}`,
					],
					{
						env: {
							HOME: home,
							HYPRLAND_INSTANCE_SIGNATURE: "",
							PATH: stubBin,
							ROUTER_CALL: call,
							XDG_CONFIG_DIRS: empty,
							XDG_CONFIG_HOME: path.join(home, ".config"),
							XDG_DATA_DIRS: empty,
							XDG_DATA_HOME: path.join(home, ".local", "share"),
							XDG_RUNTIME_DIR: directory,
						},
					},
				);
				expect(await proc.exited).toBe(0);
				expect(forwardedArguments()).toEqual([
					`--user-data-dir=${home}/.config/brave-haoshoku/flux`,
					"--class=chromium-flux",
					"--incognito",
					`https://example.test/${homeName}`,
				]);
			}
		},
	);
});

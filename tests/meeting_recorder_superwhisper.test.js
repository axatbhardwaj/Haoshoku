import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	configureOmarchyPlugins,
	ensureMeetingRecorderSuperwhisperAction,
} from "../src/helpers/configure_omarchy_plugins.js";

const SCRIPT_PATH = path.join(
	import.meta.dir,
	"..",
	"configs",
	"scripts",
	"haoshoku-meeting-superwhisper",
);

const tempRoots = [];
afterEach(() => {
	while (tempRoots.length > 0) {
		fs.rmSync(tempRoots.pop(), { recursive: true, force: true });
	}
});

function makeTempDir(prefix) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

describe("Meeting Recorder Superwhisper action", () => {
	it("transcribes single-file audio.ogg and preserves transcript.md", async () => {
		const root = makeTempDir("haoshoku-sw-single-");
		const binDir = path.join(root, "bin");
		const meetingDir = path.join(root, "meeting");
		fs.mkdirSync(binDir, { recursive: true });
		fs.mkdirSync(meetingDir, { recursive: true });
		fs.writeFileSync(path.join(meetingDir, "audio.ogg"), "fake-ogg");
		fs.writeFileSync(path.join(meetingDir, "transcript.md"), "original");
		const swLog = path.join(root, "sw.log");
		fs.writeFileSync(
			path.join(binDir, "superwhisper"),
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$SW_LOG"
echo "Hello from Superwhisper."
`,
			{ mode: 0o755 },
		);

		const proc = Bun.spawn(["bash", SCRIPT_PATH, meetingDir], {
			env: {
				...process.env,
				PATH: `${binDir}:${process.env.PATH}`,
				SW_LOG: swLog,
				MEETING_DIR: meetingDir,
				MEETING_AUDIO: path.join(meetingDir, "audio.ogg"),
				MEETING_TITLE: "Weekly Sync",
				MEETING_DATE: "2026-12-07 13:30",
				WAYLAND_DISPLAY: "",
			},
			stdout: "pipe",
			stderr: "pipe",
		});

		expect(await proc.exited).toBe(0);
		expect((await new Response(proc.stdout).text()).trim()).toBe(
			"Saved superwhisper-transcript.md",
		);
		expect(fs.readFileSync(swLog, "utf8").trim()).toBe(
			`transcribe ${path.join(meetingDir, "audio.ogg")}`,
		);
		expect(
			fs.readFileSync(path.join(meetingDir, "transcript.md"), "utf8"),
		).toBe("original");
		expect(
			fs.readFileSync(
				path.join(meetingDir, "superwhisper-transcript.md"),
				"utf8",
			),
		).toBe("# Weekly Sync (Superwhisper)\n\nDate: 2026-12-07 13:30\n\nHello from Superwhisper.\n");
	});

	it("mixes separate mic.ogg and computer.ogg tracks with ffmpeg before transcribing", async () => {
		const root = makeTempDir("haoshoku-sw-dual-");
		const binDir = path.join(root, "bin");
		const meetingDir = path.join(root, "meeting");
		fs.mkdirSync(binDir, { recursive: true });
		fs.mkdirSync(meetingDir, { recursive: true });
		fs.writeFileSync(path.join(meetingDir, "mic.ogg"), "fake-mic");
		fs.writeFileSync(path.join(meetingDir, "computer.ogg"), "fake-comp");
		const ffLog = path.join(root, "ff.log");
		const swLog = path.join(root, "sw.log");
		fs.writeFileSync(
			path.join(binDir, "ffmpeg"),
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FF_LOG"
touch "\${@: -1}"
`,
			{ mode: 0o755 },
		);
		fs.writeFileSync(
			path.join(binDir, "superwhisper"),
			`#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$SW_LOG"
echo "Both tracks transcribed."
`,
			{ mode: 0o755 },
		);

		const proc = Bun.spawn(["bash", SCRIPT_PATH, meetingDir], {
			env: {
				...process.env,
				PATH: `${binDir}:${process.env.PATH}`,
				FF_LOG: ffLog,
				SW_LOG: swLog,
				MEETING_DIR: meetingDir,
				MEETING_AUDIO: path.join(meetingDir, "mic.ogg"),
				WAYLAND_DISPLAY: "",
			},
			stdout: "pipe",
			stderr: "pipe",
		});

		expect(await proc.exited).toBe(0);
		expect(fs.readFileSync(ffLog, "utf8")).toContain("amix=inputs=2");
		const swCall = fs.readFileSync(swLog, "utf8").trim();
		expect(swCall).toMatch(/^transcribe .*\.wav$/);
		const tempWav = swCall.replace(/^transcribe /, "");
		expect(fs.existsSync(tempWav)).toBe(false);
	});

	it("writes config.toml idempotently while preserving existing user settings", () => {
		const home = makeTempDir("haoshoku-sw-cfg-");
		const configDir = path.join(home, ".config", "omarchy-meeting-recorder");
		const configPath = path.join(configDir, "config.toml");
		fs.mkdirSync(configDir, { recursive: true });
		fs.writeFileSync(configPath, 'model = "large-v3-turbo"\n', "utf8");

		const first = ensureMeetingRecorderSuperwhisperAction({ home });
		const second = ensureMeetingRecorderSuperwhisperAction({ home });

		expect(first.changed).toBe(true);
		expect(second.changed).toBe(false);
		expect(fs.readFileSync(configPath, "utf8")).toBe(
			'model = "large-v3-turbo"\n\n[[action]]\nname = "Transcribe with Superwhisper"\ncommand = "haoshoku-meeting-superwhisper"\n',
		);
	});

	it("wires the Superwhisper action when configureOmarchyPlugins reconciles Meeting Recorder", async () => {
		const home = makeTempDir("haoshoku-sw-plugins-");
		const result = await configureOmarchyPlugins({
			manifest: [
				{
					id: "jankeesvw.meeting-recorder",
					localPath: "/usr/share/omarchy-meeting-recorder/plugin",
					manualAuth: null,
				},
			],
			home,
			versionResult: { exitCode: 0, stdout: "Omarchy 4.6.0\n" },
			runCommandImpl: async () => ({
				exitCode: 0,
				stdout: JSON.stringify([
					{ id: "omarchy.menu", enabled: true },
					{ id: "jankeesvw.meeting-recorder", enabled: true },
				]),
			}),
			logImpl: {
				info() {},
				success() {},
				warning() {},
				error() {},
			},
		});

		expect(result.alreadyReady).toEqual(["jankeesvw.meeting-recorder"]);
		const configPath = path.join(
			home,
			".config",
			"omarchy-meeting-recorder",
			"config.toml",
		);
		expect(fs.readFileSync(configPath, "utf8")).toContain(
			'command = "haoshoku-meeting-superwhisper"',
		);
	});
});

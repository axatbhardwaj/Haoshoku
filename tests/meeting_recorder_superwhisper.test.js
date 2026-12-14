import { afterEach, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrateMeetingRecorderConfig } from "../src/helpers/migrate_meeting_recorder_config.js";

const homes = [];
afterEach(() => {
	for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true });
});

const action =
	'[[action]]\nname = "Transcribe with Superwhisper"\ncommand = "haoshoku-meeting-superwhisper"\n';
const app = "omarchy-meeting-recorder";

function fixture(config) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "recorder-"));
	homes.push(home);
	const file = path.join(home, ".config", app, "config.toml");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	if (config) fs.writeFileSync(file, config);
	const read = () => fs.readFileSync(file, "utf8");
	const run = () => migrateMeetingRecorderConfig(home, fs);
	return { home, file, read, run };
}

it("retires the old meeting helper without invoking Superwhisper", () => {
	const { home } = fixture();
	const marker = path.join(home, "called");
	fs.writeFileSync(
		path.join(home, "superwhisper"),
		`#!/bin/sh\necho called > "${marker}"\necho transcript\n`,
		{ mode: 0o755 },
	);
	fs.writeFileSync(path.join(home, "audio.ogg"), "audio");
	const script = path.resolve(
		import.meta.dir,
		"../configs/scripts/haoshoku-meeting-superwhisper",
	);
	const result = Bun.spawnSync(["/bin/bash", script, home], {
		env: { PATH: home, HOME: home },
	});
	expect(fs.existsSync(marker)).toBe(false);
	expect(result.exitCode).not.toBe(0);
	expect(result.stderr.toString()).toContain("retired");
});

it("keeps the Superwhisper model and removes only the managed action, once", () => {
	const personal =
		'[[action]]\nname = "Mine"\ncommand = "haoshoku-meeting-superwhisper --custom"\n';
	const extra = `${action}auto = true\n`;
	const other = '[other]\nmodel = "superwhisper"\n';
	const original = `model = "superwhisper" # previous\n${personal}${action}${extra}${other}`;
	const { run, read, file } = fixture(original.replaceAll("\n", "\r\n"));
	for (let i = 0; i < 2; i++) {
		run();
		expect(read()).toBe(
			(
				'model = "superwhisper" # previous\n' +
				personal +
				extra +
				other
			).replaceAll("\n", "\r\n"),
		);
	}
	const backups = fs
		.readdirSync(path.dirname(file))
		.filter((x) => x.startsWith("config.toml.bak."));
	expect(backups).toHaveLength(1);
	expect(
		fs.readFileSync(path.join(path.dirname(file), backups[0]), "utf8"),
	).toBe(original.replaceAll("\n", "\r\n"));
});

it("keeps local choices and user commands and leaves missing configs absent", () => {
	const config =
		'model = "/usr/share/custom.bin"\n# superwhisper\n' +
		action.replace("Transcribe with Superwhisper", "Mine");
	const { run, read } = fixture(config);
	run();
	expect(read()).toBe(config);
	const clean = fixture();
	clean.run();
	expect(fs.existsSync(clean.file)).toBe(false);
});

it("does not rewrite a linked config or silently report success", () => {
	const { home, file, run } = fixture();
	const custom = path.join(home, "mine");
	fs.writeFileSync(custom, action);
	fs.symlinkSync(custom, file);
	expect(run).toThrow("config.toml");
	expect(fs.readFileSync(custom, "utf8")).toBe(action);
});

it("leaves ambiguous multiline TOML strings intact", () => {
	const config = `notes = """\n${action}[[other]]\n"""\n`;
	const { run, read } = fixture(config);
	expect(run).toThrow("multiline");
	expect(read()).toBe(config);
});

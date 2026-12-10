import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.join(
	import.meta.dir,
	"..",
	"configs",
	"scripts",
	"haoshoku-default-browser",
);

let directory;
let commandDirectory;
let callLog;

beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-browser-default-"));
	commandDirectory = path.join(directory, "bin");
	callLog = path.join(directory, "calls");
	fs.mkdirSync(commandDirectory);

	// Real xdg-settings verifies through the desktop-specific mimeapps list
	// (e.g. Omarchy's hyprland-mimeapps.list) and exits 4 on mismatch.
	const guards = {
		"xdg-settings":
			'if [ -n "${BROWSER+set}" ] || [ -n "$XDG_CURRENT_DESKTOP" ]; then exit 4; fi\n',
		"xdg-mime": "",
	};
	for (const [command, guard] of Object.entries(guards)) {
		const executable = path.join(commandDirectory, command);
		fs.writeFileSync(
			executable,
			`#!/bin/sh\nprintf '%s' '${command}' >> "$CALL_LOG"\nprintf ' %s' "$@" >> "$CALL_LOG"\nprintf '\\n' >> "$CALL_LOG"\n${guard}`,
		);
		fs.chmodSync(executable, 0o755);
	}
});

afterEach(() => {
	fs.rmSync(directory, { recursive: true, force: true });
});

describe("haoshoku-default-browser login repair", () => {
	it("registers the Haoshoku router for every browser URL association under a Hyprland session", () => {
		const result = spawnSync(SCRIPT, [], {
			env: {
				...process.env,
				BROWSER: "/fake/browser",
				CALL_LOG: callLog,
				XDG_CURRENT_DESKTOP: "Hyprland",
				PATH: `${commandDirectory}:/usr/bin`,
			},
			encoding: "utf8",
		});

		expect(result.status).toBe(0);
		expect(fs.readFileSync(callLog, "utf8")).toBe(
			[
				"xdg-settings set default-web-browser haoshoku-browser.desktop",
				"xdg-mime default haoshoku-browser.desktop text/html",
				"xdg-mime default haoshoku-browser.desktop x-scheme-handler/http",
				"xdg-mime default haoshoku-browser.desktop x-scheme-handler/https",
				"xdg-mime default haoshoku-browser.desktop x-scheme-handler/about",
				"xdg-mime default haoshoku-browser.desktop x-scheme-handler/unknown",
				"",
			].join("\n"),
		);
	});
});

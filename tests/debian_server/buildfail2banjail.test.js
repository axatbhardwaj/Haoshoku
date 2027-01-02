import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
	buildFail2banJail,
	configureFail2ban,
} from "../../src/os_scripts/debian_server.js";

describe("buildFail2banJail", () => {
	const jail = buildFail2banJail();

	it("declares the [sshd] jail block", () => {
		expect(jail).toContain("[sshd]");
	});

	it("uses the systemd backend (Debian 12+ has no rsyslog/auth.log by default)", () => {
		expect(jail).toMatch(/^\s*backend\s*=\s*systemd\s*$/m);
	});

	it("keeps logpath = /var/log/auth.log (systemd backend ignores it)", () => {
		expect(jail).toMatch(/logpath\s*=\s*\/var\/log\/auth\.log/);
	});

	it("enables the jail", () => {
		expect(jail).toMatch(/enabled\s*=\s*true/);
	});

	it("is a pure function — repeated calls return identical content", () => {
		expect(buildFail2banJail()).toBe(jail);
	});
});

describe("configureFail2ban", () => {
	let tmpDir;
	const logger = { info: mock(), warning: mock(), success: mock() };

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(homedir(), "fail2ban staging "));
		logger.info.mockClear();
		logger.warning.mockClear();
		logger.success.mockClear();
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("installs a privately staged jail and removes its staging directory", async () => {
		const canary = path.join(tmpDir, "canary");
		const existingJail = path.join(tmpDir, "jail.local");
		fs.writeFileSync(canary, "preserve this file");
		fs.symlinkSync(canary, existingJail);

		const runCommandImpl = mock(async (command) => {
			if (Array.isArray(command)) {
				const stagedFile = command.at(-2);
				const stageDir = path.dirname(stagedFile);
				expect(path.dirname(stageDir)).toBe(tmpDir);
				expect(path.basename(stageDir)).toMatch(/^haoshoku-fail2ban-/);
				expect(path.basename(stagedFile)).toBe("jail.local");
				expect(fs.statSync(stageDir).mode & 0o777).toBe(0o700);
				expect(fs.statSync(stagedFile).mode & 0o777).toBe(0o600);
				expect(fs.readFileSync(stagedFile, "utf8")).toBe(buildFail2banJail());
			}
			return true;
		});

		await configureFail2ban({ tmpDir, runCommandImpl, logger });

		const stagedFile = runCommandImpl.mock.calls[0][0].at(-2);
		expect(runCommandImpl.mock.calls).toEqual([
			[
				[
					"sudo",
					"install",
					"-o",
					"root",
					"-g",
					"root",
					"-m",
					"0644",
					stagedFile,
					"/etc/fail2ban/jail.local",
				],
			],
			["sudo systemctl enable fail2ban"],
			["sudo systemctl restart fail2ban"],
		]);
		expect(logger.success).toHaveBeenCalledTimes(1);
		expect(fs.readFileSync(canary, "utf8")).toBe("preserve this file");
		expect(fs.readlinkSync(existingJail)).toBe(canary);
		expect(fs.readdirSync(tmpDir).sort()).toEqual(["canary", "jail.local"]);
	});

	it("removes staging and skips service commands if installation fails", async () => {
		const runCommandImpl = mock(async () => false);

		await configureFail2ban({ tmpDir, runCommandImpl, logger });

		expect(runCommandImpl).toHaveBeenCalledTimes(1);
		expect(runCommandImpl.mock.calls[0][0].slice(0, 2)).toEqual([
			"sudo",
			"install",
		]);
		expect(logger.warning).toHaveBeenCalledTimes(1);
		expect(logger.success).not.toHaveBeenCalled();
		expect(fs.readdirSync(tmpDir)).toEqual([]);
	});
});

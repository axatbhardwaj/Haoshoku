import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { render } from "./chrome.js";

function renderWithChrome(binary) {
	const previousChrome = process.env.CHROME;
	process.env.CHROME = binary;
	try {
		return render("", { width: 1, height: 1, probe: "0" }).then(
			() => null,
			(error) => error,
		);
	} finally {
		if (previousChrome === undefined) delete process.env.CHROME;
		else process.env.CHROME = previousChrome;
	}
}

function fakeChrome(t, mode) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-chrome-"));
	const binary = path.join(dir, "chrome");
	const state = path.join(dir, "process.json");
	const terminating = path.join(dir, "terminating");
	const release = path.join(dir, "release");
	const allowedToExit = path.join(dir, "allowed-to-exit");
	fs.writeFileSync(
		binary,
		`#!/usr/bin/env node
const fs = require("node:fs");
const mode = ${JSON.stringify(mode)};
const profileFlag = "--user-data-dir=";
const profile = process.argv.find((arg) => arg.startsWith(profileFlag)).slice(profileFlag.length);
fs.mkdirSync(profile);
fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify({ profile, pid: process.pid }));
process.on("SIGTERM", () => {
	fs.writeFileSync(${JSON.stringify(terminating)}, "");
	if (mode !== "wait") return;
	setInterval(() => {
		if (!fs.existsSync(${JSON.stringify(release)})) return;
		fs.writeFileSync(${JSON.stringify(allowedToExit)}, "");
		process.exit(0);
	}, 10);
});
const chunk = Buffer.alloc(4096);
const bytes = fs.readSync(3, chunk);
if (mode === "exit") process.exit(23);
const { id } = JSON.parse(chunk.toString("utf8", 0, bytes).split("\\0")[0]);
fs.writeSync(4, JSON.stringify({ id, error: { message: "Fake render error" } }) + "\\0");
setTimeout(() => process.exit(97), 7000);
`,
		{ mode: 0o700 },
	);
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

	const processInfo = () => JSON.parse(fs.readFileSync(state, "utf8"));
	return {
		finished: renderWithChrome(binary),
		terminating,
		release,
		allowedToExit,
		profileDir: () => path.dirname(processInfo().profile),
		pid: () => processInfo().pid,
	};
}

test("keeps the profile until Chrome exits after SIGTERM", async (t) => {
	const fake = fakeChrome(t, "wait");
	try {
		while (!fs.existsSync(fake.terminating)) {
			const result = await Promise.race([fake.finished, delay(10)]);
			assert.equal(result, undefined, "render settled before Chrome exited");
		}
		assert.ok(fs.existsSync(fake.profileDir()), "profile removed before exit");
	} finally {
		fs.writeFileSync(fake.release, "");
		// Let the fake child finish even when the assertion fails on old code.
		for (let i = 0; i < 100 && !fs.existsSync(fake.allowedToExit); i++) {
			await delay(10);
		}
	}
	assert.match((await fake.finished).message, /^Fake render error$/);
	assert.ok(!fs.existsSync(fake.profileDir()), "profile left after exit");
});

test("cleans up after Chrome already exited", async (t) => {
	const fake = fakeChrome(t, "exit");
	assert.match((await fake.finished).message, /Chrome exited early \(23\)/);
	assert.ok(!fs.existsSync(fake.profileDir()), "profile left after early exit");
});

test("forces a stuck Chrome to exit before cleanup", async (t) => {
	const fake = fakeChrome(t, "ignore");
	assert.match((await fake.finished).message, /^Fake render error$/);
	assert.ok(fs.existsSync(fake.terminating), "Chrome did not receive SIGTERM");
	assert.throws(() => process.kill(fake.pid(), 0), { code: "ESRCH" });
	assert.ok(
		!fs.existsSync(fake.profileDir()),
		"profile left after forced exit",
	);
});

test("cleans up when Chrome fails to start", async (t) => {
	const parent = fs.mkdtempSync(path.join(os.tmpdir(), "fake-chrome-start-"));
	t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
	t.mock.method(os, "tmpdir", () => parent);

	const error = await renderWithChrome(path.join(parent, "missing-chrome"));
	assert.equal(error.code, "ENOENT");
	assert.deepEqual(fs.readdirSync(parent), []);
});

test("preserves the render error when profile removal also fails", async (t) => {
	const fake = fakeChrome(t, "exit");
	const removalError = new Error("Cannot remove disposable profile");
	const remove = fs.promises.rm;
	t.mock.method(fs.promises, "rm", (dir, options) => {
		if (dir !== fake.profileDir()) return remove(dir, options);
		assert.ok(options.maxRetries > 0 && options.maxRetries < Infinity);
		throw removalError;
	});

	const error = await fake.finished;
	const profile = fake.profileDir();
	t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
	assert.ok(error instanceof AggregateError);
	assert.match(error.errors[0].message, /Chrome exited early \(23\)/);
	assert.equal(error.errors[1], removalError);
});

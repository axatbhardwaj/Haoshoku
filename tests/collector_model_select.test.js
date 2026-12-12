import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installUserScripts } from "../src/helpers/install_user_scripts.js";

// Use a custom provider instance to catch accidental lookups by instance ID.
const tasks = { antigravity: "a", grok: "g", claudeAgent: "b", codex: "c" };
const models = {
	antigravity: ["gemini-4-neon", "thought_level"],
	claudeAgent: ["claude-opus-5-5", "effort"],
	codex: ["gpt-6.3-astra", "reasoningEffort"],
};
let home, db, script, picker, config, file;

beforeEach(async () => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "collector-"));
	await installUserScripts({ home });
	script = path.join(home, ".local/bin/collector-model-select");
	picker = path.join(home, ".local/bin/axstack-quota");
	config = path.join(home, ".config/collector-model-select.json");
	file = path.join(home, ".t3/userdata/statev2.sqlite");
	fs.mkdirSync(path.dirname(config), { recursive: true });
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(config, JSON.stringify(tasks));
	db = new Database(file);
	db.run(`CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, enabled INTEGER,
		next_run_at TEXT, updated_at TEXT, model_selection_json TEXT DEFAULT 'unchanged')`);
	for (const id of [...Object.values(tasks), "other"]) {
		const on = ["g", "other"].includes(id);
		db.run("INSERT INTO scheduled_tasks VALUES (?, ?, ?, 'old', 'unchanged')", [
			id,
			Number(on),
			on ? "later" : null,
		]);
	}
});

afterEach(() => {
	db.close();
	fs.rmSync(home, { recursive: true, force: true });
});

function pick(provider = "antigravity") {
	const [model, option] = models[provider];
	const options = { [option]: "medium" };
	return {
		role: "axstack-sweeper",
		action: "pick",
		target: { providerInstanceId: "custom", model, options },
		modelSelection: { provider, instanceId: "custom", model, options },
	};
}

function stub(response, status = 0) {
	const output =
		typeof response === "string" ? response : JSON.stringify(response);
	fs.writeFileSync(
		picker,
		`#!/bin/sh
[ "$#" = 4 ] && [ "$*" = "pick --role axstack-sweeper --json" ] || exit 99
echo private-diagnostic >&2
echo '${output}'
exit ${status}
`,
		{ mode: 0o755 },
	);
}

const rows = () =>
	db.query("SELECT * FROM scheduled_tasks ORDER BY task_id").all();

function run(...args) {
	const result = Bun.spawnSync([process.execPath, script, ...args], {
		env: { HOME: home, PATH: path.join(home, "empty-path") },
		cwd: home,
	});
	expect(result.stderr.toString()).toBe("");
	return { code: result.exitCode, ...JSON.parse(result.stdout.toString()) };
}

test("dry-run picks by provider without opening config or SQLite", () => {
	expect(fs.statSync(script).mode & 0o777).toBe(0o755);
	stub(pick());
	fs.unlinkSync(config);
	fs.renameSync(file, `${file}.saved`);
	expect(run("--dry-run")).toMatchObject({
		code: 0,
		dryRun: true,
		chosen: "antigravity",
		changed: [],
	});
	expect(fs.existsSync(file)).toBe(false);
});

for (const provider of Object.keys(models)) {
	test(`switches only changed schedules to ${provider} and preserves cadence on rerun`, () => {
		stub(pick(provider));
		const before = rows();
		const result = run();
		expect(result).toMatchObject({ code: 0, dryRun: false, chosen: provider });
		expect(result.changed.sort()).toEqual(
			["grok=off", `${provider}=on`].sort(),
		);
		const after = rows();
		const chosen = after.find((row) => row.task_id === tasks[provider]);
		expect(new Date(chosen.updated_at).toISOString()).toBe(chosen.updated_at);
		expect(after).toEqual(
			before.map((row) => {
				if (row.task_id === chosen.task_id)
					return {
						...row,
						enabled: 1,
						next_run_at: chosen.updated_at,
						updated_at: chosen.updated_at,
					};
				if (row.task_id === "g")
					return {
						...row,
						enabled: 0,
						next_run_at: null,
						updated_at: chosen.updated_at,
					};
				return row;
			}),
		);
		db.run("UPDATE scheduled_tasks SET next_run_at='future' WHERE task_id=?", [
			chosen.task_id,
		]);
		const rescheduled = rows();
		expect(run().changed).toEqual([]);
		expect(rows()).toEqual(rescheduled);
	});
}

test("missing, failed, held or invalid picks never change schedules or echo subprocess data", () => {
	const before = rows();
	expect(run()).toMatchObject({ code: 2, chosen: null, changed: [] });
	for (const [response, code] of [
		["not-json", 0],
		[{ action: "held", reason: "private-diagnostic" }, 2],
		[{ ...pick(), action: "held" }, 0],
		[pick(), 1],
		[{ ...pick(), role: "axstack-author" }, 0],
		[
			{ ...pick(), modelSelection: { ...pick().modelSelection, options: {} } },
			0,
		],
		[{ ...pick(), modelSelection: pick("codex").modelSelection }, 0],
		[{ ...pick(), modelSelection: { provider: "antigravity" } }, 0],
		[
			{
				...pick(),
				modelSelection: { ...pick().modelSelection, provider: "grok" },
			},
			0,
		],
	]) {
		stub(response, code);
		const result = run();
		expect(result).toMatchObject({ code: 2, chosen: null, changed: [] });
		expect(JSON.stringify(result)).not.toContain("private-diagnostic");
		expect(rows()).toEqual(before);
	}
	expect(run("--dry-run")).toMatchObject({
		code: 2,
		dryRun: true,
		changed: [],
	});
});

test("bad mappings, missing rows and mistyped flags leave enabled schedules alone", () => {
	stub(pick());
	const before = rows();
	expect(run("--dryrun").code).not.toBe(0);
	for (const mapping of [
		{ grok: "g" },
		{ ...tasks, antigravity: "missing" },
		{ ...tasks, codex: "missing" },
		{ ...tasks, codex: "a" },
		{ ...tasks, codex: "" },
		{ ...tasks, unrelated: "other" },
	]) {
		fs.writeFileSync(config, JSON.stringify(mapping));
		expect(run()).toMatchObject({ code: 2, changed: [] });
		expect(rows()).toEqual(before);
	}
});

test("rolls back a failed switch and never creates a missing database", () => {
	stub(pick());
	db.run(`CREATE TRIGGER reject_update BEFORE UPDATE ON scheduled_tasks
		WHEN OLD.task_id='g' BEGIN SELECT RAISE(ABORT, 'private-diagnostic'); END`);
	const before = rows();
	expect(run()).toMatchObject({ code: 2, changed: [] });
	expect(rows()).toEqual(before);
	fs.renameSync(file, `${file}.saved`);
	expect(run()).toMatchObject({ code: 2, changed: [] });
	expect(fs.existsSync(file)).toBe(false);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installUserScripts } from "../src/helpers/install_user_scripts.js";

const name = "collector-model-select";
let home;
beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "collector-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test("fresh installs omit the collector but still install user scripts", async () => {
	await installUserScripts({ home });
	const bin = path.join(home, ".local/bin");
	expect(fs.existsSync(path.join(bin, name))).toBe(false);
	expect(fs.statSync(path.join(bin, "haoshoku-browser")).mode & 0o777).toBe(
		0o755,
	);
	expect(
		fs.existsSync(path.resolve(import.meta.dir, "../configs/scripts", name)),
	).toBe(false);
});

test.each([
	"custom",
	"identical",
])("leaves %s collector copies untouched even with stale sources", async (kind) => {
	const source = path.join(home, "configs/scripts");
	const bin = path.join(home, ".local/bin");
	const script = path.join(bin, name);
	const config = path.join(home, ".config/collector-model-select.json");
	for (const dir of [source, bin, path.dirname(config)])
		fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(source, name), "identical");
	fs.writeFileSync(path.join(source, "other"), "other");
	fs.writeFileSync(script, kind, { mode: 0o700 });
	fs.writeFileSync(config, '{"optIn":true}');
	for (const file of [script, config]) fs.utimesSync(file, 1, 1);
	const snapshot = () =>
		[script, config].map((file) => {
			const stat = fs.statSync(file, { bigint: true });
			return [
				stat.ino,
				stat.ctimeNs,
				stat.mtimeNs,
				stat.mode,
				fs.readFileSync(file, "utf8"),
			];
		});
	const before = snapshot();
	for (let run = 0; run < 2; run++) {
		await installUserScripts({ home, projectRoot: home });
		expect(snapshot()).toEqual(before);
		expect(fs.readFileSync(path.join(bin, "other"), "utf8")).toBe("other");
	}
});

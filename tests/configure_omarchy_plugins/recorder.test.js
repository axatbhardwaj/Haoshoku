import { afterEach, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import manifest from "../../common/omarchy-plugins.json";
import { configureOmarchyPlugins } from "../../src/helpers/configure_omarchy_plugins.js";
import { makeLog, installedJson } from "./fixtures.js";

const app = "omarchy-meeting-recorder";
const id = "jankeesvw.meeting-recorder";
const legacy = `/usr/share/${app}/plugin`;
const list = "omarchy plugin list --json";
const rescan = "omarchy-shell shell rescanPlugins";
const enable = `omarchy plugin enable ${id}`;
const model = "superwhisper/models/cohere-transcribe-03-2026-Q4_K_M.gguf";
const download = "superwhisper models download cohere-transcription";
const homes = [];
afterEach(() => {
	for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true });
});

function fixture() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "recorder setup-"));
	homes.push(home);
	const link = path.join(home, ".config/omarchy/plugins", id);
	const config = path.join(home, ".config", app, "config.toml");
	const bin = path.join(home, ".local/bin", app);
	const share = path.join(home, ".local/share");
	const mime = path.join(share, "mime");
	fs.mkdirSync(path.dirname(path.join(share, model)), { recursive: true });
	fs.writeFileSync(path.join(share, model), "installed");
	const calls = [];
	const cargoPaths = [];
	const rescans = [];
	const { lines, logImpl } = makeLog();
	const run = ({
		snapshot = installedJson([id]),
		fail,
		wrongHead = false,
	} = {}) => {
		calls.length = 0;
		let pin;
		return configureOmarchyPlugins({
			home,
			env: { HOME: home, PATH: "/usr/bin", OMARCHY_PATH: "/shim" },
			logImpl,
			manifest: manifest.filter((plugin) => plugin.id === id),
			versionResult: { exitCode: 0, stdout: "Omarchy 4.6.0" },
			runCommandImpl: async (argv, { cwd, env }) => {
				const cmd = argv.join(" ");
				calls.push(cmd);
				if (cmd === rescan) rescans.push(env);
				if (fail && cmd.startsWith(fail))
					return { exitCode: 2, stderr: "fixture error" };
				if (cmd === list) return { exitCode: 0, stdout: snapshot };
				if (argv[1] === "fetch") pin = argv.at(-1);
				if (argv[1] === "rev-parse")
					return {
						exitCode: 0,
						stdout: wrongHead ? "bad revision" : `${pin}\n`,
					};
				if (argv[0] === "cargo") {
					cargoPaths.push(env.PATH);
					for (const dir of ["target/release", "plugin", "data"])
						fs.mkdirSync(path.join(cwd, dir), { recursive: true });
					for (const asset of [
						`target/release/${app}`,
						`data/${app}.desktop`,
						`data/${app}.xml`,
						"plugin/Widget.qml",
					])
						fs.writeFileSync(path.join(cwd, asset), asset, { mode: 0o755 });
					fs.writeFileSync(
						path.join(cwd, "plugin/manifest.json"),
						JSON.stringify({ id }),
					);
				}
				return { exitCode: 0, stdout: "" };
			},
		});
	};
	fs.mkdirSync(path.dirname(link), { recursive: true });
	return {
		home,
		link,
		config,
		bin,
		share,
		mime,
		run,
		calls,
		lines,
		cargoPaths,
		rescans,
	};
}

it("builds the verified fork and registers user assets before enabling it", async () => {
	const { link, config, bin, share, mime, run, calls } = fixture();
	const result = await run({ snapshot: installedJson([]) });
	expect(result.installed).toEqual([id]);
	expect(calls).toEqual([
		list,
		"git init",
		expect.stringMatching(
			/^git fetch --depth=1 https:\/\/github\.com\/axatbhardwaj\/omarchy-meeting-recorder\.git [a-f0-9]{40}$/,
		),
		"git checkout --detach FETCH_HEAD",
		"git rev-parse HEAD",
		"cargo build --release --locked",
		`update-mime-database ${mime}`,
		`xdg-mime default ${app}.desktop application/x-omarchy-meeting`,
		rescan,
		enable,
	]);
	expect(fs.readFileSync(bin, "utf8")).toBe(`target/release/${app}`);
	expect(fs.statSync(bin).mode & 0o777).toBe(0o755);
	expect(
		fs.readFileSync(path.join(share, "applications", `${app}.desktop`), "utf8"),
	).toBe(`data/${app}.desktop`);
	expect(
		fs.readFileSync(path.join(mime, "packages", `${app}.xml`), "utf8"),
	).toBe(`data/${app}.xml`);
	expect(fs.readFileSync(path.join(link, "Widget.qml"), "utf8")).toBe(
		"plugin/Widget.qml",
	);
	expect(fs.existsSync(config)).toBe(false);
});

it("switches the old link and keeps Superwhisper selected even when enabled, then reuses the build", async () => {
	const { link, config, bin, run, calls } = fixture();
	fs.symlinkSync(legacy, link);
	fs.mkdirSync(path.dirname(config), { recursive: true });
	fs.writeFileSync(config, 'model = "superwhisper"\n');
	expect((await run()).failed).toEqual([]);
	expect(fs.readlinkSync(link)).not.toBe(legacy);
	expect(calls.at(-1)).toBe(rescan);
	expect(fs.readFileSync(config, "utf8")).toBe('model = "superwhisper"\n');
	expect((await run()).alreadyReady).toEqual([id]);
	expect(calls).toEqual([list]);
	fs.unlinkSync(bin);
	expect(
		(await run({ snapshot: installedJson([], { disabled: [id] }) })).enabled,
	).toEqual([id]);
	expect(fs.existsSync(bin)).toBe(true);
	expect(calls).not.toContain("cargo build --release --locked");
	expect(calls.at(-1)).toBe(enable);
});

it.each([
	"[]",
	'[{"id":"omarchy.menu","enabled":true},null]',
])("does no work for an untrusted snapshot %s", async (snapshot) => {
	const { run, calls, share } = fixture();
	expect((await run({ snapshot })).snapshotUnavailable).toBe(true);
	expect(calls).toEqual([list]);
	expect(fs.existsSync(path.join(share, "../lib/haoshoku"))).toBe(false);
});

it.each([
	"git fetch",
	"git checkout",
	"wrong head",
	"cargo build",
])("does not replace legacy files after %s failure", async (fail) => {
	const { run, link, bin, calls, lines, config } = fixture();
	fs.symlinkSync(legacy, link);
	fs.mkdirSync(path.dirname(config), { recursive: true });
	fs.writeFileSync(config, 'model = "superwhisper"');
	expect(
		(await run({ fail, wrongHead: fail === "wrong head" })).failed,
	).toEqual([id]);
	if (fail !== "cargo build")
		expect(calls).not.toContain("cargo build --release --locked");
	expect(fs.readlinkSync(link)).toBe(legacy);
	expect(fs.existsSync(bin)).toBe(false);
	expect(fs.readFileSync(config, "utf8")).toBe('model = "superwhisper"');
	expect(lines.warning.join(" ")).toContain(id);
});

it.each([
	"update-mime-database",
	"xdg-mime",
	rescan,
])("reports %s failures and retries without rebuilding", async (fail) => {
	const { run, calls, lines } = fixture();
	expect((await run({ fail })).failed).toEqual([id]);
	expect(lines.warning.join(" ")).toContain("fixture error");
	expect((await run()).failed).toEqual([]);
	expect(calls.some((cmd) => cmd.startsWith(fail))).toBe(true);
	expect(calls).not.toContain("cargo build --release --locked");
});

it("refuses a personal plugin symlink or binary", async () => {
	const { run, link, bin } = fixture();
	fs.symlinkSync("/mine", link);
	expect((await run()).failed).toEqual([id]);
	expect(fs.readlinkSync(link)).toBe("/mine");
	fs.unlinkSync(link);
	fs.mkdirSync(path.dirname(bin), { recursive: true });
	fs.writeFileSync(bin, "mine");
	expect((await run()).failed).toEqual([id]);
	expect(fs.readFileSync(bin, "utf8")).toBe("mine");
});

it("refuses a cached release redirected to an unrelated directory", async () => {
	const { run, bin, calls } = fixture();
	expect((await run()).failed).toEqual([]);
	const release = path.dirname(fs.readlinkSync(bin));
	const moved = `${release}-moved`;
	fs.renameSync(release, moved);
	fs.symlinkSync(moved, release);
	expect((await run()).failed).toEqual([id]);
	expect(calls).toEqual([list]);
});

it("requests only missing Cohere weights and never switches dictation", async () => {
	const { share, run, calls, config } = fixture();
	fs.unlinkSync(path.join(share, model));
	expect((await run()).failed).toEqual([]);
	expect(calls.filter((cmd) => cmd.startsWith("superwhisper"))).toEqual([
		download,
	]);
	fs.mkdirSync(path.dirname(config), { recursive: true });
	fs.writeFileSync(config, 'model = "small.en"\n');
	expect((await run()).failed).toEqual([]);
	expect(calls).toEqual([list]);
});

it("survives the binary installer's Haoshoku directory swap", async () => {
	const { share, run, bin, link, calls } = fixture();
	const install = path.join(share, "haoshoku");
	const previous = path.join(share, ".haoshoku.previous");
	fs.mkdirSync(previous);
	fs.symlinkSync(previous, install);
	expect((await run()).failed).toEqual([]);
	fs.unlinkSync(install);
	const next = path.join(share, ".haoshoku.next");
	fs.mkdirSync(next);
	fs.symlinkSync(next, install);
	fs.rmSync(previous, { recursive: true });
	expect(fs.existsSync(bin)).toBe(true);
	expect(fs.existsSync(link)).toBe(true);
	expect((await run()).failed).toEqual([]);
	expect(calls).toEqual([list]);
});

it("finds cargo installed by rustup in the current setup process", async () => {
	const { home, run, cargoPaths } = fixture();
	expect((await run()).failed).toEqual([]);
	expect(cargoPaths[0].split(":")).toContain(path.join(home, ".cargo/bin"));
	expect(cargoPaths[0].split(":")).toContain("/usr/bin");
});

it("keeps the fork registered and warns if the model download fails", async () => {
	const { link, config, share, run, calls, lines, bin } = fixture();
	fs.unlinkSync(path.join(share, model));
	fs.symlinkSync(legacy, link);
	fs.mkdirSync(path.dirname(config), { recursive: true });
	fs.writeFileSync(
		config,
		'model = "superwhisper"\n[[action]]\nname = "Transcribe with Superwhisper"\ncommand = "haoshoku-meeting-superwhisper"\n',
	);
	expect(
		(await run({ snapshot: installedJson([]), fail: download })).installed,
	).toEqual([id]);
	expect(fs.existsSync(bin)).toBe(true);
	expect(fs.readlinkSync(link)).not.toBe(legacy);
	expect(fs.readFileSync(config, "utf8")).toBe('model = "superwhisper"\n');
	expect(calls.indexOf(rescan)).toBeLessThan(calls.indexOf(download));
	expect(lines.warning.join(" ")).toContain(download);
	expect((await run()).failed).toEqual([]);
	expect(calls).toEqual([list, download]);
});

it("isolates Cargo overrides and guards both fresh and cached rescans", async () => {
	const { run, rescans } = fixture();
	for (let i = 0; i < 2; ++i)
		expect((await run({ snapshot: installedJson([]) })).installed).toEqual([
			id,
		]);
	expect(rescans).toHaveLength(2);
	for (const env of rescans) {
		expect(env.OMARCHY_PATH).toBe("/usr/share/omarchy");
		expect(env.PATH).toBe("/usr/bin");
		expect(env.CARGO_TARGET_DIR).toBeUndefined();
	}
});

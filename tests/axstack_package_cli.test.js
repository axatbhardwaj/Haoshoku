import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const cli = path.resolve(import.meta.dir, "../haoshoku.js");

function verifyPackageFlags(state) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "package cli-"));
	try {
		const home = path.join(root, "home");
		const write = (file, contents) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, contents);
		};
		const xdg =
			state === "explicit" ? { XDG_STATE_HOME: path.join(root, "state") } : {};
		const logs = path.join(
			xdg.XDG_STATE_HOME ?? path.join(home, ".local/state"),
			"haoshoku/logs",
		);
		// Fill the retention window so even a single new run would prune a log.
		for (let day = 10; day < 30; day++)
			write(path.join(logs, `2025-01-${day}T00-00-00.000Z.log`), `keep ${day}`);
		const logNames = () => fs.readdirSync(logs).sort();
		const logChanges = [];
		const assets = [
			".claude/settings.json",
			".codex/config.toml",
			".agents/skills/axstack/roles.json",
			".t3/userdata/settings.json",
			".t3/userdata/desktop-settings.json",
			".local/share/axstack-now/keep",
			".local/bin/axnet-load",
			".config/haoshoku/fleet-routing.json",
			".codex/AGENTS.md",
		];
		for (const file of assets)
			write(path.join(home, file), '{"statusLine":"keep","optIn":true}');
		const snapshot = () =>
			fs
				.readdirSync(home, { recursive: true })
				.sort()
				.map((file) => {
					const full = path.join(home, file);
					const stat = fs.lstatSync(full);
					return [
						file,
						stat.mode,
						stat.mtimeMs,
						stat.isFile() && fs.readFileSync(full, "utf8"),
					];
				});
		const before = snapshot();
		const metadata = {
			name: "axstack",
			version: "3.0.0",
			bin: { axstack: "./bin/axstack.js" },
		};
		write(path.join(root, "package/package.json"), JSON.stringify(metadata));
		write(
			path.join(root, "package/bin/axstack.js"),
			`
			import fs from "node:fs";
			fs.appendFileSync(process.env.TRACE, JSON.stringify(process.argv.slice(2))+"\\n");
			console.log(process.env.REPORTED ?? "3.0.0");
		`,
		);
		const tar = Bun.spawnSync(["tar", "-czf", "fixture.tgz", "package"], {
			cwd: root,
		});
		expect(tar.exitCode).toBe(0);
		const archive = path.join(root, "fixture.tgz");
		const dist = {
			tarball: "https://fixture.invalid/package.tgz",
			integrity:
				"sha512-" +
				createHash("sha512").update(fs.readFileSync(archive)).digest("base64"),
		};
		const preload = path.join(root, "registry.js");
		write(
			preload,
			`
			globalThis.fetch = async url => {
				if(url==="https://registry.npmjs.org/axstack/latest")return Response.json(${JSON.stringify({ ...metadata, dist })});
				if(url==="${dist.tarball}")return new Response(Bun.file(${JSON.stringify(archive)}));
				throw Error("unexpected request");
			};
		`,
		);
		const trace = path.join(root, "calls");
		const run = (flag, reported = "3.0.0", status = 0) => {
			const prior = logNames();
			const child = Bun.spawnSync(
				[process.execPath, "--preload", preload, cli, flag],
				{
					env: {
						HOME: home,
						PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
						TMPDIR: root,
						BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
						BUN_INSTALL_CACHE_DIR: path.join(root, "cache"),
						...xdg,
						TRACE: trace,
						REPORTED: reported,
					},
				},
			);
			const output = child.stdout.toString() + child.stderr.toString();
			expect(child.exitCode, output).toBe(status);
			const current = logNames();
			logChanges.push({
				flag,
				created: current.filter((name) => !prior.includes(name)),
				pruned: prior.filter((name) => !current.includes(name)),
			});
			return output;
		};
		expect(run("--axstack")).toContain("Axstack package");
		const installed = snapshot();
		expect(run("--axstack-check")).toContain("Axstack package");
		run("--axstack-check", "3.0.01", 1);
		run("--axstack");
		expect(
			logChanges.filter(
				({ created, pruned }) => created.length || pruned.length,
			),
		).toEqual([]);
		expect(
			installed.filter(
				([file]) =>
					!file.startsWith(".local/share/axstack/") &&
					![
						".local/share/axstack",
						".local/bin/axstack",
						".local/bin",
						".local/share",
					].includes(file),
			),
		).toEqual(
			before.filter(([file]) => ![".local/bin", ".local/share"].includes(file)),
		);
		expect(snapshot()).toEqual(installed);
		expect(fs.readFileSync(trace, "utf8")).toBe('["--version"]\n'.repeat(4));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

test.each(["default", "explicit"])(
	"package install, checks and rerun preserve %s state logs and unrelated files",
	verifyPackageFlags,
);

test("help limits both Axstack flags to the package", () => {
	const help = Bun.spawnSync([process.execPath, cli, "--help"])
		.stdout.toString()
		.replace(/\s+/g, " ");
	expect(help).toMatch(
		/--axstack\s+Install or update the Axstack package only/,
	);
	expect(help).toMatch(/--axstack-check\s+Verify the Axstack package only/);
});

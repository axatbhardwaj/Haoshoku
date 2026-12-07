import { afterAll, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { certFile, createExecutorStub } from "./fixtures/executor-mcp-server.js";

const cli = path.resolve(import.meta.dir, "..", "haoshoku.js");
const auth = `Bearer ${Buffer.from("disposable gateway fixture").toString("hex")}`;
const server = createExecutorStub(auth);
afterAll(() => server.stop(true));
const endpoint = `${server.url.origin}/mcp`;

function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "executor-targets-"));
	const home = path.join(root, "home");
	fs.mkdirSync(home, { mode: 0o700 });
	return {
		root,
		home,
		t3: path.join(home, ".t3/userdata/settings.json"),
		hermes: path.join(home, ".hermes/config.yaml"),
		claude: path.join(home, ".claude.json"),
		codex: path.join(home, ".codex/config.toml"),
		env: {
			...process.env,
			HOME: home,
			T3CODE_HOME: "",
			HERMES_HOME: "",
			CODEX_HOME: "",
			CLAUDE_CONFIG_DIR: undefined,
			XDG_CONFIG_HOME: path.join(home, "config"),
			XDG_STATE_HOME: path.join(home, "state"),
			XDG_CACHE_HOME: path.join(root, "cache"),
			EXECUTOR_AUTHORIZATION: auth,
			NODE_EXTRA_CA_CERTS: certFile,
		},
	};
}

async function run(f, args) {
	const child = Bun.spawn([process.execPath, cli, ...args], {
		env: f.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	const logs = path.join(f.env.XDG_STATE_HOME, "haoshoku/logs");
	if (fs.existsSync(logs)) {
		for (const file of fs.readdirSync(logs))
			expect(
				fs.readFileSync(path.join(logs, file), "utf8").includes(auth),
			).toBe(false);
	}
	return { code, output: stdout + stderr };
}

function seed(file, bytes) {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, bytes, { mode: 0o600 });
}

it("configures T3 MCP gateway only with --executor-targets t3 and preserves existing settings", async () => {
	const f = fixture();
	const existing = `{\n  "defaultTheme": "dark",\n  "mcpServers": {\n    "other": { "enabled": true }\n  }\n}\n`;
	seed(f.t3, existing);

	const result = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"t3",
	]);
	expect(result.code).toBe(0);
	expect(result.output).toContain("Configuration written");
	expect(result.output).toContain("T3 Code");
	expect(result.output).toContain("Executor connected");
	expect(result.output.includes(auth)).toBe(false);

	expect(fs.existsSync(f.claude)).toBe(false);
	expect(fs.existsSync(f.codex)).toBe(false);
	expect(fs.existsSync(f.hermes)).toBe(false);

	const saved = JSON.parse(fs.readFileSync(f.t3, "utf8"));
	expect(saved.defaultTheme).toBe("dark");
	expect(saved.mcpServers.other).toEqual({ enabled: true });
	expect(saved.mcpServers.executor).toEqual({
		enabled: true,
		transport: {
			type: "http",
			url: endpoint,
			headers: [
				{
					name: "Authorization",
					value: auth,
					sensitive: false,
				},
			],
		},
	});
	expect(fs.statSync(f.t3).mode & 0o777).toBe(0o600);

	// Idempotent rerun does not rewrite file
	const statBefore = fs.statSync(f.t3);
	const rerun = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets=t3",
	]);
	expect(rerun.code).toBe(0);
	expect(rerun.output).toContain("already matches");
	expect(fs.statSync(f.t3).mtimeMs).toBe(statBefore.mtimeMs);
});

it("configures Hermes YAML with --executor-targets hermes, preserving comments and sibling servers", async () => {
	const f = fixture();
	const existing = [
		"# Hermes config comment",
		"mcp_servers:",
		"  t3-io:",
		"    url: https://io.example.net/mcp",
		"    auth: oauth",
		"    enabled: true",
		"approvals:",
		"  destructive_slash_confirm: false",
		"",
	].join("\n");
	seed(f.hermes, existing);

	const result = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"hermes",
	]);
	expect(result.code).toBe(0);
	expect(result.output).toContain("Configuration written");
	expect(result.output).toContain("Hermes");
	expect(result.output.includes(auth)).toBe(false);

	const raw = fs.readFileSync(f.hermes, "utf8");
	expect(raw).toContain("# Hermes config comment");
	expect(raw).toContain("destructive_slash_confirm: false");
	const parsed = Bun.YAML.parse(raw);
	expect(parsed.mcp_servers["t3-io"]).toEqual({
		url: "https://io.example.net/mcp",
		auth: "oauth",
		enabled: true,
	});
	expect(parsed.mcp_servers.executor).toEqual({
		url: endpoint,
		headers: { Authorization: auth },
		enabled: true,
	});
	expect(fs.statSync(f.hermes).mode & 0o777).toBe(0o600);

	// Idempotent rerun
	const statBefore = fs.statSync(f.hermes);
	const rerun = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"hermes",
	]);
	expect(rerun.code).toBe(0);
	expect(rerun.output).toContain("already matches");
	expect(fs.statSync(f.hermes).mtimeMs).toBe(statBefore.mtimeMs);
});

it("configures both T3 and Hermes together and respects T3CODE_HOME and HERMES_HOME overrides", async () => {
	const f = fixture();
	const customT3 = path.join(f.root, "custom-t3");
	const customHermes = path.join(f.root, "custom-hermes");
	f.env.T3CODE_HOME = customT3;
	f.env.HERMES_HOME = customHermes;
	// Claude-only env guards must not block non-Claude targets
	f.env.CLAUDE_CONFIG_DIR = "";
	f.env.USE_STAGING_OAUTH = "1";

	const result = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"t3,hermes",
	]);
	expect(result.code).toBe(0);
	expect(result.output).toContain("T3 Code");
	expect(result.output).toContain("Hermes");

	const t3File = path.join(customT3, "userdata/settings.json");
	const hermesFile = path.join(customHermes, "config.yaml");
	expect(JSON.parse(fs.readFileSync(t3File, "utf8")).mcpServers.executor.transport.url).toBe(
		endpoint,
	);
	expect(Bun.YAML.parse(fs.readFileSync(hermesFile, "utf8")).mcp_servers.executor.url).toBe(
		endpoint,
	);
});

it("refuses conflicting existing executor entries in T3 or Hermes and leaves all files intact", async () => {
	const f = fixture();
	const conflictingT3 = JSON.stringify(
		{
			mcpServers: {
				executor: {
					enabled: true,
					transport: {
						type: "http",
						url: "https://other.example.net/mcp",
						headers: [],
					},
				},
			},
		},
		null,
		2,
	);
	seed(f.t3, conflictingT3);

	const result = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"t3,hermes",
	]);
	expect(result.code).toBe(1);
	expect(result.output).toContain("conflicts");
	expect(fs.readFileSync(f.t3, "utf8")).toBe(conflictingT3);
	expect(fs.existsSync(f.hermes)).toBe(false);
});

it("refuses inline flow-style mcp_servers in Hermes YAML conservatively", async () => {
	const f = fixture();
	const flowYaml = "mcp_servers: {}\n";
	seed(f.hermes, flowYaml);

	const result = await run(f, [
		"--executor-clients",
		endpoint,
		"--executor-targets",
		"hermes",
	]);
	expect(result.code).toBe(1);
	expect(result.output).toContain("unsupported");
	expect(fs.readFileSync(f.hermes, "utf8")).toBe(flowYaml);
});

it("rejects invalid --executor-targets values or standalone --executor-targets in preflight", async () => {
	const f = fixture();
	for (const args of [
		["--executor-clients", endpoint, "--executor-targets", "unknown"],
		["--executor-clients", endpoint, "--executor-targets", ""],
		["--executor-clients", endpoint, "--executor-targets"],
		["--executor-targets", "t3"],
	]) {
		const res = await run(f, args);
		expect(res.code).toBe(2);
	}
	expect(fs.existsSync(f.t3)).toBe(false);
	expect(fs.existsSync(f.hermes)).toBe(false);
});

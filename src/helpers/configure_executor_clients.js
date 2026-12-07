import fs from "node:fs";
import path from "node:path";
import { checkExecutorConnection } from "./executor_client_connection.js";
import {
	ExecutorClientError,
	planExecutorClientConfig,
} from "./executor_client_config.js";
import {
	inspectClientFile,
	writeClientPlans,
} from "./executor_client_files.js";

export const EXECUTOR_CLIENT_USAGE =
	"Usage: haoshoku --executor-clients <https-endpoint> [--executor-targets <t3,hermes,claude,codex>] (standalone). Export EXECUTOR_AUTHORIZATION with the complete Bearer authorization value; no credentials, query or fragment in the HTTPS URL.";

export const EXECUTOR_TARGETS = ["t3", "hermes", "claude", "codex"];
export const DEFAULT_EXECUTOR_TARGETS = ["claude", "codex"];

const TARGET_LABELS = {
	t3: "T3 Code",
	hermes: "Hermes",
	claude: "Claude Code",
	codex: "Codex",
};

export function parseExecutorTargets(raw) {
	if (raw === undefined) return [...DEFAULT_EXECUTOR_TARGETS];
	if (typeof raw !== "string" || !raw.trim())
		throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
	const targets = [];
	for (const part of raw.split(",")) {
		const name = part.trim().toLowerCase();
		if (!EXECUTOR_TARGETS.includes(name))
			throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
		if (!targets.includes(name)) targets.push(name);
	}
	if (!targets.length) throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
	return targets;
}

function formatTargetList(targets) {
	const labels = targets.map((target) => TARGET_LABELS[target]);
	if (labels.length === 1) return labels[0];
	if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
	return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

function refuseLegacyClaudeConfig(configHome, fsImpl) {
	const guidance =
		"Use manual user-scope MCP setup for Claude and Codex in the intended harness environment. Both configs left intact.";
	try {
		// Inspect metadata only: never read or adopt a legacy secret-bearing file.
		fsImpl.lstatSync(path.join(configHome, ".config.json"));
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw new ExecutorClientError(
			`Cannot inspect Claude config layout. ${guidance}`,
		);
	}
	throw new ExecutorClientError(
		`Claude legacy .config.json layout is unsupported. ${guidance}`,
	);
}

export function validateExecutorClientInput(endpoint, env = process.env) {
	if (
		typeof endpoint !== "string" ||
		!/^https:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/.test(endpoint)
	)
		throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
	let url;
	try {
		url = new URL(endpoint);
	} catch {
		throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
	}
	if (
		url.username ||
		url.password ||
		url.hostname.includes("*") ||
		url.hash ||
		url.search
	)
		throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
	if (!/^Bearer [A-Za-z0-9._~+/-]+=*$/.test(env.EXECUTOR_AUTHORIZATION || ""))
		throw new ExecutorClientError(
			"Set nonempty EXECUTOR_AUTHORIZATION to the complete Bearer authorization value, then retry. No configuration written.",
		);
	return url.href;
}

export async function configureExecutorClients(
	endpoint,
	{
		targets = DEFAULT_EXECUTOR_TARGETS,
		env = process.env,
		fsImpl = fs,
		print = console.log,
		fetchImpl = fetch,
	} = {},
) {
	try {
		const url = validateExecutorClientInput(endpoint, env);
		const resolvedTargets = Array.isArray(targets)
			? targets
			: parseExecutorTargets(targets);
		if (!env.HOME || !path.isAbsolute(env.HOME))
			throw new ExecutorClientError(
				"Use an absolute HOME for the intended agent user.",
			);
		const targetEntries = [];
		for (const target of resolvedTargets) {
			if (target === "claude") {
				if (env.CLAUDE_CONFIG_DIR === "")
					throw new ExecutorClientError(
						"Unset empty CLAUDE_CONFIG_DIR to use the default home, or supply an absolute config home, then retry. Both configs left intact.",
					);
				if (
					env.CLAUDE_CODE_CUSTOM_OAUTH_URL ||
					env.USE_STAGING_OAUTH ||
					env.USE_LOCAL_OAUTH
				)
					throw new ExecutorClientError(
						"Claude OAuth environment is unsupported. Use manual user-scope MCP setup for Claude and Codex in the intended harness environment. Both configs left intact.",
					);
				const claude = env.CLAUDE_CONFIG_DIR
					? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")
					: path.join(env.HOME, ".claude.json");
				targetEntries.push(["Claude Code", claude]);
			} else if (target === "codex") {
				const codex = path.join(
					env.CODEX_HOME || path.join(env.HOME, ".codex"),
					"config.toml",
				);
				targetEntries.push(["Codex", codex]);
			} else if (target === "t3") {
				const t3 = path.join(
					env.T3CODE_HOME || path.join(env.HOME, ".t3"),
					"userdata",
					"settings.json",
				);
				targetEntries.push(["T3 Code", t3]);
			} else if (target === "hermes") {
				const hermes = path.join(
					env.HERMES_HOME || path.join(env.HOME, ".hermes"),
					"config.yaml",
				);
				targetEntries.push(["Hermes", hermes]);
			} else {
				throw new ExecutorClientError(EXECUTOR_CLIENT_USAGE);
			}
		}
		if (targetEntries.some(([, file]) => !path.isAbsolute(file)))
			throw new ExecutorClientError("Use absolute harness config homes.");
		if (resolvedTargets.includes("claude")) {
			refuseLegacyClaudeConfig(
				env.CLAUDE_CONFIG_DIR || path.join(env.HOME, ".claude"),
				fsImpl,
			);
		}
		const plans = targetEntries.map(([client, file]) => {
			const plan = inspectClientFile(file, fsImpl);
			return {
				...plan,
				content: planExecutorClientConfig(
					client,
					plan.original?.toString("utf8") ?? null,
					url,
					env.EXECUTOR_AUTHORIZATION,
				),
			};
		});
		writeClientPlans(plans, fsImpl);
		const changed = plans.some(
			(plan) => plan.content !== plan.original?.toString("utf8"),
		);
		print(
			`${changed ? "Configuration written" : "Configuration already matches"} for ${formatTargetList(resolvedTargets)}; Authorization saved in private client configs.`,
		);
		try {
			await checkExecutorConnection(url, env.EXECUTOR_AUTHORIZATION, fetchImpl);
			print(
				"Executor connected (authenticated MCP initialize); tool and integration access not verified.",
			);
			return true;
		} catch {
			print(
				"Executor connection failed; client configs saved. Check the endpoint, authorization and network, then retry.",
			);
			return false;
		}
	} catch (error) {
		print(
			!(error instanceof ExecutorClientError)
				? "Client setup incomplete; inspect config paths and permissions, then retry."
				: error.message,
		);
		return false;
	}
}

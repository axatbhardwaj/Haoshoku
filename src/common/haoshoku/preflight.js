import { detectOS } from "../cli_utils.js";
import * as clients from "../../helpers/configure_executor_clients.js";
import * as server from "../../helpers/configure_executor_server.js";

// Validate raw Executor arguments before Commander or run-log creation.
export default function preflightExecutorArgs(argv = process.argv.slice(2)) {
	const clientArgs = argv;
	const clientMode = clientArgs.some(
		(arg) => arg.split("=")[0] === "--executor-clients",
	);
	const targetsMode = clientArgs.some(
		(arg) => arg.split("=")[0] === "--executor-targets",
	);
	let clientEndpoint;
	let clientTargets;
	if (
		(clientMode || targetsMode) &&
		!clientArgs.some((arg) => ["--help", "-h"].includes(arg))
	) {
		try {
			if (!clientMode) throw new Error(clients.EXECUTOR_CLIENT_USAGE);
			let rawEndpoint;
			let rawTargets;
			let sawEndpoint = false;
			let sawTargets = false;
			for (let i = 0; i < clientArgs.length; i++) {
				const arg = clientArgs[i];
				if (arg === "--executor-clients") {
					if (sawEndpoint || i + 1 >= clientArgs.length)
						throw new Error(clients.EXECUTOR_CLIENT_USAGE);
					rawEndpoint = clientArgs[++i];
					sawEndpoint = true;
				} else if (arg.startsWith("--executor-clients=")) {
					if (sawEndpoint) throw new Error(clients.EXECUTOR_CLIENT_USAGE);
					rawEndpoint = arg.slice("--executor-clients=".length);
					sawEndpoint = true;
				} else if (arg === "--executor-targets") {
					if (sawTargets || i + 1 >= clientArgs.length)
						throw new Error(clients.EXECUTOR_CLIENT_USAGE);
					rawTargets = clientArgs[++i];
					sawTargets = true;
				} else if (arg.startsWith("--executor-targets=")) {
					if (sawTargets) throw new Error(clients.EXECUTOR_CLIENT_USAGE);
					rawTargets = arg.slice("--executor-targets=".length);
					sawTargets = true;
				} else {
					throw new Error(clients.EXECUTOR_CLIENT_USAGE);
				}
			}
			clientTargets = clients.parseExecutorTargets(rawTargets);
			clientEndpoint = clients.validateExecutorClientInput(rawEndpoint);
		} catch (error) {
			console.error(error.message);
			process.exit(2);
		}
	}

	const executorArgs = argv;
	const executorIndex = executorArgs.findIndex(
		(arg) => arg.split("=")[0] === "--server-executor",
	);
	let executorOrigin;
	if (executorIndex !== -1 && !executorArgs.includes("--help")) {
		const flag = executorArgs[executorIndex];
		const value = flag.includes("=")
			? flag.slice(flag.indexOf("=") + 1)
			: executorArgs[executorIndex + 1];
		executorOrigin = server.parseExecutorOrigin(value);
		const extra = executorArgs.some(
			(arg, index) =>
				index !== executorIndex &&
				index !== executorIndex + (flag.includes("=") ? 0 : 1) &&
				!arg.startsWith("-") &&
				executorArgs[index - 1] !== "--os",
		);
		if (
			!executorOrigin ||
			extra ||
			executorArgs.filter((arg) => arg.split("=")[0] === "--server-executor")
				.length !== 1
		) {
			console.error(
				"Usage: haoshoku --server-executor <https-origin>. Supply HTTPS, a host and optional port only; no credentials, paths, query or fragment.",
			);
			process.exit(2);
		}
		const osOption = executorArgs.find((arg) => arg.startsWith("--os="));
		const explicitOS = osOption
			? osOption.slice(5)
			: executorArgs.includes("--os")
				? executorArgs[executorArgs.indexOf("--os") + 1]
				: undefined;
		if (
			detectOS() !== "debian-server" ||
			(explicitOS !== undefined && explicitOS !== "debian-server")
		) {
			console.error(
				"--server-executor requires a Debian-family host; configure external DNS/TLS/nginx first.",
			);
			process.exit(2);
		}
	}

	return {
		clientMode,
		clientEndpoint,
		clientTargets,
		executorIndex,
		executorOrigin,
	};
}

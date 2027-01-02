import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";

export const T3_VERSION_FLOOR = "0.1.0";
export const SERVICE_ACTIVE_COMMAND =
	"systemctl --user is-active --quiet t3code.service";
const SERVE_STATUS_COMMAND = "tailscale serve status --json";
export const READINESS_ATTEMPTS = 30;
const READINESS_INTERVAL_MS = 2000;
const HTTPS_TIMEOUT_MS = 5000;
const DEFAULT_SERVE_PORT = 443;
const SERVICE_DROP_IN_DIR = ".config/systemd/user/t3code.service.d";
export const SERVE_DROP_IN = "axstack-tailscale.conf";

export function shellQuote(value) {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

export function parseT3Version(output) {
	const version = (output ?? "").trim().replace(/^(?:t3 v|v)/, "");
	return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
		version,
	)
		? version
		: null;
}

export function meetsT3Floor(output) {
	const version = parseT3Version(output);
	return (
		version !== null &&
		!version.split("+", 1)[0].includes("-") &&
		Bun.semver.order(version, T3_VERSION_FLOOR) >= 0
	);
}

// CLI and service update channels are derived from the installed version upstream.
// Desktop uses a separate `latest`/`nightly` preference (checked by preflight).
export async function latestT3Stable() {
	const response = await fetch("https://registry.npmjs.org/t3/latest", {
		signal: AbortSignal.timeout(10000),
		redirect: "error",
	});
	if (!response.ok)
		throw new Error(`T3 stable registry returned ${response.status}`);
	const { version } = await response.json();
	if (!meetsT3Floor(version))
		throw new Error("T3 stable registry version is invalid or below 0.1.0");
	return version;
}

export function parseJson(output) {
	try {
		return JSON.parse(output);
	} catch {
		return null;
	}
}

export async function ensureTailscaleOperator({
	user,
	probe,
	runCommandImpl,
	logger,
	retryFlag = "--server-t3-code",
}) {
	try {
		const prefs = parseJson(await probe("tailscale debug prefs"));
		if (
			!prefs ||
			typeof prefs !== "object" ||
			Array.isArray(prefs) ||
			(Object.hasOwn(prefs, "OperatorUser") &&
				typeof prefs.OperatorUser !== "string")
		) {
			throw new Error("Cannot verify Tailscale operator preferences");
		}
		if (prefs.OperatorUser === user) return true;
		if (prefs.OperatorUser) {
			logger.warning(
				`Replacing Tailscale operator ${prefs.OperatorUser} with ${user}`,
			);
		}
		if (
			!(await runCommandImpl(
				`sudo -n tailscale set --operator=${shellQuote(user)}`,
			))
		) {
			throw new Error(`Cannot set Tailscale operator to ${user}`);
		}
		const verified = parseJson(await probe("tailscale debug prefs"));
		if (verified?.OperatorUser !== user) {
			throw new Error(`Cannot verify Tailscale operator is ${user}`);
		}
		return true;
	} catch (error) {
		logger.warning(
			`Tailscale operator configuration failed: ${error.message}. Run sudo tailscale set --operator=${shellQuote(user)}, then retry haoshoku ${retryFlag}.`,
		);
		return false;
	}
}

function tailscaleHttpsUrl(config, expectedPort = DEFAULT_SERVE_PORT) {
	if (config?.TCP?.[expectedPort]?.HTTPS !== true) return null;
	const tailnetHost = new RegExp(
		`^[a-z0-9-]+\\.[a-z0-9-]+\\.ts\\.net:${expectedPort}$`,
		"i",
	);
	for (const [hostPort, web] of Object.entries(config.Web ?? {})) {
		if (
			tailnetHost.test(hostPort) &&
			web?.Handlers?.["/"]?.Proxy === "http://127.0.0.1:3773"
		) {
			return expectedPort === DEFAULT_SERVE_PORT
				? `https://${hostPort.slice(0, hostPort.lastIndexOf(":"))}`
				: `https://${hostPort}`;
		}
	}
	return null;
}

function readDropIn(file, fsImpl) {
	const unlessMissing = (read) => {
		try {
			return read();
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw error;
		}
	};
	const stat = unlessMissing(() => fsImpl.statSync(file));
	if (stat && !stat.isFile()) throw new Error(`${file} is not a regular file`);
	const content = unlessMissing(() => fsImpl.readFileSync(file, "utf8"));
	if (content === null && unlessMissing(() => fsImpl.lstatSync(file)))
		throw new Error(`${file} is a broken link`);
	return content;
}

/**
 * Resolve the Serve port and the axstack-tailscale.conf content to keep.
 * Only the lines Haoshoku documents are understood; anything else throws with
 * its line number, never its text, so setup stops before changing the file.
 */
export function resolveServeDropIn(home, defaultContent, fsImpl = fs) {
	const file = path.join(home, SERVICE_DROP_IN_DIR, SERVE_DROP_IN);
	const existing = readDropIn(file, fsImpl);
	let port = null;
	let inService = false;
	let serves = false;
	let misplaced = false;
	for (const [index, line] of (existing ?? "").split("\n").entries()) {
		const text = line.replace(/^[ \t]+|[ \t]+$/g, "");
		const stop = (reason) => {
			throw new Error(`${file} line ${index + 1} ${reason}`);
		};
		// systemd also ends lines at NUL and carriage return.
		if (text.includes("\0") || text.includes("\r") || text.endsWith("\\"))
			stop("is not recognized");
		if (text === "" || text.startsWith("#")) continue;
		if (text === "[Service]") {
			inService = true;
			continue;
		}
		const entry =
			/^Environment=("?)T3CODE_TAILSCALE_SERVE(?:=true|_PORT=([1-9]\d{0,4}))\1$/.exec(
				text,
			);
		if (!entry || Number(entry[2]) > 65535) stop("is not recognized");
		if (!inService) misplaced = true;
		if (entry[2] === undefined) serves = true;
		else if (port !== null && port !== Number(entry[2]))
			stop("sets a second Serve port");
		else port = Number(entry[2]);
	}
	return {
		servePort: port ?? DEFAULT_SERVE_PORT,
		content:
			serves && !misplaced
				? existing
				: defaultContent +
					(port === null
						? ""
						: `Environment=T3CODE_TAILSCALE_SERVE_PORT=${port}\n`),
	};
}

export function writeServiceDropIn(home, name, content, fsImpl = fs) {
	const directory = path.join(home, SERVICE_DROP_IN_DIR);
	const file = path.join(directory, name);
	try {
		if (fsImpl.readFileSync(file, "utf8") === content) return false;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	fsImpl.mkdirSync(directory, { recursive: true });
	fsImpl.writeFileSync(file, content);
	return true;
}

async function verifyT3Loopback(probe, logger, fail) {
	let listeners;
	try {
		listeners = await probe("ss -Hltn 'sport = :3773'");
	} catch {
		// ss may be absent on an otherwise ready machine.
	}
	if (!listeners) {
		logger.warning(
			"T3 bind could not be verified: ss is unavailable or reports no listeners on port 3773",
		);
		return true;
	}
	for (const line of listeners.split("\n")) {
		const local = line.trim().split(/\s+/)[3] ?? "";
		const address = local.replace(/:3773$/, "").replace(/^\[(.*)\]$/, "$1");
		if (
			!(
				address === "::1" ||
				(isIP(address) === 4 && address.startsWith("127."))
			)
		) {
			return fail(
				`T3 listener ${local || line} is not loopback. T3 must listen on 127.0.0.1 and be exposed only via Tailscale Serve.`,
			);
		}
	}
	return true;
}

export async function waitForT3Tailscale({
	probe,
	t3 = "t3",
	fetchImpl = fetch,
	sleepImpl = Bun.sleep,
	maxReadinessAttempts = READINESS_ATTEMPTS,
	logger,
	fail,
	retryFlag = "--server-t3-code",
	tailnetOnly = false,
	expectedPort = DEFAULT_SERVE_PORT,
}) {
	const attempts =
		Number.isInteger(maxReadinessAttempts) && maxReadinessAttempts > 0
			? Math.min(maxReadinessAttempts, READINESS_ATTEMPTS)
			: READINESS_ATTEMPTS;
	for (let attempt = 0; attempt < attempts; attempt++) {
		const config = parseJson(await probe(SERVE_STATUS_COMMAND));
		const url =
			tailnetOnly && Object.values(config?.AllowFunnel ?? {}).some(Boolean)
				? null
				: tailscaleHttpsUrl(config, expectedPort);
		if (url) {
			let ready = false;
			try {
				const response = await fetchImpl(url, {
					signal: AbortSignal.timeout(HTTPS_TIMEOUT_MS),
					redirect: "error",
				});
				await response.body?.cancel();
				ready = response.ok;
			} catch {
				// Serve and HTTPS certificates can take time to become available.
			}
			if (ready) {
				if (!(await verifyT3Loopback(probe, logger, fail))) return false;
				logger.success(`T3 Code service and Tailscale HTTPS are ready: ${url}`);
				logger.info(
					`Pair your phone on the same tailnet with: ${t3} pair --tailscale`,
				);
				return true;
			}
		}
		if (attempt < attempts - 1) await sleepImpl(READINESS_INTERVAL_MS);
	}
	return fail(
		`Tailscale HTTPS is not ready. Inspect ${SERVE_STATUS_COMMAND} for a tailnet HTTPS route on port ${expectedPort} to http://127.0.0.1:3773. Enable tailnet HTTPS certificates; non-root users need tailscale set --operator=$USER. Retry haoshoku ${retryFlag}.`,
	);
}

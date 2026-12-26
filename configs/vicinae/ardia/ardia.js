const { execFile } = require("node:child_process");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { promisify, TextDecoder } = require("node:util");

const exec = promisify(execFile);
const overlay = "special:browser-flux";

function safeId(value) {
	return typeof value === "string" && /^[a-z\d][a-z\d_-]{0,127}$/i.test(value);
}

function webUrl(value) {
	if (
		typeof value !== "string" ||
		!/^https?:\/\/[^/]/i.test(value) ||
		/[\s\\\p{Cc}]/u.test(value)
	) {
		return null;
	}
	let url;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	return url.username || url.password ? null : url;
}

function resultRow(row, profile, url) {
	return {
		id: row.id,
		profile,
		title:
			[row.customTitle, row.title].find(
				(title) => typeof title === "string" && title.trim(),
			) ?? url.hostname,
		host: url.hostname,
	};
}

function eligibleTab(row, profile) {
	return row?.profile === profile && row.container === null && safeId(row.id);
}

function workspaceAddress(workspace) {
	return workspace?.address || workspace?.name;
}

async function runJson(file, args, options) {
	const { stdout } = await exec(file, args, {
		encoding: "buffer",
		timeout: 8000,
		maxBuffer: 8 * 1024 * 1024,
		...options,
	});
	return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout));
}

function createArdiaClient({
	home = homedir(),
	hyprland = Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE),
	hyprctl = "/usr/bin/hyprctl",
} = {}) {
	const cli = join(
		home,
		".local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia",
	);
	const env = { ...process.env, ARDIA_TELEMETRY: "0", ARDIA_STAR_PROMPT: "0" };

	async function ardia(args, signal) {
		try {
			return await runJson(cli, [...args, "--json"], { env, signal });
		} catch (error) {
			// Child-process errors can contain the URL, search text or browser data.
			if (error.code === "ENOENT") {
				throw new Error("Install Ardia's Command Line plugin.");
			}
			throw new Error(
				"Ardia did not respond. Check the browser and Command Line plugin.",
			);
		}
	}

	function call(method, params, signal) {
		const args = ["call", method];
		if (params) args.push("--params", JSON.stringify(params));
		return ardia(args, signal);
	}

	async function resolveProfile(name, signal) {
		if (name !== "Personal" && name !== "Work") {
			throw new Error("Choose the Personal or Work Ardia command.");
		}
		const rows = await call("profiles.list", undefined, signal);
		const matches = Array.isArray(rows)
			? rows.filter((row) => row?.name === name)
			: [];
		if (matches.length !== 1 || !safeId(matches[0].id)) {
			throw new Error(`Ardia needs a single profile named ${name}.`);
		}
		return matches[0];
	}

	async function resolveBookmarkProfile(name, signal) {
		const profile = await resolveProfile(name, signal);
		// Ardia searches the underlying data store, which profiles can share.
		if (!Array.isArray(profile.sharesDataWith)) {
			throw new Error(`Could not verify the Ardia ${name} bookmark store.`);
		}
		if (profile.sharesDataWith.length) {
			throw new Error(
				`Ardia ${name} shares browser data with another profile.`,
			);
		}
		return profile.id;
	}

	async function revealOverlay(signal) {
		if (!hyprland) return;
		try {
			const clients = await runJson(hyprctl, ["-j", "clients"], {
				timeout: 1000,
				signal,
			});
			if (
				!clients.some(
					(client) =>
						client?.class === "ardia" &&
						workspaceAddress(client.workspace) === overlay,
				)
			)
				return;
			const monitors = await runJson(hyprctl, ["-j", "monitors"], {
				timeout: 1000,
				signal,
			});
			const shownOverlays = monitors.map((monitor) =>
				workspaceAddress(monitor?.specialWorkspace),
			);
			if (
				shownOverlays.length &&
				shownOverlays.every(
					(address) => typeof address === "string" && address !== overlay,
				)
			) {
				await exec(
					hyprctl,
					["dispatch", 'hl.dsp.workspace.toggle_special("browser-flux")'],
					{ timeout: 1000, signal },
				);
			}
		} catch {
			// Native Ardia focus still runs if Hyprland is unavailable.
		}
	}

	async function focus(profile, id, signal) {
		const tab = await call("tabs.get", { tab: id }, signal);
		if (!eligibleTab(tab, profile) || tab.id !== id || !webUrl(tab.url)) {
			throw new Error("That tab is no longer available in this profile.");
		}
		await revealOverlay(signal);
		signal?.throwIfAborted();
		const result = await call("tabs.focus", { tab: id }, signal);
		if (result?.ok !== true || result.focused !== true) {
			throw new Error("Ardia could not confirm focus on that tab.");
		}
	}

	async function openTab(profile, url, { activate = false, signal, failure }) {
		signal?.throwIfAborted();
		const args = ["tabs", "open", "--profile", profile];
		if (activate) args.push("--activate");
		const result = await ardia([...args, url], signal);
		const id = result?.results?.[0]?.tabs?.[0];
		if (result?.ok !== true || !safeId(id)) throw new Error(failure);
		await focus(profile, id, signal);
	}

	return {
		async listTabs(name, signal) {
			const { id: profile } = await resolveProfile(name, signal);
			const rows = await call("tabs.list", { profile }, signal);
			if (!Array.isArray(rows))
				throw new Error("Ardia returned an unexpected tab list.");
			return rows.flatMap((row) => {
				const url = webUrl(row?.url);
				return eligibleTab(row, profile) && url
					? [resultRow(row, profile, url)]
					: [];
			});
		},
		async searchBookmarks(name, query, signal) {
			const profile = await resolveBookmarkProfile(name, signal);
			const result = await call("bookmarks.search", { profile, query }, signal);
			if (!Array.isArray(result?.items))
				throw new Error("Ardia returned an unexpected bookmark list.");
			return result.items.flatMap((row) => {
				const url = webUrl(row?.url);
				return row?.kind === "url" && safeId(row.id) && url
					? [{ ...resultRow(row, profile, url), url: url.href }]
					: [];
			});
		},
		async focusTab(name, item) {
			const { id: profile } = await resolveProfile(name);
			if (item.profile !== profile || !safeId(item.id)) {
				throw new Error("The Ardia profile changed. Search again.");
			}
			await focus(profile, item.id);
		},
		async openBookmark(name, item) {
			const profile = await resolveBookmarkProfile(name);
			if (item.profile !== profile) {
				throw new Error("The Ardia profile changed. Search again.");
			}
			const url = webUrl(item.url);
			if (!url)
				throw new Error("That bookmark needs an HTTP or HTTPS address.");
			await openTab(profile, url.href, {
				activate: true,
				failure: "Ardia could not confirm that the bookmark opened.",
			});
		},
		async openGemini(signal) {
			const { id: profile } = await resolveProfile("Personal", signal);
			await openTab(profile, "https://gemini.google.com/app", {
				signal,
				failure: "Ardia could not confirm that Gemini opened.",
			});
		},
	};
}

exports.createArdiaClient = createArdiaClient;

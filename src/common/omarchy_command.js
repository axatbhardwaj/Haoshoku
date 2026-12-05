/** System Omarchy install; overrides any live shim path in the caller env. */
export const OMARCHY_PATH = "/usr/share/omarchy";

export function omarchyEnv(env = process.env) {
	return { ...env, OMARCHY_PATH };
}

/** Run an Omarchy command argv directly (no shell) with the system OMARCHY_PATH. */
export async function runOmarchy(
	argv,
	{ env = process.env, cwd, spawnImpl = Bun.spawn } = {},
) {
	const child = spawnImpl(argv, {
		env: omarchyEnv(env),
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { exitCode, stdout, stderr };
}

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const github = path.resolve(import.meta.dir, "../.github");
const workflows = path.join(github, "workflows");
const releaseWorkflows = ["publish-to-npm.yml", "release-binary.yml"];

test("CI and every setup-bun step use the same exact Bun version", () => {
	const dockerfile = readFileSync(path.join(github, "ci/Dockerfile"), "utf8");
	const version = dockerfile.match(
		/^[ \t]*FROM[ \t]+oven\/bun:(\d+\.\d+\.\d+)[ \t]+AS[ \t]+bun[ \t]*$/im,
	)?.[1];
	expect(version, "CI Dockerfile must pin oven/bun to x.y.z").toBeDefined();

	const runSuite = readFileSync(path.join(github, "ci/run-suite.sh"), "utf8");
	const suiteLines = runSuite.split(/\r?\n/).map((line) => line.trim());
	expect(suiteLines, "CI must assert the pinned Bun runtime version").toContain(
		`assert subprocess.check_output(['bun', '--version'], text=True).strip() == '${version}'`,
	);

	const workflowFiles = readdirSync(workflows).filter((name) =>
		/\.ya?ml$/.test(name),
	);
	for (const name of releaseWorkflows) {
		expect(workflowFiles, `Missing release workflow ${name}`).toContain(name);
	}
	for (const name of workflowFiles) {
		const workflow = Bun.YAML.parse(
			readFileSync(path.join(workflows, name), "utf8"),
		);
		let hasSetupBun = false;
		for (const [jobName, job] of Object.entries(workflow?.jobs ?? {})) {
			for (const step of job.steps ?? []) {
				if (!/^oven-sh\/setup-bun@/i.test(step.uses)) continue;
				hasSetupBun = true;
				expect(
					step.with?.["bun-version"],
					`${name} (${jobName}) must set bun-version to ${version}`,
				).toBe(version);
			}
		}
		if (releaseWorkflows.includes(name)) {
			expect(hasSetupBun, `${name} must use setup-bun`).toBe(true);
		}
	}
});

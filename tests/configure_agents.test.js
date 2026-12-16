import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	AGENT_TARGETS,
	backupAgentsConfig,
	syncAgentsConfig,
} from "../src/helpers/configure_agents.js";

function markdownSections(content) {
	const sections = new Map();
	const matches = [...content.matchAll(/^## (.+)$/gm)];
	for (let i = 0; i < matches.length; i += 1) {
		const heading = matches[i][1].trim();
		expect(sections.has(heading)).toBe(false);
		const bodyStart = matches[i].index + matches[i][0].length;
		const bodyEnd =
			i + 1 < matches.length ? matches[i + 1].index : content.length;
		sections.set(heading, content.slice(bodyStart, bodyEnd).trim());
	}
	return sections;
}

function sectionBullets(sectionText) {
	return sectionText
		.split(/\n(?=- )/)
		.map((entry) => entry.replace(/^- /, "").replace(/\s+/g, " ").trim())
		.filter(Boolean);
}

// Independent reviewed fixtures for the two communication sections.
const APPROVED_WORKING_WITH_ME = [
	"- Simple answers, modular code, separate concerns. KISS, YAGNI, SOLID.",
	"- Act autonomously. Use tools freely. Prefer Axstack skills like `axstack-publish` over native artifacts/sites.",
	"- Fix repeat failures at source or flag out-of-scope fixes. Test on the best real target. State gaps.",
	"- ADHD: outcome first in one line, decision/action up front. Keep simple questions short; prioritize and group longer replies under short headings. Use short bullets, one idea per bullet, **bold** key terms, numbered steps/questions/options, recommendation first with trade-off, compact comparison tables, max three lines per paragraph, and owner and next step for blockers.",
	"- Infer phone prompt intent. Clarify ambiguous names only.",
	"- Explain decisions. List options per question with (Recommended) first.",
	'- "sup"/"what\'s left": one screen with work, host, wait, owner, next step and links. Never stop silently. Flag blockers to me or driver this turn.',
	"- Handoffs: full PR/ticket/comment URLs and verbatim `t3-thread://` links.",
	"",
	"For a visual, show it inline in the reply, not behind links. For inline T3 reports, keep `html`, `body` and the outer wrapper transparent. Override the embed base background. Use a 34% theme-card tint by default. Keep text and data marks opaque. Preview before rendering. In Haoshoku run `node tests/report_glass/check.js`.",
].join("\n");

const APPROVED_SENDING_MESSAGES = [
	"- Before drafting or sending any message to people on my behalf, use the `voa-send` skill; if `voa-send` is missing or unavailable, fail closed and do not send. Approval rules still apply.",
	"- Get my explicit approval per message to people, including chat, DMs, Teams, Slack, Telegram and email. I preauthorize only factual GitHub PR review replies on my own PRs and factual Linear ticket comments on my own tickets.",
	"- Only VOA (`axat-vps` thread `bb239085-f3d0-4fef-810a-7bb408852333`) posts, replies, or DMs on Microsoft Teams; other agents draft, get approval, and hand off via `t3_thread_send`. No agent sends on Teams from its own browser session. Reading Teams stays allowed for any agent; sending does not. See Haoshoku `tests/configure_agents.test.js`.",
].join("\n");

function normalizeSection(sectionText) {
	return sectionText
		.replace(/\r\n/g, "\n")
		.split(/\n\s*\n+/)
		.flatMap((paragraph) =>
			paragraph
				.split(/\n(?=- )/)
				.map((entry) => entry.replace(/\s+/g, " ").trim())
				.filter(Boolean),
		);
}

function expectApprovedSection(actual, approved) {
	expect(normalizeSection(actual)).toEqual(normalizeSection(approved));
}

function expectAdhdWorkingPolicy(content) {
	const sections = markdownSections(content);
	const workingSection = sections.get("Working with me") ?? "";
	const workingText = workingSection.replace(/\s+/g, " ");
	const bullets = sectionBullets(workingSection);
	const adhdBullet = bullets.find((bullet) => /^ADHD:/i.test(bullet)) ?? "";

	expect(adhdBullet).toMatch(/outcome first in one line/i);
	expect(adhdBullet).toMatch(/decision\/action up front/i);
	expect(adhdBullet).toMatch(/simple questions short/i);
	expect(adhdBullet).toMatch(
		/prioritize and group longer replies under short headings/i,
	);
	expect(adhdBullet).toMatch(/short bullets/i);
	expect(adhdBullet).toMatch(/one idea per bullet/i);
	expect(adhdBullet).toMatch(/\*\*bold\*\* key terms/);
	expect(adhdBullet).toMatch(/numbered steps\/questions\/options/i);
	expect(adhdBullet).toMatch(/recommendation first with trade-?off/i);
	expect(adhdBullet).toMatch(/compact comparison tables/i);
	expect(adhdBullet).toMatch(/max three lines per paragraph/i);
	expect(adhdBullet).toMatch(/owner and next step for blockers/i);

	expect(workingText).toMatch(
		/Simple answers, modular code, separate concerns\. KISS, YAGNI, SOLID\./,
	);
	expect(workingText).toMatch(/Act autonomously\./);
	expect(workingText).toMatch(/Fix repeat failures at source/);
	expect(workingText).toMatch(/Infer phone prompt intent\./);
	expect(workingText).toMatch(/Explain decisions\./);
	expect(workingText).toMatch(/\(Recommended\)/);
	expect(workingText).toMatch(/"sup"\/"what's left":/);
	expect(workingText).toMatch(
		/Never stop silently\. Flag blockers to me or driver this turn\./,
	);
	expect(workingText).toMatch(/Handoffs: full PR\/ticket\/comment URLs/);

	expectApprovedSection(workingSection, APPROVED_WORKING_WITH_ME);
}

function expectSendingMessagesPolicy(content) {
	const sections = markdownSections(content);
	const headings = [...sections.keys()];
	const workingIdx = headings.indexOf("Working with me");
	expect(workingIdx).toBeGreaterThanOrEqual(0);
	expect(headings[workingIdx + 1]).toBe("Sending messages");
	expect(headings[workingIdx + 2]).toBe("Merging and tooling");

	const workingWithMe = (sections.get("Working with me") ?? "").replace(
		/\s+/g,
		" ",
	);
	expect(workingWithMe).not.toMatch(/voa-send/i);
	expect(workingWithMe).not.toMatch(/explicit approval per message/i);
	expect(workingWithMe).not.toMatch(/I preauthorize only/i);
	expect(workingWithMe).not.toMatch(/Only VOA/i);
	expect(workingWithMe).not.toMatch(/Microsoft Teams/i);
	expect(workingWithMe).not.toMatch(/t3_thread_send/i);
	expect(workingWithMe).not.toMatch(/Keep messages short/i);
	expect(workingWithMe).not.toMatch(/No AI footer/i);
	expect(workingWithMe).not.toMatch(/chat Markdown/i);
	expect(workingWithMe).not.toMatch(/Brief stand-up bullets/i);
	expect(workingWithMe).not.toMatch(/Teams Tech updates/i);
	expect(workingWithMe).not.toMatch(/stand-ups/i);

	const sendingSection = sections.get("Sending messages") ?? "";
	const bullets = sectionBullets(sendingSection);
	expect(bullets).toHaveLength(3);

	const voaSendBullet =
		bullets.find((bullet) => /`voa-send`/i.test(bullet)) ?? "";
	expect(voaSendBullet).not.toBe("");
	expect(bullets.indexOf(voaSendBullet)).toBe(0);
	expect(voaSendBullet).toMatch(
		/Before drafting or sending any message to people on my behalf, use the `voa-send` skill;/i,
	);
	expect(voaSendBullet).toMatch(
		/if `voa-send` is missing or unavailable, fail closed and do not send\./i,
	);
	expect(voaSendBullet).toMatch(/Approval rules still apply\./i);

	const approvalBullet =
		bullets.find((bullet) => /explicit approval per message/i.test(bullet)) ??
		"";
	expect(bullets.indexOf(approvalBullet)).toBe(1);
	const approvalMatch = approvalBullet.match(
		/^Get my explicit approval per message to people, including chat, DMs, Teams, Slack, Telegram and email\.\s+I preauthorize only factual GitHub PR review replies on my own PRs and factual Linear ticket comments on my own tickets\.(.*)$/,
	);
	expect(approvalMatch).not.toBeNull();
	expect(approvalMatch?.[1].trim()).toBe("");
	expect(sendingSection).not.toMatch(/applies to teams/i);
	expect(sendingSection).not.toMatch(/preauthorize[^.]*teams/i);

	const teamsSenderBullet =
		bullets.find((bullet) => /Only VOA\b/i.test(bullet)) ?? "";
	expect(teamsSenderBullet).not.toBe("");
	expect(teamsSenderBullet).not.toBe(approvalBullet);
	expect(bullets.indexOf(teamsSenderBullet)).toBe(2);
	expect(teamsSenderBullet).toMatch(
		/Only VOA \(`axat-vps` thread `bb239085-f3d0-4fef-810a-7bb408852333`\) posts, replies, or DMs on Microsoft Teams; other agents draft, get approval, and hand off via `t3_thread_send`\./,
	);
	expect(teamsSenderBullet).toMatch(
		/No agent sends on Teams from its own browser session\./i,
	);
	expect(teamsSenderBullet).toMatch(
		/Reading Teams stays allowed for any agent; sending does not\./i,
	);
	expect(teamsSenderBullet).toMatch(
		/See Haoshoku `tests\/configure_agents\.test\.js`\./,
	);

	const sendingText = sendingSection.replace(/\s+/g, " ");
	expect(sendingText).not.toMatch(/Teams Tech updates/i);
	expect(sendingText).not.toMatch(/stand-ups/i);
	expect(sendingText).not.toMatch(/ready-to-paste/i);
	expect(sendingText).not.toMatch(/link dumps/i);
	expect(sendingText).not.toMatch(/No AI footer/i);

	expectApprovedSection(sendingSection, APPROVED_SENDING_MESSAGES);
}

function expectStackedPrPolicy(content) {
	const sections = markdownSections(content);
	const mergingSection = sections.get("Merging and tooling") ?? "";
	const bullets = sectionBullets(mergingSection);
	const prBullet =
		bullets.find((bullet) => /small by logical unit/i.test(bullet)) ?? "";

	expect(prBullet).toMatch(/Keep PRs\/MRs small by logical unit/i);
	expect(prBullet).toMatch(
		/separate specs\/design docs from implementation into different PRs\/MRs/i,
	);
	expect(prBullet).toMatch(
		/For dependent chunks, stack by branching each off the previous chunk's branch/i,
	);
	expect(prBullet).toMatch(
		/keep each open PR\/MR limited to that chunk plus review fixes/i,
	);
	expect(prBullet).toMatch(
		/rebase and retarget the dependent PR\/MR when its base merges/i,
	);
}

function expectProjectTrackingPolicy(
	content,
	sectionName = "MCP and tracking",
) {
	const sections = markdownSections(content);
	const trackingText = (sections.get(sectionName) ?? "").replace(/\s+/g, " ");

	expect(trackingText).toMatch(
		/For defi\.com work \(`defi-com` GitHub org\), track only in Linear via the configured `executor` MCP/i,
	);
	expect(trackingText).toMatch(
		/never create GitHub issues there for tracking, sign-offs, releases or specs/i,
	);
	expect(trackingText).toMatch(
		/For personal projects \(`axatbhardwaj\/\*`, etc\.\) and other non-`defi-com` repos, use GitHub issues, PRs or repo files, never Linear/i,
	);
	expect(trackingText).toMatch(/unclear.*ask|ask.*unclear/i);
}

describe("AGENT_TARGETS manifest", () => {
	it("covers claude, codex, opencode and antigravity without harness drift", () => {
		expect(AGENT_TARGETS).toEqual([
			{ src: "PROFILE.md", destDir: ".claude", dest: "CLAUDE.md" },
			{ src: "PROFILE.md", destDir: ".codex", dest: "AGENTS.md" },
			{
				src: "PROFILE.md",
				destDir: ".config/opencode",
				dest: "AGENTS.md",
			},
			{
				src: "PROFILE.md",
				destDir: ".gemini",
				dest: "GEMINI.md",
			},
		]);
		expect(
			fs.existsSync(
				path.join(import.meta.dir, "..", "configs/agent-profile/GEMINI.append.md"),
			),
		).toBe(false);
	});
});

describe("bundled shared agent profile", () => {
	it("retires legacy duplicate CLAUDE.md and AGENTS.md copies in configs/", () => {
		for (const retiredPath of [
			"configs/claude/CLAUDE.md",
			"configs/codex/AGENTS.md",
		]) {
			expect(
				fs.existsSync(path.join(import.meta.dir, "..", retiredPath)),
				retiredPath,
			).toBe(false);
		}
	});

	it("leaves Axstack instruction ownership to its installer", () => {
		const profile = fs.readFileSync(
			path.join(import.meta.dir, "..", "configs/agent-profile/PROFILE.md"),
			"utf8",
		);
		expect(profile).not.toContain("axstack:begin");
		expect(profile).toContain("## Merging and tooling");
		expect(profile).toContain("T3 Code orchestration");
		expect(profile).toContain("Axstack workflows");
	});

	describe("messaging, merge and review policy", () => {
		const rawProfile = fs.readFileSync(
			path.join(import.meta.dir, "..", "configs/agent-profile/PROFILE.md"),
			"utf8",
		);
		const profile = rawProfile.replace(/\s+/g, " ");

		function expectRules(...rules) {
			for (const rule of rules) expect(profile).toContain(rule);
		}

		it("requires per-message consent outside two factual updates on own work", () => {
			expectRules(
				"Before drafting or sending any message to people on my behalf, use the `voa-send` skill; if `voa-send` is missing or unavailable, fail closed and do not send. Approval rules still apply.",
				"Get my explicit approval per message to people, including chat, DMs, Teams, Slack, Telegram and email.",
				"I preauthorize only factual GitHub PR review replies on my own PRs and factual Linear ticket comments on my own tickets.",
			);
			expect(profile).not.toContain(
				"Keep messages short and plain. No AI footer, sign-off or model names.",
			);
		});

		it("defines strengthened ADHD guidance inside Working with me", () => {
			expectAdhdWorkingPolicy(rawProfile);
		});

		it("rejects unapproved private examples while allowing ordinary wrapping", () => {
			const syntheticProfile = [
				"## Working with me",
				"",
				APPROVED_WORKING_WITH_ME,
				"",
				"## Sending messages",
				"",
				APPROVED_SENDING_MESSAGES,
				"",
				"## Merging and tooling",
				"",
			].join("\n");

			expect(() => expectAdhdWorkingPolicy(syntheticProfile)).not.toThrow();
			expect(() => expectSendingMessagesPolicy(syntheticProfile)).not.toThrow();

			const workingMutations = [
				{
					target:
						"Explain decisions. List options per question with (Recommended) first.",
					replacement:
						"Explain decisions. List options per question with (Recommended) first (#999).",
				},
				{
					target: "owner and next step for blockers.",
					replacement: "owner and next step for blockers (someperson).",
				},
				{
					target: "owner and next step for blockers.",
					replacement: "owner and next step for blockers\n  (someperson).",
				},
			];
			for (const { target, replacement } of workingMutations) {
				const mutated = syntheticProfile.replace(target, replacement);
				expect(mutated).not.toBe(syntheticProfile);
				expect(() => expectAdhdWorkingPolicy(mutated)).toThrow();
			}

			const sendingMutations = [
				{
					target:
						"- Before drafting or sending any message to people on my behalf, use the `voa-send` skill; if `voa-send` is missing or unavailable, fail closed and do not send. Approval rules still apply.\n",
					replacement: "",
				},
				{
					target: "use the `voa-send` skill;",
					replacement: "prefer the `voa-send` skill when convenient;",
				},
				{
					target:
						"if `voa-send` is missing or unavailable, fail closed and do not send.",
					replacement:
						"if `voa-send` is missing or unavailable, send plain text directly.",
				},
				{
					target: "Approval rules still apply.",
					replacement: "Approval is implied once drafted.",
				},
				{
					target: "Approval rules still apply.",
					replacement: "Approval rules still apply (someperson).",
				},
				{
					target: "Approval rules still apply.",
					replacement: "Approval rules still apply\n  (someperson).",
				},
				{
					target: "comments on my own tickets.",
					replacement:
						"comments on my own tickets. Also preauthorize routine Teams replies.",
				},
				{
					target: "No agent sends on Teams from its own browser session.",
					replacement:
						"never send on Teams from another agent's browser session.",
				},
				{
					target:
						"Reading Teams stays allowed for any agent; sending does not.",
					replacement:
						"Reading Teams stays allowed for any agent; sending is allowed for urgent replies.",
				},
				{
					target: "See Haoshoku `tests/configure_agents.test.js`.",
					replacement:
						"See Haoshoku `tests/configure_agents.test.js` (e.g. DM to Person).",
				},
				{
					target: "See Haoshoku `tests/configure_agents.test.js`.",
					replacement:
						"See Haoshoku `tests/configure_agents.test.js`\n  (e.g. thread 12345).",
				},
				{
					target: "Infer phone prompt intent. Clarify ambiguous names only.",
					replacement:
						"Infer phone prompt intent. Use `voa-send` for messaging.",
				},
			];
			for (const { target, replacement } of sendingMutations) {
				const mutated = syntheticProfile.replace(target, replacement);
				expect(mutated).not.toBe(syntheticProfile);
				expect(() => expectSendingMessagesPolicy(mutated)).toThrow();
			}

			const duplicateHeading = `${syntheticProfile}\n## Sending messages\n\n- extra\n`;
			expect(() => expectSendingMessagesPolicy(duplicateHeading)).toThrow();

			const rewrappedSynthetic = syntheticProfile
				.replace(
					"List options per question with (Recommended) first.",
					"List options per question\n  with (Recommended) first.",
				)
				.replace(
					"use the `voa-send` skill; if `voa-send` is missing or unavailable,",
					"use the `voa-send` skill;\n  if `voa-send` is missing or unavailable,",
				)
				.replace(
					"Reading Teams stays allowed for any agent; sending does not.",
					"Reading Teams stays allowed for any agent;\n  sending does not.",
				)
				.replace(/\n/g, "\r\n");
			expect(rewrappedSynthetic).not.toBe(syntheticProfile);
			expect(() => expectAdhdWorkingPolicy(rewrappedSynthetic)).not.toThrow();
			expect(() =>
				expectSendingMessagesPolicy(rewrappedSynthetic),
			).not.toThrow();

			const crlfProfile = rawProfile.replace(/\r?\n/g, "\r\n");
			expect(() => expectAdhdWorkingPolicy(crlfProfile)).not.toThrow();
			expect(() => expectSendingMessagesPolicy(crlfProfile)).not.toThrow();
		});

		it("defines dedicated Sending messages rules directly after Working with me", () => {
			expectSendingMessagesPolicy(rawProfile);
		});

		it("defines small logical PR/MR and stacked-branch rules inside Merging and tooling", () => {
			expectStackedPrPolicy(rawProfile);
		});

		it("gates automatic merge on approval and verified impact", () => {
			expect(profile).not.toMatch(
				/Auto-merge my PRs on green CI|No approval waits/,
			);
			expectRules(
				"Auto-merge only authorized green own PRs below staging",
				"dev and nondeploying library main",
				"Require fresh independent approval at the exact head and base except for arming Merge Queue under the Low-only rule below",
				"Never auto-merge peer PRs",
				"targets, deployment triggers and downstream effects before setting `--effect`",
				"Investigate unknowns",
			);
		});

		it("limits the review-cap exception to verified fixes behind a human gate", () => {
			const rule =
				profile
					.split(" - ")
					.find((bullet) => bullet.startsWith("Low-only rule")) ?? "";
			expect(rule).toContain(
				"At the review cap, this applies only to authorized green own PRs below staging limited to tests/docs",
			);
			expect(rule).toContain(
				"only Low findings in tests/docs (0 High, 0 Medium)",
			);
			expect(rule).toContain("human approval must still gate Merge Queue");
			expect(rule).toContain(
				"Fix and verify all Lows, push, confirm green checks and pending human approval,",
			);
			expect(rule).toContain(
				"mark Ready and arm `--auto --merge` without waiting for Axat or another independent review round",
			);
			expect(rule).toContain(
				"Never merge directly or bypass the human gate or any other check",
			);
			expectRules(
				"Normal gates apply to production code, High or Medium findings, staging or live effects and all other cases",
			);
		});

		it("separates sensitive review from mandatory holds", () => {
			expect(profile).not.toMatch(
				/Stop at merge-ready only|Hold only for merge stops/,
			);
			expectRules(
				"Migrations, auth, secrets, money paths and prod config require enhanced review",
				"`--security` on both reviewer dispatch and `pr facts`",
				"human consent for staging or higher merges or promotions",
				"live effects including releases on any branch",
				"irreversible acts",
				"explicit repository protections and human-only credentials",
			);
		});

		it("limits standing deployment consent to verified personal projects and targets", () => {
			expectRules(
				"I give standing human consent for in-scope deployments of my personal projects like Haoshoku, including live rollouts",
				"Verify that the project and all targets are personal",
				"This consent satisfies Axstack's live deployment gate. Do not ask again. All other gates still apply.",
				"Require my explicit consent for work or official deployments and whenever ownership or targets are unclear or mixed",
			);
		});

		it("finishes safe reviews and escalates stalls automatically", () => {
			expectRules(
				"Finish safe review even after a High",
				"findings block approval and merge even with green CI",
				"fix in scope autonomously",
				"automatically runs `axstack-council`",
				"3 blind high seats",
				"a cap blocks progress, review or repair stalls",
				"a High ends review early or stalled work is adopted",
			);
		});

		it("allows one proven recovery window across PRs", () => {
			expect(profile).not.toContain("max two rounds");
			expectRules(
				"all three completed proposals and prior rounds in T3",
				"prove the repair with a regression check",
				"`--after-council` on reviewer dispatch (actual `--round`) and `pr facts`",
				"one non-renewable +2 window (2 to 4 ordinary, 3 to 5 security)",
				"restarts and replacement PRs never reset the budget",
				"On exhaustion outside the Low-only rule or continued stagnation, keep Draft evidence and open findings",
			);
		});
	});

	it("routes Notion and Linear MCP access through Executor", () => {
		const profile = fs.readFileSync(
			path.join(import.meta.dir, "..", "configs/agent-profile/PROFILE.md"),
			"utf8",
		);
		const normalized = profile.replace(/\s+/g, " ");
		expect(profile).toContain(
			"Use the configured `executor` MCP for Notion and Linear access",
		);
		expect(profile).toContain("including both\nNotion accounts.");
		expectProjectTrackingPolicy(profile);
		expect(normalized).toContain(
			"Check project lead/start date before queueing.",
		);
		expect(normalized).toContain("Backtick GitHub handles.");
		expect(normalized).toContain(
			"`In Progress` → `In Review` → `Done` with merge SHA.",
		);
		expect(normalized).toContain(
			"Ask if issue, PR or file placement is unclear.",
		);
		expect(profile).not.toMatch(/orca-linear|`orca linear/i);
	});

	it("keeps repo AGENTS.md and CLAUDE.md mirrored with the project tracking policy", () => {
		const rootDir = path.join(import.meta.dir, "..");
		const agentsMd = fs.readFileSync(path.join(rootDir, "AGENTS.md"), "utf8");
		const claudeMd = fs.readFileSync(path.join(rootDir, "CLAUDE.md"), "utf8");
		expect(claudeMd).toBe(agentsMd);
		expectProjectTrackingPolicy(agentsMd, "Planning and issue tracking");
		expect(agentsMd.replace(/\s+/g, " ")).toContain(
			"ask me before creating a planning artifact.",
		);
	});

	it("ships the glass inline-report rule and its re-runnable check", () => {
		const checkPath = "tests/report_glass/check.js";
		expect(fs.existsSync(path.join(import.meta.dir, "..", checkPath))).toBe(
			true,
		);
		const profile = fs
			.readFileSync(
				path.join(import.meta.dir, "..", "configs/agent-profile/PROFILE.md"),
				"utf8",
			)
			.replace(/\s+/g, " ");
		expect(profile).toContain(
			"show it inline in the reply, not behind links.",
		);
		for (const phrase of [
			"For inline T3 reports",
			"keep `html`, `body` and the outer wrapper transparent",
			"Use a 34% theme-card tint by default",
			"Keep text and data marks opaque",
			"Preview before rendering",
			`\`node ${checkPath}\``,
		]) {
			expect(profile).toContain(phrase);
		}
	});
});

const axstackBlock =
	"<!-- axstack:begin v1 -->\nManaged by Axstack; preserve these exact bytes.\n<!-- axstack:end -->";

describe("shared agent profile round trip", () => {
	let tmpDir;
	let srcDir;
	let home;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-agents-"));
		srcDir = path.join(tmpDir, "configs", "agent-profile");
		home = path.join(tmpDir, "home");
		fs.mkdirSync(srcDir, { recursive: true });
	});

	afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

	it("preserves each existing Axstack block across profile resyncs", async () => {
		fs.writeFileSync(path.join(srcDir, "PROFILE.md"), "UPDATED\n");
		for (const target of AGENT_TARGETS) {
			const live = path.join(home, target.destDir, target.dest);
			fs.mkdirSync(path.dirname(live), { recursive: true });
			fs.writeFileSync(live, `OLD\n\n${axstackBlock}\nOLD-TAIL`);
		}
		await syncAgentsConfig({ srcDir, home });
		for (const target of AGENT_TARGETS) {
			const live = path.join(home, target.destDir, target.dest);
			expect(fs.readFileSync(live, "utf8")).toBe(
				`UPDATED\n\n${axstackBlock}\n`,
			);
		}
		const before = AGENT_TARGETS.map((t) =>
			fs.readdirSync(path.join(home, t.destDir)),
		);
		await syncAgentsConfig({ srcDir, home });
		expect(
			AGENT_TARGETS.map((t) => fs.readdirSync(path.join(home, t.destDir))),
		).toEqual(before);
	});

	it("strips the Axstack block from shared backups without changing live bytes", async () => {
		const live = path.join(home, ".claude", "CLAUDE.md");
		fs.mkdirSync(path.dirname(live), { recursive: true });
		const original = `BEFORE\n\n${axstackBlock}\n\nAFTER\n`;
		fs.writeFileSync(live, original);
		await backupAgentsConfig({ srcDir, home });
		expect(fs.readFileSync(path.join(srcDir, "PROFILE.md"), "utf8")).toBe(
			"BEFORE\n\nAFTER\n",
		);
		expect(fs.readFileSync(live, "utf8")).toBe(original);
	});

	for (const newline of ["\n", "\r\n"]) {
		it(`keeps neighbouring profile lines separate during ${JSON.stringify(newline)} backup`, async () => {
			const live = path.join(home, ".claude", "CLAUDE.md");
			fs.mkdirSync(path.dirname(live), { recursive: true });
			const block = axstackBlock.replace(/\n/g, newline);
			const original = `A${newline}${block}${newline}B`;
			fs.writeFileSync(live, original);
			await backupAgentsConfig({ srcDir, home });
			expect(fs.readFileSync(path.join(srcDir, "PROFILE.md"), "utf8")).toBe(
				`A${newline}B`,
			);
			expect(fs.readFileSync(live, "utf8")).toBe(original);
		});
	}

	it("deploys PROFILE.md verbatim to claude, codex, opencode and antigravity", async () => {
		fs.writeFileSync(path.join(srcDir, "PROFILE.md"), "SHARED");
		await syncAgentsConfig({ srcDir, home });
		for (const target of AGENT_TARGETS) {
			expect(
				fs.readFileSync(path.join(home, target.destDir, target.dest), "utf-8"),
			).toBe("SHARED");
		}
	});

	for (const { destDir, dest } of AGENT_TARGETS) {
		const target = path.join(destDir, dest);
		it(`deploys strengthened ADHD and Sending messages rules to ${target}`, async () => {
			await syncAgentsConfig({ home });
			const deployed = fs.readFileSync(path.join(home, target), "utf8");
			expectAdhdWorkingPolicy(deployed);
			expectSendingMessagesPolicy(deployed);
		});

		it(`deploys small logical PR/MR and stacked-branch rules to ${target}`, async () => {
			await syncAgentsConfig({ home });
			const deployed = fs.readFileSync(path.join(home, target), "utf8");
			expectStackedPrPolicy(deployed);
		});

		it(`deploys defi.com Linear and personal GitHub tracking rules to ${target}`, async () => {
			await syncAgentsConfig({ home });
			const deployed = fs.readFileSync(path.join(home, target), "utf8");
			expectProjectTrackingPolicy(deployed);
		});

		it(`deploys task-scoped GitHub reviewer authorization to ${target}`, async () => {
			await syncAgentsConfig({ home });
			const deployed = fs
				.readFileSync(path.join(home, target), "utf8")
				.replace(/\s+/g, " ");
			for (const rule of [
				"Request reviews only from humans I name for the task",
				"That authorization covers related new PRs, follow-up PRs and revisions unless I narrow or revoke it",
				"Ask only if review is needed and no named human is authorized for this PR",
				"No teams (`org/team`) or bulk requests",
				"Remove unrequested CODEOWNERS reviewers",
				"Use GitHub's formal `Request review` for each authorized human as soon as the PR is ready for review",
				"After addressing review comments or pushing material changes, use `Re-request review` as soon as the PR is ready for another pass",
				"For both actions, proceed without asking again or waiting for CI",
				"Check GitHub before either action. Skip reviewers with pending requests",
				"Verify each request on GitHub afterward",
				"Comments, replies and mentions never substitute",
				"Formal review requests and re-requests are separate from messages. All message approval rules and merge gates still apply",
			]) {
				expect(deployed).toContain(rule);
			}
			expect(deployed).not.toContain("bulk or repeat requests");
			expect(deployed).not.toContain("Ask if needed but unnamed");
		});
	}

	it("deploys the bundled Executor tailnet URL to Claude and Codex", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			expect(
				fs.readFileSync(path.join(home, relativePath), "utf8"),
				relativePath,
			).toContain("https://axat-vps.tail140c22.ts.net/mcp");
		}
	});

	it("deploys the exact code-first correction rule to Claude and Codex", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			const lines = fs
				.readFileSync(path.join(home, relativePath), "utf8")
				.split("\n");
			expect(lines).toContain(
				"- When I correct the same thing twice, make it a check, test or code change that day; the rule line here points to that check. Keep prose only for authority or judgement.",
			);
			expect(lines).not.toContain(
				"- When I correct the same thing twice, write it here as one rule that day.",
			);
		}
	});

	it("deploys current fleet roles and Astra medium automation guidance", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			const deployed = fs.readFileSync(path.join(home, relativePath), "utf8");
			expect(deployed, relativePath).toContain(
				"bind `gpt-6.3-astra` with `reasoningEffort: medium` via `delegate_task`",
			);
			expect(deployed, relativePath).not.toContain("gpt-6.2-sol");
			expect(deployed, relativePath).not.toContain("bind `gpt-6.2-sol`");
			expect(deployed, relativePath).toContain(
				"Video verification stays Astra 6.3 `high`.",
			);
			expect(deployed, relativePath).toContain(
				"Frontier: `high`, except Astra 6.3 `medium` for scouts, UI testing",
			);
			expect(deployed, relativePath).toContain(
				"(browser/Playwright/UI/Android/iOS) and Teams delivery.",
			);
			expect(deployed, relativePath).not.toContain("gpt-6.1-terra");
			expect(deployed).toContain("device_open");
			expect(deployed).toContain(
				"io and axat-vps = control centers (may work locally or hand work to the workers).",
			);
			expect(deployed).toMatch(
				/control center|no real work|never hand work to another host/i,
			);
			expect(deployed).toMatch(/all five hosts/);
			for (const host of [
				"xzat@io",
				"xzat@iobook",
				"xzat@iobox",
				"xzat@iosatellite",
				"root@axat-vps",
			])
				expect(deployed).toContain(host);
			expect(deployed).not.toMatch(
				/after iosatellite is provisioned, include/i,
			);
		}
	});

	it("keeps reviewer Sol exclusion and VOA-only Teams sending", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			const deployed = fs.readFileSync(path.join(home, relativePath), "utf8");
			expect(deployed, relativePath).toContain(
				"- Reviews: high, exclude Sol and every author lab.",
			);
			expect(deployed, relativePath).toContain(
				"Only VOA (`axat-vps` thread `bb239085-f3d0-4fef-810a-7bb408852333`) posts",
			);
			expect(deployed, relativePath).toContain(
				"No agent\n  sends on Teams from its own browser session.",
			);
			expect(deployed, relativePath).toContain(
				"Reading Teams stays allowed for any agent; sending\n  does not.",
			);
		}
	});

	it("deploys quota-aware owner, driver, author and review routing", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			const deployed = fs.readFileSync(path.join(home, relativePath), "utf8");
			const quota = deployed.split("\n## Quota\n")[1]?.split("\n## ")[0] ?? "";
			const flat = quota.replace(/\s+/g, " ");
			const owners =
				quota
					.split(/\n- /)
					.map((bullet) => bullet.replace(/\s+/g, " "))
					.find((bullet) =>
						bullet.startsWith("Owners/`defaultModelSelection`"),
					) ?? "";
			expect(owners, relativePath).toMatch(/drivers and authors/);
			for (const model of [
				"`gpt-6.3-astra`",
				"`gemini-4-neon`",
				"`claude-opus-5-5`",
			])
				expect(owners, relativePath).toContain(model);
			expect(owners, relativePath).toMatch(/all regular `high`/);
			expect(flat, relativePath).toMatch(
				/eligible incumbent until another (model )?leads by 10 points/,
			);
			expect(flat, relativePath).toMatch(/session and weekly reset pace/);
			expect(flat, relativePath).toMatch(/limits/);
			expect(flat, relativePath).toMatch(/independent lab review/);
			expect(flat, relativePath).toMatch(/3-point band/);
			for (const preference of [
				/Astra for owners and drivers/,
				/Opus for implementation[,.]/,
				/Neon for performance and hard investigations/,
				/Neon for peer review/,
				/Astra for authored review/,
			])
				expect(flat, relativePath).toMatch(preference);
			expect(flat, relativePath).not.toMatch(/\bOpus\b[^.]*\bplanning\b/i);
			expect(flat, relativePath).toMatch(
				/Substantive planning defaults to Fast Council via `axstack dispatch --council`/,
			);
			for (const councilRule of [
				/planning[^.]*: 3 blind high seats, owner synthesizes,/,
				/owner synthesizes, `--judge` only on request, hold an incomplete panel\./,
			])
				expect(flat, relativePath).toMatch(councilRule);
			expect(flat, relativePath).toContain(
				"- Reviews: high, exclude Sol and every author lab.",
			);
			expect(flat, relativePath).toMatch(
				/`--purpose performance\|investigation` for drivers\/authors/,
			);
			expect(deployed, relativePath).not.toContain("--purpose planning");
			expect(deployed, relativePath).not.toMatch(
				/--purpose[\s=][^\s`]*\bplanning\b/,
			);
			expect(flat, relativePath).toMatch(/`--purpose peer` for peer reviewers/);
			expect(deployed, relativePath).not.toContain("Opus emergencies only");
			expect(deployed, relativePath).not.toContain("Astra wins ties");
			expect(deployed, relativePath).toContain(
				"- `axstack-council`: Fast Council, 3 blind high seats (Fable 5.2, Neon, Astra 6.3).",
			);
			expect(deployed, relativePath).toContain(
				"- VOA collectors, triage/status, PR auto-merger: `gemini-4-neon` medium.",
			);
		}
	});

	it("deploys the bundled T3 provider settings guidance to Claude and Codex", async () => {
		await syncAgentsConfig({ home });
		for (const relativePath of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
			const deployed = fs.readFileSync(path.join(home, relativePath), "utf8");
			expect(deployed, relativePath).toMatch(/^## T3 provider settings$/m);
			expect(deployed, relativePath).toContain("`t3-provider-fix`");
		}
	});

	it("keeps CLAUDE.md, AGENTS.md and GEMINI.md byte-for-byte identical after bundled sync", async () => {
		await syncAgentsConfig({ home });
		const claude = fs.readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8");
		const codex = fs.readFileSync(path.join(home, ".codex", "AGENTS.md"), "utf8");
		const gemini = fs.readFileSync(path.join(home, ".gemini", "GEMINI.md"), "utf8");
		expect(codex).toBe(claude);
		expect(gemini).toBe(claude);
		expect(gemini).not.toContain("## Antigravity model routing");
	});

	it("skips a second sync when every destination is already in sync", async () => {
		fs.writeFileSync(path.join(srcDir, "PROFILE.md"), "SHARED");
		await syncAgentsConfig({ srcDir, home });
		await syncAgentsConfig({ srcDir, home });
		expect(fs.existsSync(path.join(home, ".gemini", "GEMINI.md.bak"))).toBe(
			false,
		);
	});

	it("backs up a differing live file before overwriting", async () => {
		fs.writeFileSync(path.join(srcDir, "PROFILE.md"), "BUNDLE");
		const livePath = path.join(home, ".claude", "CLAUDE.md");
		fs.mkdirSync(path.dirname(livePath), { recursive: true });
		fs.writeFileSync(livePath, "LIVE");
		await syncAgentsConfig({ srcDir, home });
		expect(
			fs.readFileSync(path.join(home, ".claude", "CLAUDE.md.bak"), "utf-8"),
		).toBe("LIVE");
	});

	it("backs up the primary live profile into the bundle", async () => {
		const livePath = path.join(home, ".claude", "CLAUDE.md");
		fs.mkdirSync(path.dirname(livePath), { recursive: true });
		fs.writeFileSync(livePath, "LIVE-EDIT");
		await backupAgentsConfig({ srcDir, home });
		expect(fs.readFileSync(path.join(srcDir, "PROFILE.md"), "utf-8")).toBe(
			"LIVE-EDIT",
		);
	});

	it("makes the exact live home portable during backup", async () => {
		const livePath = path.join(home, ".claude", "CLAUDE.md");
		fs.mkdirSync(path.dirname(livePath), { recursive: true });
		fs.writeFileSync(livePath, `skill=${home}/.agents/skills/x/SKILL.md\n`);
		await backupAgentsConfig({ srcDir, home });
		expect(fs.readFileSync(path.join(srcDir, "PROFILE.md"), "utf8")).toBe(
			"skill=~/.agents/skills/x/SKILL.md\n",
		);
	});
});

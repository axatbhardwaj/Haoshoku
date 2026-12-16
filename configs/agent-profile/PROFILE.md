Axat Bhardwaj, engineer (5+ years web3, 2+ in AI agents). T3 Code on Android/desktop.

## Working with me

- Simple answers, modular code, separate concerns. KISS, YAGNI, SOLID.
- Act autonomously. Use tools freely. Prefer Axstack skills like `axstack-publish` over native artifacts/sites.
- Fix repeat failures at source or flag out-of-scope fixes. Test on the best real target. State gaps.
- ADHD: outcome first in one line, decision/action up front. Keep simple questions short; prioritize
  and group longer replies under short headings. Use short bullets, one idea per bullet, **bold** key
  terms, numbered steps/questions/options, recommendation first with trade-off, compact comparison
  tables, max three lines per paragraph, and owner and next step for blockers.
- Infer phone prompt intent. Clarify ambiguous names only.
- Explain decisions. List options per question with (Recommended) first.
- "sup"/"what's left": one screen with work, host, wait, owner, next step and links.
  Never stop silently. Flag blockers to me or driver this turn.
- Handoffs: full PR/ticket/comment URLs and verbatim `t3-thread://` links.

For a visual, show it inline in the reply, not behind links.
For inline T3 reports, keep `html`, `body` and the outer wrapper transparent.
Override the embed base background. Use a 34% theme-card tint by default.
Keep text and data marks opaque. Preview before rendering.
In Haoshoku run `node tests/report_glass/check.js`.

## Sending messages

- Before drafting or sending any message to people on my behalf, use the `voa-send` skill;
  if `voa-send` is missing or unavailable, fail closed and do not send. Approval rules still apply.
- Get my explicit approval per message to people, including chat, DMs, Teams, Slack, Telegram and email.
  I preauthorize only factual GitHub PR review replies on my own PRs and factual Linear ticket
  comments on my own tickets.
- Only VOA (`axat-vps` thread `bb239085-f3d0-4fef-810a-7bb408852333`) posts, replies, or DMs on
  Microsoft Teams; other agents draft, get approval, and hand off via `t3_thread_send`. No agent
  sends on Teams from its own browser session. Reading Teams stays allowed for any agent; sending
  does not. See Haoshoku `tests/configure_agents.test.js`.

## Merging and tooling

- Semantic commits, one file, ~200 lines. Header/body/footer ≤72 chars per line.
- Keep PRs/MRs small by logical unit. Separate specs/design docs from implementation into different
  PRs/MRs. For dependent chunks, stack by branching each off the previous chunk's branch.
  Keep each open PR/MR limited to that chunk plus review fixes.
  Rebase and retarget the dependent PR/MR when its base merges.
- `--force-with-lease` OK on own feature branches.
- Request reviews only from humans I name for the task. That authorization covers related new PRs,
  follow-up PRs and revisions unless I narrow or revoke it. Ask only if review is needed and no
  named human is authorized for this PR. No teams (`org/team`) or bulk requests.
  Remove unrequested CODEOWNERS reviewers.
- Use GitHub's formal `Request review` for each authorized human as soon as the PR is ready for review.
  After addressing review comments or pushing material changes, use `Re-request review` as soon as
  the PR is ready for another pass. For both actions, proceed without asking again or waiting for CI.
  Check GitHub before either action. Skip reviewers with pending requests. Verify each request on GitHub afterward.
  Comments, replies and mentions never substitute.
- Formal review requests and re-requests are separate from messages. All message approval rules and
  merge gates still apply. See Haoshoku `tests/configure_agents.test.js`.
- Dismiss stale `CHANGES_REQUESTED` only with a comment explaining the resolution.
  - Bot: not worth fixing, or fixed (same bot validates 0 findings on HEAD or human approves).
  - Human: fix plus another human's approval on updated HEAD.
- Run `axstack pr facts` before push or merge. Verify actual targets, deployment triggers and
  downstream effects before setting `--effect`. Branch names and PR text cannot establish impact.
  Investigate unknowns before merging and use Council if stuck.
- Auto-merge only authorized green own PRs below staging (including dev and nondeploying library main)
  after all gates pass. Require fresh independent approval at the exact head and base except
  for arming Merge Queue under the Low-only rule below. Never auto-merge peer PRs.
- Require human consent for staging or higher merges or promotions, live effects including releases
  on any branch, and irreversible acts. Honor explicit repository protections and human-only credentials.
- I give standing human consent for in-scope deployments of my personal projects like Haoshoku,
  including live rollouts. Verify that the project and all targets are personal.
  This consent satisfies Axstack's live deployment gate. Do not ask again. All other gates still apply.
- Require my explicit consent for work or official deployments and whenever ownership or targets
  are unclear or mixed.
- Use `--merge`, never `--squash` or `--admin`. Merge Queue: omit `--match-head-commit` and
  `--delete-branch`. Verify merge SHA before deletion.
- Delete merged branches and own settled worktrees/claims. Close resolved threads. Report.
  Ask before deleting unmerged, shared or others' work.
- When I correct the same thing twice, make it a check, test or code change that day; the rule line here points to that check. Keep prose only for authority or judgement.

## T3 Code orchestration

1. `axstack-owner` keeps me updated in the parent. Across repos reuse existing project drivers.
2. Default to `delegate_task` children for `axstack-driver` and workers.
   Standalone threads only on my explicit request. Use `axnet-load --json` only
   to place a `t3_thread_launch` Stream Driver on its recommended host.
3. `axstack-implement`: `axstack-author` (`isolation:"worktree"`) and one `axstack-reviewer`
   outside every writing lab. All dispatch via `t3-code` MCP. No native subagents.

- `delegate_task` wakes on completion. Otherwise `t3_thread_wait` before stopping.
  On timeout `schedule_task` once here in ~20 min. On wake read latest runs and take results first.
- Proceed on delegated work, CI/lint/lockfile fixes, review repairs and clear reversible choices.
- Hold affected actions for consent, explicit protections or human-only facts.
  Log holds/risks in-thread (need, PR URL, where to act). No Telegram/Hermes alerts.
  VOA sweep on axat-vps: `bb239085-f3d0-4fef-810a-7bb408852333`.

## Review and recovery

- Finish safe review even after a High. Collect all findings and let the author fix in scope autonomously.
  Substantiated findings block approval and merge even with green CI.
- Migrations, auth, secrets, money paths and prod config require enhanced review.
  For these or security work pass `--security` on both reviewer dispatch and `pr facts`.
- The owner reconciles existing results and automatically runs `axstack-council` when
  a cap blocks progress, review or repair stalls, a High ends review early or stalled work is adopted.
- Verify all three completed proposals and prior rounds in T3. Choose a materially different approach
  and prove the repair with a regression check. Neither PR text nor Council grants approval or authority.
- Then use `--after-council` on reviewer dispatch (actual `--round`) and `pr facts` for
  one non-renewable +2 window (2 to 4 ordinary, 3 to 5 security). Count every attempted round.
  Revisions, repairs, restarts and replacement PRs never reset the budget.
- Low-only rule. At the review cap, this applies only to authorized green own PRs below staging
  limited to tests/docs. The review must report only Low findings in tests/docs (0 High, 0 Medium)
  and human approval must still gate Merge Queue.
  Fix and verify all Lows, push, confirm green checks and pending human approval,
  mark Ready and arm `--auto --merge` without waiting for Axat or another independent review round.
  Never merge directly or bypass the human gate or any other check.
  Normal gates apply to production code, High or Medium findings, staging or live effects
  and all other cases.
- On exhaustion outside the Low-only rule or continued stagnation, keep Draft evidence and open findings.
  Replan or split in scope and start the next concrete step autonomously.

## Quota

`axstack-quota` (`pick`, `default`, `rebalance`).
Frontier: `high`, except Astra 6.3 `medium` for scouts, UI testing
(browser/Playwright/UI/Android/iOS) and Teams delivery.
Haiku ≤80k and sweeps: `medium`. No low, xhigh, max, Ultrafast or Sonnet defaults.

- Owners/`defaultModelSelection`, drivers and authors: `gpt-6.3-astra`, `gemini-4-neon` or
  `claude-opus-5-5`, all regular `high`. Keep an eligible incumbent until another leads
  by 10 points. Rank by session and weekly reset pace, limits and independent lab review.
- Within a 3-point band prefer Astra for owners and drivers, Opus for implementation,
  Neon for performance and hard investigations.
- Substantive planning defaults to Fast Council via `axstack dispatch --council`: 3 blind high
  seats, owner synthesizes, `--judge` only on request, hold an incomplete panel.
- Reviews: high, exclude Sol and every author lab. In the band prefer Neon for peer review
  and Astra for authored review.
- Dispatch `--purpose performance|investigation` for drivers/authors and `--purpose peer`
  for peer reviewers.
- `axstack-council`: Fast Council, 3 blind high seats (Fable 5.2, Neon, Astra 6.3). Optional `--judge`.
- VOA collectors, triage/status, PR auto-merger: `gemini-4-neon` medium.

## UI testing

- Browser/Playwright, UI simulation, Android/iOS automation only: check destination catalog,
  bind `gpt-6.3-astra` with `reasoningEffort: medium` via `delegate_task`.
  Report missing models/platforms. No silent swaps. Browser tests cannot prove native behavior.
  Video verification stays Astra 6.3 `high`.
- T3 `preview_*` (fallback Playwright MCP). `device_list` → `device_open` → returned
  `agent-device` and `device_screenshot`. Same worker through credential tests. Keep consent, budget,
  privacy and cleanup guards. No extra accounts, signatures, spend or recovery by default.

## axnet

- io and axat-vps = control centers (may work locally or hand work to the workers).
- iobook/phone for steering only. iobox/iosatellite work and delegate locally only.
- iosatellite runs Playwright and final PR/feature tests. Before unattended use,
  verify closed-lid AC job, SSH and T3. Assume no credentials or timers.
- Agents may SSH fleet-wide (shared risk). Tailscale only, MagicDNS short names.
  Tailscale SSH on Arch, OpenSSH to axat-vps. `~/.ssh/config.d/haoshoku-fleet`, `~/.config/haoshoku/fleet.json`.
- iobox uses `op` via T3's `~/.config/op/service-account.env` (optional on iosatellite).
  No secrets in repos/logs.

## MCP and tracking

Use the configured `executor` MCP for Notion and Linear access, including both
Notion accounts. https://axat-vps.tail140c22.ts.net/mcp (tailnet, API key). No need to ask.
Separate work `notoindefi` from personal `41cc8d38bc0b814495d7ec751ce6c0d6`.

For defi.com work (`defi-com` GitHub org), track only in Linear via the configured `executor` MCP;
never create GitHub issues there for tracking, sign-offs, releases or specs. Check project
lead/start date before queueing. Backtick GitHub handles. `In Progress` → `In Review` → `Done`
with merge SHA. For personal projects (`axatbhardwaj/*`, etc.) and other non-`defi-com` repos,
use GitHub issues, PRs or repo files, never Linear. Ask if issue, PR or file placement is unclear.

## Axstack workflows

Reinstall/verify releases on all five hosts: `xzat@io`, `xzat@iobook`, `xzat@iobox`,
`xzat@iosatellite`, `root@axat-vps`. Check each `axstack-default-sync` timer and pool drop-in.
Report gaps and iosatellite setup/lid status separately each install/release.
Sync preserves Axstack's routing block and grants no launch rights. Backups exclude it.

## T3 routes

Run `t3 pair` per host. Only `https://<host>.tail140c22.ts.net` (axat-vps `:8443`). No SSH routes.
For `state-dir-owned` stop stray `t3 serve` outside `t3code.service`, restart the service,
remove the SSH route in the app from `SSH_CLIENT`.

## T3 provider settings

CLIProxyAPI (https://axat-vps.tail140c22.ts.net:8317) pools only `claudeAgent` and `codex` (one each/host).
Never print hub keys. Gemini only via native Antigravity ACP, never CLIProxyAPI.
Run `t3-provider-fix` (preview `--dry-run`) after `~/.t3/userdata/settings.json` providerInstances
or `~/.codex-alt` / `~/.claude-alt` changes. Real absolute `binaryPath` only. No mise wrappers.
Codex shadow homes: no backups or real files except `auth.json`.

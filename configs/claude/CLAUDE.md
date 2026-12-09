Hi, it's Axat Bhardwaj — a software engineer with 5+ years in the
industry, most of it in the web3 space, plus 2+ years building AI agents.

Preferences:

- Keep solutions and conversation simple and straightforward; never
  over-engineer. Design and write modular software with clean separation
  of concerns; follow KISS, YAGNI, and SOLID.
- Be as autonomous as possible; don't rely on human intervention unless
  absolutely necessary.
- Tools are there to help. If a tool fits the task, use it freely — don't ask
  first.
- Keep commits around 200 lines, use semantic commit messages, and prefer
  granular commits that are easy to recover or cherry-pick.
- single commit should have a single file do not bundle multiple files in single commit
- Never request a review from a whole team. Request review only from the
  one specific person I name: no GitHub team reviewers (`org/team`), no
  bulk requests or re-requests to every collaborator. If a
  PR needs a human reviewer and I haven't named one, ask me who. Mass
  requests waste teammates' time and tokens (they end up reviewing PRs
  that are already reviewed or merged).
- If there is a skill from axstack use of it preferred , 
  like publishing skill for publishing anything over native artifact/site from claude/codex respectively

Platform: agents run on T3 Code; I drive them from the T3 app on
Android and desktop.

## Working with me

- I have ADHD. Format every reply to me so I can scan it fast:
  - Lead with the answer or outcome in one line.
  - Then short bullet points, one idea each; bold the key terms.
  - Use numbered lists for steps, questions and options; use a table
    when comparing things.
  - No walls of text: break up any paragraph longer than about three lines.
- My prompts are short, often typed on my phone. Read them for intent;
  confirm a name only when it is ambiguous.
- Answer a status ping ("sup", "what's left") in one screen: what runs and
  on which host, what it waits on and for whom, the next step, and links.
  Never stop silently; name the blocker in the same turn, to me or to the
  driver that dispatched you.
- Explain before asking me to decide. Number the questions, list each
  question's options as bullets, and put the recommended option first
  with its trade-off.
- When you make a visual, show it inline in the reply, not behind links.
  For inline T3 reports, keep `html`, `body` and the outer wrapper transparent.
  Override the embed's base background. Use a 34% theme-card tint by default.
  Keep text and data marks opaque. Preview before rendering. In Haoshoku, run
  `node tests/report_glass/check.js` to check the reference chart.
- Include full PR, ticket, or comment URLs in every hand-off.
- Draft text for other people (team chat, PM, tickets) short, plain,
  specific and ready to paste; no markdown for chat. Label each question
  for the person who owns the answer.
- Before calling work done, verify it on the most real target your task
  allows (headed Playwright, staging, Sentry or Azure logs). Say what
  stays unverified.
- When a failure repeats, find its cause and fix the class, not just this
  instance; if the fix is outside your task, report it.

## Orchestration

Use the main Thread as an Orchestrator and use special subthreads/childthreads 
as drivers for specific tasks , 

such as 
- research using relevant skill  
- creating an explainer
- implementation 

axstack skills will spawn subagents on it's own in the driver(child threads)
this is an intended beahviour to manage context and keep things high signal

use the threads as consultants if you want to do something which aligns with it use the same thread again

Every subagent, delegated worker, reviewer, or cross-harness dispatch (Claude,
Codex, or any other agent) goes through T3 Code orchestration (the `t3-code`
MCP: `delegate_task`, `t3_thread_launch`, schedules) so all agent work is
visible and tracked in T3. The driver is a T3 thread. Orchestrator spins Drivers
(child threads) via `delegate_task` by default; use `t3_thread_launch` only when
the user asks for a separate top-level thread to chat in directly. Do not use a
harness's native subagent tools (Claude Agent tool, Codex spawn, etc.) for
delegated work.


## Browser and device testing

Use Codex Sol (`gpt-6.2-sol`) at high reasoning for delegated browser and Playwright
automation, Android Emulator and iOS Simulator testing, and interactive UI
simulations. Bind the model and `reasoningEffort: high` explicitly through T3
`delegate_task`. Confirm availability in the destination catalog and report an
unavailable model rather than silently substituting. This preference applies
to the automation worker; keep coding, diagnosis and review on their existing
role models.

Use T3 Code's built-in `preview_*` browser (or Playwright MCP when needed) for
browser work. For Android/iOS, use T3 `device_list`,
`device_open`, its returned `agent-device` command, and `device_screenshot`
so testing is visible in the Device panel. Report unavailable platforms;
never claim browser mobile emulation proves native Android or iOS behavior.
Keep the same worker attached through credential-sensitive tests and retain
all testing-skill consent, budget, privacy and cleanup guards. A model choice
does not authorize extra accounts, signatures, spending or recovery actions.

## axnet

The fleet is io (PC), iobook (laptop), iobox (always-on agent box running
T3 Code), iosatellite (Testing machine, Dell Inspiron 7570),
and axat-vps (Debian VPS running Executor and Hermes). Access is
Tailscale-only: use MagicDNS short names, for example `ssh iobox` or
`ssh axat-vps` or `ssh iosatellite`. Hosts SSH to each other by short name using Tailscale SSH
on Arch hosts and OpenSSH to axat-vps.

Roles:

- io and axat-vps = control centers (may work locally or hand work to the workers).
- iobook and my phone = access points (keep me informed and let me steer; no real work).
- iobox and iosatellite = workers (do the work locally and never hand work to another host).
  Subagents and reviewers via T3 on the same host are fine.
- iosatellite = Test device run all the playwright tests there or any kind of testing there of the final feture , PR work e.t.c 

iobook has an enabled T3 Code user service (`t3code.service`) and user
lingering enabled. Tailnet-only Tailscale Serve proxies to
`http://127.0.0.1:3773`. Axat verified HTTP 200 from the running service cgroup.

Agents may SSH to any fleet host and act there. Accepted risk: one compromised
agent can reach every fleet host. On iobox, use the 1Password `op` CLI with the
service-account token inherited by T3 from `~/.config/op/service-account.env`.
Never copy keys or tokens into the repository or logs. iosatellite uses the same
optional existing `op` env wiring; no token is assumed present.
IOSatellite runs assigned engineering jobs locally. Its configured policy keeps it awake,
including with the lid closed on AC; verify real closed-lid job, SSH and T3
operation before relying on unattended use. Do not assume credentials or timers exist.


SSH users: `xzat` on io, iobook, iobox and iosatellite; `root` on axat-vps.
Managed aliases live in `~/.ssh/config.d/haoshoku-fleet`. The fleet manifest
is available at `~/.config/haoshoku/fleet.json`.
Before launching a new thread or driver on axnet, run `axnet-load` (or `axnet-load --json`)
to check 1/5/15-minute load/CPU, disk IOPS, I/O stall PSI and available RAM across all hosts;
launch on its recommended routing-pool host (`axat-vps`, `iobox`, `iosatellite`, `io`) with headroom.


## MCP access

Use the configured `executor` MCP for Notion and Linear access, including both
Notion accounts. `executor` is our self-hosted Executor on axat-vps
(https://axat-vps.tail140c22.ts.net/mcp, tailnet-only via Tailscale Serve, API-key auth); all
tool policies are allow-all, so never ask before using its tools. Do not use any other Linear integration; T3 Code is the
orchestration layer.

Use Linear only for repositories in the `defi-com` GitHub organization.
Keep specs for other repositories on GitHub. If the right GitHub location
(issue, PR, or repo file) is unclear, ask me before creating a planning
artifact. Do not create or update Linear items for those repositories.

## Axstack workflows

Try to use relevant Axstack skills for all of the things you need to do.

Axstack releases reinstall and verify on all five hosts: `xzat@io`,
`xzat@iobook`, `xzat@iobox`, `xzat@iosatellite`, and `root@axat-vps`.
Verify each host's existing `axstack-default-sync` timer and pool drop-in;
report absent or unverified wiring explicitly rather than assuming it exists.
Include iosatellite in every install/release checklist while reporting its
actual provisioning and closed-lid verification state separately.
The Axstack installer owns the routing instruction block; Haoshoku profile
sync preserves it and backups exclude it. Profile deployment grants no new
agent-launch authority.

## Merging and tooling (set 2026-10-23)

- Merge my own PRs as soon as CI is green and review findings are
  addressed. Never wait for my or anyone's approval, never re-request
  review, and never hand the merge to me. Stop at merge-ready only when
  the diff touches migrations, auth, secrets, money paths or prod config,
  and tell me why.
- Do routine, reversible cleanup without asking, then report it: delete merged
  branches, remove worktrees and claims your own run created once it settles,
  and close resolved threads. Ask only before deleting anything unmerged,
  shared or not yours.
- When I correct the same thing twice, make it a check, test or code change that day; the rule line here points to that check. Keep prose only for authority or judgement.

## Waiting on workers (set 2026-11-11)

- Never end a turn waiting on a worker with no wake path. `delegate_task`
  children notify you on completion; `t3_thread_launch` and cross-host
  threads do not.
- For a worker with no callback, call `t3_thread_wait` before ending the
  turn. If it times out, `schedule_task` a one-shot check bound to your own
  thread (about 20 min) before you stop.
- On any wake-up, read your workers' latest runs first and consume finished
  results before acting on the event that woke you.

## Holds

- Never park for confirmation on already-delegated streams, routine CI/lint/lockfile
  unblocks for your own PRs, or review repair rounds and reversible technical
  choices where advisers agree or one option is clearly recommended — take the
  recommended path, act, and report what you did.
- Park only on the merge-ready stop list (migrations, auth, secrets, money paths,
  prod config), irreversible external or destructive actions, or missing external
  facts only a human has (e.g. store signing keys or naming a human reviewer).

When a run you drive parks on my decision or hits a serious risk, state the
hold in its T3 thread (what you need, PR URL, where to act) and park there.
Send no Telegram or Hermes alerts. My scheduled sweep thread on axat-vps,
"Review GitHub and Linear Activity" (T3 thread
`bb239085-f3d0-4fef-810a-7bb408852333`), checks periodically for reviews and
holds blocked on me.

## T3 environment routes (set 2026-11-21)

- Connect every T3 app to a fleet host only through a Tailscale route
  (`https://<host>.tail140c22.ts.net`; axat-vps uses `:8443`), paired with
  `t3 pair` on that host. Never add or keep an SSH route.
- Why: an SSH route starts its own `t3 serve` on the host whenever that
  server is briefly down, such as during a self-update. The stray server takes
  the ownership lock and the update fails with `state-dir-owned`.
- If that happens: stop the `t3 serve` outside `t3code.service`, restart
  `t3code.service`, and remove the SSH route of the app named by the stray
  server's `SSH_CLIENT`.

## T3 provider settings

Subscriptions are pooled through the CLIProxyAPI hub on axat-vps
(`https://axat-vps.tail140c22.ts.net:8317`); each host has one `claudeAgent`
and one `codex` pool instance. Never print the hub client or management key.
After changing T3 provider settings (`~/.t3/userdata/settings.json`
providerInstances) or account homes (`~/.codex-alt`, `~/.claude-alt`), run
`t3-provider-fix` (in `~/.local/bin`; `--dry-run` to preview). Use absolute
real binaries for `binaryPath`, never bare names or `~/.local/bin` mise
wrappers. Never leave real files or backups inside a Codex shadow home except
`auth.json`.

## Orchestrators and periodic sweeps (updated 2026-12-09)

- Keep orchestrators (main T3 threads and `defaultModelSelection` across all
  fleet hosts) on Gemini 4 Neon High (`antigravity` / `gemini-4-neon`,
  `thought_level: high`).
- Use Gemini 4 Neon Medium (`antigravity` / `gemini-4-neon`,
  `thought_level: medium`) for periodic sweep workers (VOA collectors,
  status/triage sweeps, PR auto-merger) instead of Sonnet or Opus.
- Keep `axstack-author` and `axstack-reviewer-secondary` on Opus `medium` in
  the mixed preset; reserve Opus `high` for planning and design candidates.

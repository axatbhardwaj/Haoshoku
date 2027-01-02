"""Run the retained suites from the repository root in the verified container."""

from difflib import unified_diff
import re
import subprocess
import sys


# The shell suite emits deterministic stdout. Pin every result, including the
# seven observations counted together by its last assertion.
SHELL_REPORT = """\
match_client_for_pids
  ok   matches the launched pid directly
  ok   matches a descendant pid, not the launched one
  ok   no match returns empty
  ok   no match exits non-zero
  ok   empty client list returns empty
  ok   malformed json returns empty, does not crash
  ok   malformed json exits non-zero
  ok   missing file exits non-zero
  ok   returns every window owned by the tree, not just the first
  ok   skips windows already on the gaming workspace, returns remapped ones
toggle_target
  ok   on the gaming workspace, go back
  ok   elsewhere, go to the gaming workspace
  ok   unreadable state defaults to the gaming workspace
  ok   missing file defaults to the gaming workspace
cutover_live
  ok   an empty binds reply is not a live cutover
  ok   a failing binds query is not a live cutover
  ok   the slot-4 bind description is a live cutover
toggle (mktemp failure)
  ok   mktemp failure still defaults the toggle to workspace 2
toggle (already on gaming workspace)
  ok   toggling out launches nothing
collect_descendants
  ok   includes the parent itself
  ok   includes a live child
  ok   a dead pid yields an empty set
place (integration)
  ok   missing -- separator exits 2
  ok   no command after -- exits 2
  ok   passes through a zero exit status
  ok   passes through a non-zero exit status
  ok   passes through an arbitrary exit status
  ok   unknown verb exits 2
place (window placement)
  ok   moves the wrapped process window silently to workspace 2, and again after a remap
  ok   moves every later window silently, once it stays placed
  ok   focuses workspace 2 after each placement, not on every poll
place (shutdown path)
  ok   reports the game's real status after TERM, not 143
  ok   waits for the game to finish shutting down
  ok   reports the real status when the game exits instantly
  ok   forwards INT as INT, not TERM
  ok   reports the status of an INT-handled exit
  ok   tears down promptly rather than waiting out the child
  ok   kills the whole process tree
place (watcher failure)
  ok   a failing hyprctl does not affect the launch
  ok   and the watcher really did reach hyprctl
  ok   survives hyprctl being absent entirely
  ok   three launches leak no temp files
place (split-lock penalty)
  ok   lifts the penalty while the game runs
  ok   restores the penalty once the game exits
  ok   still passes the game's exit status through
  ok   leaves an already-lifted penalty alone
  ok   and does not turn it on at exit
  ok   a refused sudo does not affect the launch
  ok   and leaves the setting untouched
  ok   lifts, then restores the penalty around Steam's stop button
place (stop during startup)
       Status, game signal, forked, writes, final setting
       TERM while workspace lookup is blocked: (42, 'TERM', True, ['0', '1'], '1')
       INT while workspace lookup is blocked: (7, 'INT', True, ['0', '1'], '1')
       TERM during the lift cancels launch: (143, '', False, ['0', '1'], '1')
       INT during the lift cancels launch: (130, '', False, ['0', '1'], '1')
       TERM after fork and before PID capture: (42, 'TERM', True, ['0', '1'], '1')
       INT after fork and before PID capture: (7, 'INT', True, ['0', '1'], '1')
       game cannot start after the lift: (127, '', True, ['0', '1'], '1')
  ok   startup preserves signal, game status and split-lock setting

51 passed, 0 failed
"""

NODE_REPORT = """\
TAP version 13
# Subtest: keeps the profile until Chrome exits after SIGTERM
ok 1 - keeps the profile until Chrome exits after SIGTERM
# Subtest: cleans up after Chrome already exited
ok 2 - cleans up after Chrome already exited
# Subtest: forces a stuck Chrome to exit before cleanup
ok 3 - forces a stuck Chrome to exit before cleanup
# Subtest: cleans up when Chrome fails to start
ok 4 - cleans up when Chrome fails to start
# Subtest: preserves the render error when profile removal also fails
ok 5 - preserves the render error when profile removal also fails
1..5
# tests 5
# suites 0
# pass 5
# fail 0
# cancelled 0
# skipped 0
# todo 0
"""


def run(*command):
    print(f"Running {' '.join(command)}", flush=True)
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
    print(result.stdout, end="", flush=True)
    if result.returncode:
        sys.exit(f"native CI: {command[-1]} exited {result.returncode}")
    return result.stdout


def check_report(name, expected, actual):
    if expected != actual:
        diff = unified_diff(expected.splitlines(True), actual.splitlines(True), "expected", name)
        sys.exit(f"native CI: incomplete or unexpected {name} results\n{''.join(diff)}")


if __name__ == "__main__":
    shell = run("bash", "tests/shell/haoshoku-gaming-workspace.test.sh")
    check_report("gaming workspace", SHELL_REPORT, shell)

    tap = run("node", "--test", "--test-reporter=tap", "tests/report_glass/chrome.test.js")
    # Keep every top-level TAP record except the variable elapsed time.
    records = [line for line in tap.splitlines(True) if not line.startswith(" ")]
    if not records or not re.fullmatch(r"# duration_ms \d+(?:\.\d+)?\n", records.pop()):
        sys.exit("native CI: incomplete Node TAP report")
    check_report("Chrome cleanup", NODE_REPORT, "".join(records))
    print("Retained checks passed: 51 gaming workspace, 5 Chrome cleanup", flush=True)

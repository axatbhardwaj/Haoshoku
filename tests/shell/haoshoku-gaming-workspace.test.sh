#!/usr/bin/env bash
# Tests for haoshoku-gaming-workspace.
#
# The decision logic is sourced as a library (HAOSHOKU_GAMING_WORKSPACE_LIB=1) so the
# pure functions can be exercised without a compositor. The `place` cases run the real
# script, because the property that matters there -- that a broken watcher cannot break
# the launch -- only exists in the assembled program.

set -uo pipefail

SCRIPT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)/configs/scripts/haoshoku-gaming-workspace"
FIXTURES="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/fixtures"

pass=0 fail=0

ok() { printf '  ok   %s\n' "$1"; pass=$((pass + 1)); }
no() { printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$1" "$2" "$3"; fail=$((fail + 1)); }

is() { # is <name> <expected> <actual>
  [ "$2" = "$3" ] && ok "$1" || no "$1" "$2" "$3"
}

[ -f "$SCRIPT" ] || { echo "haoshoku-gaming-workspace not found at $SCRIPT" >&2; exit 1; }

# Every `place` below would otherwise read the real split-lock sysctl and call the real
# sudo. The suite must never change a kernel setting; the split-lock cases override
# both with fakes.
export HAOSHOKU_GW_SPLIT_LOCK_FILE=/nonexistent/split_lock_mitigate
export HAOSHOKU_GW_SUDO=/bin/false

# shellcheck source=/dev/null
HAOSHOKU_GAMING_WORKSPACE_LIB=1 . "$SCRIPT"
WORKSPACE_ID=2

echo "match_client_for_pids"

is "matches the launched pid directly" \
   "0xAAA" "$(match_client_for_pids "$FIXTURES/clients-two.json" 1111 || echo '')"

# The case that actually happens under Proton: the window belongs to a descendant,
# never to the pid the wrapper launched.
is "matches a descendant pid, not the launched one" \
   "0xBBB" "$(match_client_for_pids "$FIXTURES/clients-two.json" 2222 3333 || echo '')"

is "no match returns empty" \
   "" "$(match_client_for_pids "$FIXTURES/clients-two.json" 9999 || echo '')"

is "no match exits non-zero" \
   "1" "$(match_client_for_pids "$FIXTURES/clients-two.json" 9999 >/dev/null; echo $?)"

is "empty client list returns empty" \
   "" "$(match_client_for_pids "$FIXTURES/clients-empty.json" 1111 || echo '')"

is "malformed json returns empty, does not crash" \
   "" "$(match_client_for_pids "$FIXTURES/clients-malformed.json" 1111 || echo '')"

is "malformed json exits non-zero" \
   "1" "$(match_client_for_pids "$FIXTURES/clients-malformed.json" 1111 >/dev/null; echo $?)"

is "missing file exits non-zero" \
   "1" "$(match_client_for_pids "$FIXTURES/nope.json" 1111 >/dev/null; echo $?)"

# Elden Ring puts up an EasyAntiCheat splash and then the game window, both owned by
# the same pid. Returning only the first would place the splash and strand the game.
is "returns every window owned by the tree, not just the first" \
   "0xSPLASH 0xGAME" "$(match_client_for_pids "$FIXTURES/clients-two-same-pid.json" 4444 | tr '\n' ' ' | sed 's/ $//')"

# gamescope unmaps and remaps its one window, keeping the address, as it moves from
# Ubisoft Connect to the anti-cheat splash to the game. Each remap opens on the focused
# workspace, so a window is only "placed" while it is actually on the gaming workspace.
is "skips windows already on the gaming workspace, returns remapped ones" \
   "0xREMAPPED" "$(match_client_for_pids "$FIXTURES/clients-one-already-placed.json" 4444 || echo '')"

echo "toggle_target"

is "on the gaming workspace, go back" \
   "previous" "$(toggle_target "$FIXTURES/activeworkspace-2.json")"

is "elsewhere, go to the gaming workspace" \
   "2" "$(toggle_target "$FIXTURES/activeworkspace-3.json")"

# A compositor query that returns nothing must not strand the user: defaulting to the
# gaming workspace is recoverable by pressing the key again, defaulting to `previous`
# from an unknown state is not.
is "unreadable state defaults to the gaming workspace" \
   "2" "$(toggle_target "$FIXTURES/activeworkspace-empty.json")"

is "missing file defaults to the gaming workspace" \
   "2" "$(toggle_target "$FIXTURES/nope.json")"

TD="$(mktemp -d)"
trap 'rm -rf "$TD"' EXIT
export XDG_CONFIG_HOME="$TD/config" XDG_STATE_HOME="$TD/state"
# No HYPRLAND_INSTANCE_SIGNATURE here, so the script keeps the legacy gaming slot 2;
# Omarchy's native state puts DP-1 on block 0, which makes that workspace 2.
unset HYPRLAND_INSTANCE_SIGNATURE
mkdir -p "$XDG_STATE_HOME/omarchy/monitors" "$TD/target-bin"
printf '0\tDP-1\tDP-1\n' > "$XDG_STATE_HOME/omarchy/monitors/workspaces"
cat > "$TD/target-bin/hyprctl" <<'EOS'
#!/bin/sh
printf '[{"name":"DP-1"}]\n'
EOS
chmod +x "$TD/target-bin/hyprctl"
export PATH="$TD/target-bin:$PATH"

echo "cutover_live"

# Only the running compositor's binds may switch games to slot 4. jq 1.6 exits 0
# for `jq -e` on empty input, so an empty or failed reply must still mean legacy.
printf '#!/bin/sh\nexit 0\n' > "$TD/binds-empty"
printf '#!/bin/sh\nexit 1\n' > "$TD/binds-failing"
cat > "$TD/binds-live" <<'EOS'
#!/bin/sh
echo '[{"description":"Toggle gaming slot 2"}]'
EOS
chmod +x "$TD/binds-empty" "$TD/binds-failing" "$TD/binds-live"
is "an empty binds reply is not a live cutover" \
   "1" "$(HYPRCTL="$TD/binds-empty"; cutover_live && echo 0 || echo 1)"
is "a failing binds query is not a live cutover" \
   "1" "$(HYPRCTL="$TD/binds-failing"; cutover_live && echo 0 || echo 1)"
is "the slot-4 bind description is a live cutover" \
   "0" "$(HYPRCTL="$TD/binds-live"; cutover_live && echo 0 || echo 1)"

echo "toggle (mktemp failure)"

toggle_dispatch="$(
  (
    mktemp() { return 1; }
    dispatch() { printf '%s\n' "$*"; }
    cmd_toggle
  ) 2>/dev/null
)"
is "mktemp failure still defaults the toggle to workspace 2" \
   'hl.dsp.focus({ workspace = "2" })' "$toggle_dispatch"

echo "toggle (already on gaming workspace)"

toggle_out_calls="$(
  (
    mktemp() { printf '%s\n' "$TD/toggle-state"; }
    toggle_target() { printf '%s\n' "previous"; }
    dispatch() { printf 'focus %s\n' "$*"; }
    cmd_toggle
  )
)"
is "toggling out launches nothing" \
   'focus hl.dsp.focus({ workspace = "previous" })' \
   "$toggle_out_calls"

echo "collect_descendants"

# Real process tree rather than a fixture: the /proc walk is the part that can be wrong.
bash -c "sleep 5 & echo \$! > '$TD/gw-test-child.pid'; wait" &
parent=$!
child=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -s "$TD/gw-test-child.pid" ] && child="$(cat "$TD/gw-test-child.pid")" && break
  sleep 0.2
done

if [ -n "$child" ]; then
  descendants="$(collect_descendants "$parent")"
  case " $descendants " in
    *" $parent "*) ok "includes the parent itself" ;;
    *) no "includes the parent itself" "$parent in set" "$descendants" ;;
  esac
  case " $descendants " in
    *" $child "*) ok "includes a live child" ;;
    *) no "includes a live child" "$child in set" "$descendants" ;;
  esac
else
  no "spawns a test process tree" "a child pid" "none captured"
fi
kill "$parent" 2>/dev/null; wait "$parent" 2>/dev/null
rm -f "$TD/gw-test-child.pid"

is "a dead pid yields an empty set" \
   "" "$(collect_descendants 2147483646)"

echo "place (integration)"

is "missing -- separator exits 2" \
   "2" "$("$SCRIPT" place /bin/true >/dev/null 2>&1; echo $?)"

is "no command after -- exits 2" \
   "2" "$("$SCRIPT" place -- >/dev/null 2>&1; echo $?)"

# The whole point of the wrapper: it is transparent. A game that exits 0 must not
# become non-zero because a watcher failed, and a game that fails must still report it.
is "passes through a zero exit status" \
   "0" "$("$SCRIPT" place -- /bin/true >/dev/null 2>&1; echo $?)"

is "passes through a non-zero exit status" \
   "1" "$("$SCRIPT" place -- /bin/false >/dev/null 2>&1; echo $?)"

is "passes through an arbitrary exit status" \
   "42" "$("$SCRIPT" place -- bash -c 'exit 42' >/dev/null 2>&1; echo $?)"

is "unknown verb exits 2" \
   "2" "$("$SCRIPT" wibble >/dev/null 2>&1; echo $?)"

echo "place (window placement)"

# A tiny compositor: a moved window reports workspace 2, anything else workspace 6.
# Poll 1 maps 0xCAFE, poll 2 adds 0xDIALOG, and poll 3 remaps 0xCAFE under the same
# address onto the focused workspace -- what gamescope does on the way to the game.
cat > "$TD/placing-hyprctl" <<EOS
#!/usr/bin/env bash
if [ "\$1 \$2" = "monitors -j" ]; then
  printf '[{"name":"DP-1"}]\n'
elif [ "\$1 \$2" = "clients -j" ]; then
  pid=\$(cat "\$PID_FILE" 2>/dev/null) || exit 1
  printf x >> "\$POLL_COUNT"; polls=\$(wc -c < "\$POLL_COUNT")
  touch "\$MOVED"
  [ "\$polls" -eq 3 ] && sed -i '/^0xCAFE\$/d' "\$MOVED"
  addresses=0xCAFE; [ "\$polls" -ge 2 ] && addresses="0xCAFE 0xDIALOG"
  sep=""; printf '['
  for a in \$addresses; do
    ws=6; grep -qx "\$a" "\$MOVED" && ws=2
    printf '%s{"address":"%s","pid":%s,"workspace":{"id":%s}}' "\$sep" "\$a" "\$pid" "\$ws"; sep=,
  done
  printf ']\n'
else
  printf '%s\n' "\$*" >> "\$DISPATCH_LOG"
  moved=\$(printf '%s' "\$*" | sed -n 's/.*address:\(0x[A-Z]*\).*/\1/p')
  [ -n "\$moved" ] && printf '%s\n' "\$moved" >> "\$MOVED"
  exit 0
fi
EOS
chmod +x "$TD/placing-hyprctl"

PID_FILE="$TD/place.pid" POLL_COUNT="$TD/polls" MOVED="$TD/moved" DISPATCH_LOG="$TD/dispatches" \
  HAOSHOKU_GW_HYPRCTL="$TD/placing-hyprctl" \
  "$SCRIPT" place -- bash -c "echo \$\$ > '$TD/place.pid'; sleep 2" >/dev/null 2>&1
is "moves the wrapped process window silently to workspace 2, and again after a remap" "2" \
   "$(grep -cFx 'dispatch hl.dsp.window.move({ workspace = "2", window = "address:0xCAFE", follow = false })' "$TD/dispatches")"
is "moves every later window silently, once it stays placed" "1" \
   "$(grep -cFx 'dispatch hl.dsp.window.move({ workspace = "2", window = "address:0xDIALOG", follow = false })' "$TD/dispatches")"
is "focuses workspace 2 after each placement, not on every poll" "3" \
   "$(grep -cFx 'dispatch hl.dsp.focus({ workspace = "2" })' "$TD/dispatches")"

echo "place (shutdown path)"

# Everything below exists because a green suite of synchronous-exit cases hid two real
# defects: an interrupted `wait` reporting 143 while the game was still alive, and a
# descendant surviving the stop button. Shutdown is where a launch wrapper does harm.


# Every child below touches a ready file AFTER installing its handlers, and the tests
# wait for that file rather than sleeping a guessed interval. A fixed sleep raced
# python's startup here and produced a failure that was purely the harness's.
await_ready() { # await_ready <file>
  local i
  for i in $(seq 1 100); do
    [ -e "$1" ] && return 0
    sleep 0.1
  done
  return 1
}

cat > "$TD/slow-term" <<EOS
#!/usr/bin/env bash
# Exits 42, but not instantly -- the wrapper must wait for it rather than report 143.
trap 'sleep 1; echo TERM > "$TD/signal"; exit 42' TERM
touch "$TD/ready"
sleep 30
EOS

# Python, not bash, and that is the whole point. Bash sets SIGINT to SIG_IGN on async
# children of a non-interactive shell and then cannot trap it, so a bash child could
# never observe a forwarded INT no matter what the wrapper does -- it would test the
# shell's rule, not this script. Python's signal.signal overrides SIG_IGN, so this
# child can prove which signal actually arrived.
cat > "$TD/signal-identity" <<EOS
#!/usr/bin/env python3
import os, signal, sys, time
def rec(name, code):
    def handler(*_):
        with open(os.getenv("SIGNAL_FILE", "$TD/signal"), "w") as log:
            log.write(name)
        sys.exit(code)
    return handler
signal.signal(signal.SIGINT, rec("INT", 7))
signal.signal(signal.SIGTERM, rec("TERM", 42))
if "STARTUP_EVENT_FD" in os.environ:
    os.write(int(os.environ["STARTUP_EVENT_FD"]), b"G")
    signal.pause()
else:
    open("$TD/ready", "w").close()
    time.sleep(30)
EOS

cat > "$TD/leaves-descendant" <<EOS
#!/usr/bin/env bash
sleep 300 &
echo \$! > "$TD/grandchild.pid"
trap 'exit 0' TERM
touch "$TD/ready"
wait
EOS
# The complement of slow-term: exits the instant TERM lands. A wait loop that retries
# on "is the pid still alive" rather than "did a trap fire" breaks here holding 143,
# because the child is already gone by the time it looks. Most games exit promptly.
cat > "$TD/fast-term" <<EOS
#!/usr/bin/env bash
trap 'exit 42' TERM
touch "$TD/ready"
sleep 300
EOS
chmod +x "$TD/fast-term"

chmod +x "$TD/slow-term" "$TD/signal-identity" "$TD/leaves-descendant"

# (a) An interrupted wait must not become the answer.
rm -f "$TD/ready"
"$SCRIPT" place -- "$TD/slow-term" >/dev/null 2>&1 &
w=$!
await_ready "$TD/ready" || no "slow-term child became ready" "ready file" "timeout"
kill -TERM "$w" 2>/dev/null
wait "$w"; term_status=$?
is "reports the game's real status after TERM, not 143" "42" "$term_status"
is "waits for the game to finish shutting down" "TERM" "$(cat "$TD/signal" 2>/dev/null)"

# (a2) Same property, but with a child that exits instantly.
rm -f "$TD/ready"
"$SCRIPT" place -- "$TD/fast-term" >/dev/null 2>&1 &
w=$!
await_ready "$TD/ready" || no "fast-term child became ready" "ready file" "timeout"
kill -TERM "$w" 2>/dev/null
wait "$w"; fast_status=$?
is "reports the real status when the game exits instantly" "42" "$fast_status"

# (b) A game that distinguishes INT from TERM must see what was actually sent, not a
# TERM substituted for it.
#
# `set -m` is load-bearing and was measured, not assumed. Without it this shell starts
# the wrapper with SIGINT in SigIgn (0x6 rather than 0x4), bash cannot trap a signal
# ignored on entry, and the case silently passes INT to nobody -- status 0, no marker.
# Under Steam the wrapper runs in the foreground of `sh -c`, where SIGINT is not
# ignored, so job control here reproduces production rather than departing from it.
rm -f "$TD/signal"
rm -f "$TD/ready"
set -m
"$SCRIPT" place -- "$TD/signal-identity" >/dev/null 2>&1 &
w=$!
set +m
await_ready "$TD/ready" || no "signal-identity child became ready" "ready file" "timeout"
kill -INT "$w" 2>/dev/null
wait "$w"; int_status=$?
is "forwards INT as INT, not TERM" "INT" "$(cat "$TD/signal" 2>/dev/null)"
is "reports the status of an INT-handled exit" "7" "$int_status"

# (c) A descendant that outlives its parent must not survive the stop button.
rm -f "$TD/grandchild.pid"
rm -f "$TD/ready"
"$SCRIPT" place -- "$TD/leaves-descendant" >/dev/null 2>&1 &
w=$!
await_ready "$TD/ready" || no "leaves-descendant child became ready" "ready file" "timeout"
gc="$(cat "$TD/grandchild.pid" 2>/dev/null)"
teardown_start=$SECONDS
kill -TERM "$w" 2>/dev/null
wait "$w" 2>/dev/null
teardown_secs=$((SECONDS - teardown_start))
sleep 0.5

# Without a deadline this case passed on the grandchild's own expiry rather than on a
# signal. The child now sleeps 300s, so being gone at +0.5s can only mean it was killed,
# and a slow teardown is itself a failure rather than a longer wait.
if [ "$teardown_secs" -le 5 ]; then ok "tears down promptly rather than waiting out the child"
else no "tears down promptly rather than waiting out the child" "<=5s" "${teardown_secs}s"; fi
if [ -n "$gc" ]; then
  kill -0 "$gc" 2>/dev/null && no "kills the whole process tree" "grandchild $gc gone" "still alive" \
                            || ok "kills the whole process tree"
  kill -9 "$gc" 2>/dev/null
else
  no "kills the whole process tree" "a grandchild pid" "none captured"
fi

# No case here for helpers orphaned during shutdown. It was written, and it failed for
# a reason no reasonable amount of code fixes: an orphan reparents to init and leaves
# the tree this script can walk. The bound is documented at forward_signal instead of
# being asserted by a test that would only ever encode the limitation.

echo "place (watcher failure)"

# The previous version of this case wrapped /bin/true, so the watcher could lose the
# race and the test would pass without ever reaching the hyprctl call it claims to
# cover. A marker file turns that race into a proof.
cat > "$TD/fake-hyprctl" <<EOS
#!/bin/sh
touch "$TD/hyprctl-was-called"
exit 1
EOS
chmod +x "$TD/fake-hyprctl"

hyprctl_status="$(HAOSHOKU_GW_HYPRCTL="$TD/fake-hyprctl" "$SCRIPT" place -- sleep 1 >/dev/null 2>&1; echo $?)"
is "a failing hyprctl does not affect the launch" "0" "$hyprctl_status"
is "and the watcher really did reach hyprctl" \
   "yes" "$([ -e "$TD/hyprctl-was-called" ] && echo yes || echo no)"

is "survives hyprctl being absent entirely" \
   "0" "$(HAOSHOKU_GW_HYPRCTL=/nonexistent/hyprctl "$SCRIPT" place -- sleep 1 >/dev/null 2>&1; echo $?)"

# One temp file per launch was leaking, because the watcher's RETURN trap does not run
# when the parent kills it. Counted rather than inspected: the name is unpredictable.
# TMPDIR is pinned, not assumed. mktemp honours TMPDIR and this counter used to watch
# /tmp unconditionally, so the assertion passed green while files leaked elsewhere.
# Pinning also removes cross-talk from every other process creating temp files in /tmp.
mkdir -p "$TD/leakcount"
before_tmp="$(find "$TD/leakcount" -maxdepth 1 -name 'tmp.*' 2>/dev/null | wc -l)"
for _ in 1 2 3; do
  TMPDIR="$TD/leakcount" HAOSHOKU_GW_HYPRCTL=/nonexistent/hyprctl \
    "$SCRIPT" place -- /bin/true >/dev/null 2>&1
done
after_tmp="$(find "$TD/leakcount" -maxdepth 1 -name 'tmp.*' 2>/dev/null | wc -l)"
is "three launches leak no temp files" "$before_tmp" "$after_tmp"

echo "place (split-lock penalty)"

# A fake sudo that plays the one sysctl the script is allowed to run: it logs the call
# and writes the value to the fake sysctl file, as the kernel would.
cat > "$TD/fake-sudo" <<EOS
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "\$SUDO_LOG"
[ "\$1 \$2 \$3 \$4" = "-n /usr/bin/sysctl -q -w" ] || exit 1
value=\${5#kernel.split_lock_mitigate=}
printf '%s\n' "\$value" > "\$SPLIT_LOCK_FILE"
if [ "\$value" = 0 ] && [ "\${STARTUP_BLOCK_LIFT:-}" = 1 ]; then
  printf L >&"\$STARTUP_EVENT_FD"
  IFS= read -r -t 30 -u "\$STARTUP_RELEASE_FD" || exit 1
fi
EOS
chmod +x "$TD/fake-sudo"

split_lock_place() { # split_lock_place <initial value> <sudo> -- <command...>
  printf '%s\n' "$1" > "$TD/split_lock"
  local sudo="$2"
  shift 3
  : > "$TD/sudo.log"
  SUDO_LOG="$TD/sudo.log" SPLIT_LOCK_FILE="$TD/split_lock" \
    HAOSHOKU_GW_SPLIT_LOCK_FILE="$TD/split_lock" HAOSHOKU_GW_SUDO="$sudo" \
    HAOSHOKU_GW_HYPRCTL=/nonexistent/hyprctl "$SCRIPT" place -- "$@" >/dev/null 2>&1
}

split_lock_place 1 "$TD/fake-sudo" -- bash -c "cat '$TD/split_lock' > '$TD/seen'"
is "lifts the penalty while the game runs" "0" "$(cat "$TD/seen")"
is "restores the penalty once the game exits" "1" "$(cat "$TD/split_lock")"

split_lock_place 1 "$TD/fake-sudo" -- bash -c 'exit 42'
is "still passes the game's exit status through" "42" "$?"

split_lock_place 0 "$TD/fake-sudo" -- /bin/true
is "leaves an already-lifted penalty alone" "" "$(cat "$TD/sudo.log")"
is "and does not turn it on at exit" "0" "$(cat "$TD/split_lock")"

# No sudoers rule installed: the game must launch exactly as before, penalty and all.
split_lock_place 1 /bin/false -- bash -c 'exit 7'
is "a refused sudo does not affect the launch" "7" "$?"
is "and leaves the setting untouched" "1" "$(cat "$TD/split_lock")"

# Steam's stop button: the restore must still run after the forwarded TERM.
rm -f "$TD/ready"
printf '1\n' > "$TD/split_lock"; : > "$TD/sudo.log"
SUDO_LOG="$TD/sudo.log" SPLIT_LOCK_FILE="$TD/split_lock" \
  HAOSHOKU_GW_SPLIT_LOCK_FILE="$TD/split_lock" HAOSHOKU_GW_SUDO="$TD/fake-sudo" \
  HAOSHOKU_GW_HYPRCTL=/nonexistent/hyprctl "$SCRIPT" place -- "$TD/fast-term" >/dev/null 2>&1 &
wrapper=$!
await_ready "$TD/ready"
kill -TERM "$wrapper"
wait "$wrapper"
is "lifts, then restores the penalty around Steam's stop button" "0 1" \
   "$(sed 's/.*=//' "$TD/sudo.log" | tr '\n' ' ' | sed 's/ $//')"

echo "place (stop during startup)"

cat > "$TD/blocking-hyprctl" <<'EOS'
#!/usr/bin/env bash
[ "$*" = "monitors -j" ] || exit 1
printf W >&"$STARTUP_EVENT_FD"
exec sleep 30
EOS
chmod +x "$TD/blocking-hyprctl"

cat > "$TD/trace-fork" <<'EOS'
unset BASH_ENV
set -T
trap '
  if [[ $BASHPID == $$ && $BASH_COMMAND == "game=\$!" ]]; then
    : > "$STARTUP_FORKED"
    if [[ -n $STARTUP_FORK_SIGNAL ]]; then
      # The harness releases us once the game has installed handlers.
      IFS= read -r -t 10 -u "$STARTUP_RELEASE_FD" || exit 98
      kill -"$STARTUP_FORK_SIGNAL" "$$"
      [[ -z $game && $pending_signal == "$STARTUP_FORK_SIGNAL" ]] ||
        exit 99
    fi
  fi
' DEBUG
EOS

# G follows handler installation. W precedes the blocked lookup.
# L follows the fake lift, before sudo returns and the game starts.
# The private process group lets the harness clean up leaks on failure.
if python3 - "$SCRIPT" "$TD" <<'PY'
import os
from pathlib import Path
import select
import signal
import subprocess
import sys

script, fixtures = map(Path, sys.argv[1:])


def startup_case(game, events, stop=None):
    setting = fixtures / "split_lock"
    sudo_log = fixtures / "sudo.log"
    signal_file = fixtures / "startup.signal"
    forked_file = fixtures / "startup.forked"
    setting.write_text("1\n")
    sudo_log.write_text("")
    signal_file.write_text("")
    forked_file.unlink(missing_ok=True)
    blocked_lift = events == b"L"
    before_capture = events == b"G"
    fork_signal = stop.name[3:] if before_capture else ""
    event_read, event_write = os.pipe()
    release_read, release_write = os.pipe()
    env = dict(os.environ, SUDO_LOG=str(sudo_log),
               SPLIT_LOCK_FILE=str(setting),
               SIGNAL_FILE=str(signal_file),
               HAOSHOKU_GW_SPLIT_LOCK_FILE=str(setting),
               HAOSHOKU_GW_SUDO=str(fixtures / "fake-sudo"),
               HAOSHOKU_GW_HYPRCTL=str(fixtures / "blocking-hyprctl"),
               STARTUP_EVENT_FD=str(event_write),
               STARTUP_RELEASE_FD=str(release_read),
               STARTUP_BLOCK_LIFT=str(int(blocked_lift)),
               STARTUP_FORKED=str(forked_file),
               STARTUP_FORK_SIGNAL=fork_signal,
               BASH_ENV=str(fixtures / "trace-fork"))
    child = subprocess.Popen(
        [script, "place", "--", *game], env=env, start_new_session=True,
        pass_fds=(event_write, release_read),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    os.close(event_write)
    os.close(release_read)
    try:
        ready = b""
        for _ in events:
            if not select.select([event_read], [], [], 10)[0]:
                break
            ready += os.read(event_read, 1)
        if sorted(ready) != sorted(events):
            raise RuntimeError(f"got {ready!r}, expected {events!r}")
        if stop is not None and not before_capture:
            child.send_signal(stop)
        if blocked_lift or before_capture:
            os.write(release_write, b"\n")
        status = child.wait(timeout=10)
        calls = sudo_log.read_text().splitlines()
        writes = [line.rsplit("=", 1)[-1] for line in calls]
        observed_signal = signal_file.read_text()
        final_setting = setting.read_text().strip()
        return (status, observed_signal, forked_file.exists(), writes,
                final_setting)
    finally:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait(timeout=10)
        os.close(event_read)
        os.close(release_write)


game_with_handlers = [fixtures / "signal-identity"]
checks = [
    ("TERM while workspace lookup is blocked", game_with_handlers,
     b"GW", signal.SIGTERM, (42, "TERM", True, ["0", "1"], "1")),
    ("INT while workspace lookup is blocked", game_with_handlers,
     b"GW", signal.SIGINT, (7, "INT", True, ["0", "1"], "1")),
    ("TERM during the lift cancels launch", ["/bin/true"],
     b"L", signal.SIGTERM, (143, "", False, ["0", "1"], "1")),
    ("INT during the lift cancels launch", ["/bin/true"],
     b"L", signal.SIGINT, (130, "", False, ["0", "1"], "1")),
    ("TERM after fork and before PID capture", game_with_handlers,
     b"G", signal.SIGTERM, (42, "TERM", True, ["0", "1"], "1")),
    ("INT after fork and before PID capture", game_with_handlers,
     b"G", signal.SIGINT, (7, "INT", True, ["0", "1"], "1")),
    ("game cannot start after the lift", [fixtures / "missing-game"],
     b"", None, (127, "", True, ["0", "1"], "1")),
]
failed = False
print("       Status, game signal, forked, writes, final setting")
for name, game, events, stop, expected in checks:
    try:
        actual = startup_case(game, events, stop)
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        actual = str(error)
    failed |= actual != expected
    print(f"       {name}: {actual!r}")
    if actual != expected:
        print(f"       expected: {expected!r}")
sys.exit(failed)
PY
then
  ok "startup preserves signal, game status and split-lock setting"
else
  no "startup preserves signal, game status and split-lock setting" \
     "all startup checks pass" "see observations above"
fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

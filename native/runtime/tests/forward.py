"""Run with python3 tests/forward.py from the pinned offline Blood environment."""
import fcntl
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import socket
import subprocess as sp
import sys
import tempfile
import time
import unittest

# Keep entry points in disposable packages. Only the fixture receives signals.
CALLER = """
namespace haoshoku_runtime
pub fn main() -> u8 {
    provide { std.sys.SystemStdio, std.sys.SystemProcess, std.sys.Net.Live, std.sys.Clock.Live,
        std.sys.Poll.Live, std.sys.Signals.Live,
        std.sys.SystemFs, std.sys.SystemEnv } {
        let args = std.os.args()
        if args[0] == "resume" {
            let opts = Options { stdout: .Forward, stderr: .Forward }
            let result = execute(args.slice(3, args.len()), opts)
            if result.stdout != args[1] { return 11 }
            if result.stderr != args[2] { return 12 }
            return result.code
        }
        if args[0] == "inherit" {
            let timed = Options { stdout: .Forward, stderr: .Forward, timeoutMs: 2000 }
            return execute(args.slice(1, args.len()), timed).code
        }
        if args[0] == "capture" {
            provide { std.sys.Stdio.Capture } {
                let capture = Options { stdout: .Forward, stderr: .Forward, timeoutMs: 2000 }
                let result = executeInjected(["/bin/sh", "-c", "echo out; echo err >&2; exit 9"], capture)
                if result.code != 9 { return 11 }
                if (std.sys.Stdio.Capture.stdout_text() ?? "") != "out\\n" { return 12 }
                if (std.sys.Stdio.Capture.stderr_text() ?? "") != "err\\n" { return 13 }
                return 0
            }
        }
        let opts = Options { stdout: .Forward, stderr: .Forward, ignoreInput: true,
            timeoutMs: if args[0] == "short" { 300 } else { 2600 } }
        execute(args.slice(1, args.len()), opts).code
    }
}
"""


def build(root, caller):
    cache = root / "db"
    root = root / "package"
    source = Path(__file__).resolve().parents[1]
    shutil.copytree(source / "src", root / "src")
    shutil.copy(source / "package.blood", root)
    (root / "src/main.blood").write_text(caller)
    sp.run(["blood", "build", "haoshoku_runtime.main", "-o", "fixture"], cwd=root, check=True,
           env=dict(os.environ, BLOOD_DB=str(cache)))
    return root / "fixture"


class Forward(unittest.TestCase):
    def launch(self, mode, script, **kwargs):
        child = sp.Popen([fixture, mode, "/bin/sh", "-c", script], cwd=work,
                         start_new_session=True, **kwargs)
        self.addCleanup(self.stop, child)
        return child

    @staticmethod
    def stop(child):
        if child.poll() is None:
            child.kill()
            child.wait()

    def terminal(self):
        master, slave = pty.openpty()  # Keep cooked mode, including LF -> CRLF.
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        return master, slave

    def test_capture_is_independent_of_host(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        self.addCleanup(os.close, writer)
        os.set_blocking(writer, False)
        while True:
            try:
                os.write(writer, bytes(4096))
            except BlockingIOError:
                break
        os.set_blocking(writer, True)
        for fd in [writer, sp.DEVNULL]:
            self.assertEqual(self.launch("capture", "", stdout=fd, stderr=fd).wait(timeout=.8), 0)
        closed = sp.run(["/bin/sh", "-c", 'exec "$1" capture 1>&- 2>&-', "fixture", fixture],
                        start_new_session=True, timeout=.8)
        self.assertEqual(closed.returncode, 0)

    def test_timed_inherited_pipe(self):
        # A harness-owned pipe checks inheritance independently of terminal foreground groups.
        script = 'IFS= read -r line && echo "$line" && exit 7'
        started = time.monotonic()
        child = self.launch("inherit", script, stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE)
        output, error = child.communicate(b"reading complete\n", timeout=2)
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual((output, error, child.returncode), (b"reading complete\n", b"", 7))

    def test_device_preserves_capture_and_opposite_pipe(self):
        args = [fixture, "resume", "out", "err", "/bin/sh", "-c", "printf out; printf err >&2; exit 7"]
        for device in ["/dev/null", "/dev/full"]:
            for channel in ["stdout", "stderr"]:
                with self.subTest(device=device, channel=channel), open(device, "wb") as sink:
                    streams = {"stdout": sp.PIPE, "stderr": sp.PIPE}
                    streams[channel] = sink
                    result = sp.run(args, cwd=work, start_new_session=True, timeout=3, **streams)
                    self.assertEqual(result.returncode, 7)
                    expected = (None, b"err") if channel == "stdout" else (b"out", None)
                    self.assertEqual((result.stdout, result.stderr), expected)

    def test_resume_after_backpressure(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        self.addCleanup(os.close, writer)
        flags = fcntl.fcntl(writer, fcntl.F_GETFL)
        # A single page has no free pipe slot after the first native burst.
        page = os.sysconf("SC_PAGE_SIZE")
        fcntl.fcntl(writer, fcntl.F_SETPIPE_SZ, page)
        capacity = fcntl.fcntl(writer, fcntl.F_GETPIPE_SZ)
        self.assertEqual(capacity, page)
        script = """
import array, fcntl, os, select, sys, termios, time

def gate(marker):
    if not select.select([0], [], [], 10)[0] or os.read(0, 1) != marker:
        sys.exit(21)

os.write(1, sys.argv[1].encode())
gate(b"?")
os.write(1, sys.argv[2].encode())
deadline = time.monotonic() + 10
pending = array.array("i", [0])
while True:
    fcntl.ioctl(1, termios.FIONREAD, pending)
    if not pending[0]:
        break
    if time.monotonic() >= deadline:
        sys.exit(20)
    time.sleep(.005)
os.write(2, b"drained")
gate(b"+")
os.write(1, sys.argv[3].encode())
sys.exit(7)
"""
        first, second = "initial " * 512, "waiting"
        later = "A" * 512 + "B" * 512 + "C" * 512
        args = [fixture, "resume", first + second + later, "drained",
                sys.executable, "-I", "-c", script, first, second, later]
        with sp.Popen(args, cwd=work, start_new_session=True, stdin=sp.PIPE,
                      stdout=writer, stderr=sp.PIPE) as child:
            try:
                self.assertTrue(select.select([reader], [], [], 12)[0])
                started = time.monotonic()
                self.assertFalse(select.select([], [writer], [], 0)[1])
                self.assertFalse(select.select([], [writer], [], 1.25)[1])
                os.write(child.stdin.fileno(), b"?")
                self.assertTrue(select.select([child.stderr], [], [], 12)[0])
                self.assertEqual(os.read(child.stderr.fileno(), 7), b"drained")
                self.assertGreaterEqual(time.monotonic() - started, 1)
                self.assertIsNone(child.poll())
                self.assertFalse(select.select([], [writer], [], 0)[1])
                self.assertEqual(os.read(reader, capacity), first[:512].encode())
                os.write(child.stdin.fileno(), b"+")
                data = bytearray()
                deadline = time.monotonic() + 12
                while child.poll() is None:
                    if time.monotonic() >= deadline:
                        self.fail("resumed child did not exit")
                    if select.select([reader], [], [], .05)[0]:
                        data.extend(os.read(reader, capacity))
                if select.select([reader], [], [], 0)[0]:
                    data.extend(os.read(reader, capacity))
                _, errors = child.communicate(timeout=3)
                self.assertEqual(errors, b"")
                self.assertEqual(child.returncode, 7)
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait(timeout=3)
        self.assertEqual(fcntl.fcntl(writer, fcntl.F_GETFL), flags)
        # The second chunk may still be in flight when the display drains.
        resumed = data.removeprefix(second.encode())
        self.assertEqual(len(resumed), len(later), "resumed stdout bytes")
        self.assertEqual(resumed, later.encode())

    def test_exact_delivery(self):
        data = b"".join(b"%079d\n" % i for i in range(2500))
        (work / "lines").write_bytes(data)
        for channel in ["stdout", "stderr", "socket"]:
            with self.subTest(channel=channel):
                if channel == "socket":
                    left, right = socket.socketpair()
                    self.addCleanup(left.close)
                    self.addCleanup(right.close)
                    reader, writer = left.fileno(), right.fileno()
                    expected = data
                else:
                    reader, writer = self.terminal()
                    expected = data.replace(b"\n", b"\r\n")
                os.set_blocking(writer, False)
                err = channel == "stderr"
                child = self.launch("long", "cat lines" + (" >&2" if err else ""),
                                    **{"stderr" if err else "stdout": writer})
                time.sleep(.075)
                got = bytearray()
                deadline = time.monotonic() + 4
                while time.monotonic() < deadline:
                    if select.select([reader], [], [], .05)[0]:
                        got.extend(os.read(reader, 333))
                        time.sleep(.0005)
                    elif child.poll() is not None:
                        break
                self.assertEqual(child.wait(timeout=1), 0)
                self.assertFalse(os.get_blocking(writer))
                self.assertEqual(len(got), len(expected))
                self.assertTrue(got == expected)

    def test_socket_throughput(self):
        data = b"".join(b"%079d\n" % i for i in range(2500))
        (work / "socket-data").write_bytes(data)
        for channel in ["stdout", "stderr"]:
            for blocking, small in [(True, False), (False, True), (True, True)]:
                with self.subTest(channel=channel, blocking=blocking, small=small):
                    rx, tx = socket.socketpair()
                    with rx, tx:
                        if small:
                            tx.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1)
                        tx.setblocking(blocking)
                        rx.settimeout(3)
                        script = "cat socket-data" + (" >&2" if channel == "stderr" else "")
                        started = time.monotonic()
                        child = self.launch("long", script, **{channel: tx})
                        got = bytearray()
                        while time.monotonic() - started < 4:
                            if not select.select([rx], [], [], .05)[0]:
                                if child.poll() is not None:
                                    break
                                continue
                            got.extend(rx.recv(65536))
                            time.sleep(.005)
                        else:
                            self.fail("socket delivery stalled")
                        self.assertEqual(child.wait(timeout=1), 0)
                        self.assertEqual(os.get_blocking(tx.fileno()), blocking)
                        self.assertEqual(len(got), len(data))
                        self.assertTrue(got == data)

    def test_socket_stall_and_reader_loss(self):
        for blocking in [True, False]:
            for closed in [True, False]:
                with self.subTest(blocking=blocking, closed=closed):
                    rx, tx = socket.socketpair()
                    with rx, tx:
                        tx.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1)
                        tx.setblocking(blocking)
                        child = self.launch("short", "head -c 400000 /dev/zero; exit 9", stdout=tx)
                        self.assertTrue(select.select([rx], [], [], 1)[0])
                        if closed:
                            rx.close()
                        self.assertEqual(child.wait(timeout=1), 9 if closed else 124)
                        self.assertEqual(os.get_blocking(tx.fileno()), blocking)

    def test_stalled_terminal(self):
        for mode, delay, status in [("long", "", 3), ("short", "; sleep 4", 124),
                                    ("long", "; sleep 4", 124)]:
            with self.subTest(mode=mode, status=status):
                _, slave = self.terminal()
                start = time.monotonic()
                child = self.launch(mode, "yes abcdef | head -c 200000" + delay + "; exit 3", stdout=slave)
                self.assertEqual(child.wait(timeout=3.5), status)
                elapsed = time.monotonic() - start
                if status == 3:
                    self.assertLess(elapsed, 2)
                elif mode == "short":
                    self.assertLess(elapsed, 1)
                else:
                    self.assertGreater(elapsed, 2.4)
                self.assertTrue(os.get_blocking(slave))

    def test_interrupt_stalled_terminal(self):
        for sig in [signal.SIGINT, signal.SIGTERM]:
            with self.subTest(sig=sig):
                master, slave = self.terminal()
                child = self.launch("long", "sleep 4 & echo $! > pid; yes abcdef | head -c 200000; wait",
                                    stderr=slave, stdout=slave)
                self.assertTrue(select.select([master], [], [], 1)[0])
                time.sleep(.15)
                child.send_signal(sig)
                self.assertEqual(child.wait(timeout=1), 128 + sig)
                pid = int((work / "pid").read_text())
                stat = Path(f"/proc/{pid}/stat")
                for _ in range(50):
                    try:
                        if stat.read_text().split()[2] == "Z":
                            break
                    except FileNotFoundError:
                        break
                    time.sleep(.01)
                else:
                    self.fail("descendant survived interruption")

    def test_regular_file(self):
        with (work / "file").open("wb") as stream:
            child = self.launch("long", "head -c 655360 /dev/zero; exit 7", stdout=stream)
            self.assertEqual(child.wait(timeout=3), 7)
        self.assertEqual((work / "file").read_bytes(), bytes(655360))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        fixture = build(work, CALLER)
        unittest.main()

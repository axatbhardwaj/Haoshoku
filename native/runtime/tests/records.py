"""Run with python3 -B tests/records.py from the pinned offline Blood environment."""
import os
from pathlib import Path
import pty
import select
import signal
import time
import subprocess as sp
import tempfile
import termios
import unittest

from forward import build

CALLER = r"""
namespace haoshoku_runtime
pub fn main() -> u8 {
    provide { std.sys.SystemStdio, std.sys.SystemProcess, std.sys.Net.Live, std.sys.Clock.Live, std.sys.SystemEnv,
        std.sys.SystemFs, std.os.Libc, std.sys.Tty.Live, std.sys.Poll.Live, std.sys.Signals.Live } {
        if std.os.args()[0] == "select" {
            return match promptSelect("OS", ["Arch / Omarchy", "Debian Server"], 1) {
                .Chosen(index) => if index == 0 { 0 } else { 1 },
                .Cancelled => 130,
                .Unavailable => 2,
            }
        }
        if std.os.args()[0] == "text" {
            return match promptText("Name", "Sam") {
                .Value(value) => if value == "Sam" { 0 } else if value == "René" { 1 } else { 2 },
                .Cancelled => 130,
                .Unavailable => 3,
            }
        }
        if std.os.args()[0] != "log" {
            let code: u8 = match promptUser("Continue?", true) {
                .Accepted => 0,
                .Declined => 1,
                .Cancelled => 130,
            }
            if std.os.args()[0] == "linger" { std.sys.Clock.sleep(std.time.millis(400)) }
            return code
        }
        let log = startRunLog("logs", std.sys.Clock.wall(), Header {})
        if log.path.is_empty() { return 11 }
        let options = Options { stdout: .Forward, stderr: .Forward, timeoutMs: 2600 }
        let outcome = log.command(["/bin/sh", "-c", "cat lines; echo done >&2; exit 7"], options)
        if outcome.stderr != "done\n" { return 12 }
        outcome.code
    }
}
"""


class Records(unittest.TestCase):
    def terminal(self):
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        return master, slave

    def test_answer_does_not_consume_termination(self):
        for sig, signal_first in [(signal.SIGTERM, True), (signal.SIGINT, True), (signal.SIGTERM, False)]:
            with self.subTest(sig=sig, signal_first=signal_first):
                master, slave = self.terminal()
                before = termios.tcgetattr(slave)
                with sp.Popen([fixture, "linger"], cwd=work, stdin=slave, stdout=slave,
                              stderr=slave, start_new_session=True) as child:
                    try:
                        self.assertTrue(select.select([master], [], [], 2)[0])
                        self.assertIn(b"Continue?", os.read(master, 512))
                        if signal_first:
                            child.send_signal(sig)
                        os.write(master, b"y")
                        if not signal_first:
                            child.send_signal(sig)
                        self.assertEqual(child.wait(timeout=2), -sig)
                        self.assertEqual(termios.tcgetattr(slave), before)
                    finally:
                        if child.poll() is None:
                            child.kill()

    def test_settling_discards_queued_input_only(self):
        master, slave = self.terminal()
        before = termios.tcgetattr(slave)
        with sp.Popen([fixture, "prompt"], cwd=work, stdin=slave, stdout=slave,
                      stderr=sp.PIPE, start_new_session=True) as child:
            try:
                os.write(master, b"y\n")
                self.assertTrue(select.select([child.stderr], [], [], 2)[0])
                self.assertIn(b"Continue?", os.read(child.stderr.fileno(), 512))
                os.write(master, b"n")
                self.assertEqual(child.wait(timeout=2), 1)
                self.assertEqual(termios.tcgetattr(slave), before)
            finally:
                if child.poll() is None:
                    child.kill()

    def test_external_signal_restores_terminal(self):
        for sig, phase in [(signal.SIGTERM, "settling"), (signal.SIGINT, "answer"),
                           (signal.SIGTERM, "answer"), (signal.SIGTERM, "escape")]:
            with self.subTest(sig=sig, phase=phase):
                master, slave = self.terminal()
                before = termios.tcgetattr(slave)
                child = sp.Popen([fixture, "prompt"], cwd=work, stdin=slave, stdout=slave,
                                 stderr=slave, start_new_session=True)
                try:
                    if phase == "settling":
                        time.sleep(.1)
                    else:
                        self.assertTrue(select.select([master], [], [], 2)[0])
                        self.assertIn(b"Continue?", os.read(master, 512))
                        self.assertFalse(termios.tcgetattr(slave)[3] & termios.ICANON)
                        if phase == "escape":
                            os.write(master, b"\x1b")
                            time.sleep(.02)
                    child.send_signal(sig)
                    self.assertEqual(child.wait(timeout=1), -sig)
                    if phase == "settling":
                        self.assertFalse(select.select([master], [], [], 0)[0])
                    self.assertEqual(termios.tcgetattr(slave), before)
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()
                    termios.tcsetattr(slave, termios.TCSANOW, before)

    def test_keyboard_restoration(self):
        for answer, expected in [(b"y", 0), (b"n", 1), (b"\x03", 130), (b"\x04", 130), (b"\x1b", 130)]:
            with self.subTest(answer=answer):
                master, slave = self.terminal()
                before = termios.tcgetattr(slave)
                with sp.Popen([fixture, "prompt"], cwd=work, stdin=slave, stdout=slave,
                              stderr=slave, start_new_session=True) as child:
                    try:
                        self.assertTrue(select.select([master], [], [], 2)[0])
                        self.assertIn(b"Continue?", os.read(master, 512))
                        os.write(master, answer)
                        self.assertEqual(child.wait(timeout=2), expected)
                        self.assertEqual(termios.tcgetattr(slave), before)
                    finally:
                        if child.poll() is None:
                            child.kill()

    def test_line_prompts_restore_keyboard(self):
        for mode, answers, expected in [
            ("select", [b"0\r", b"1\r"], 0), ("select", [b"\r"], 1),
            ("text", [b"\r"], 0), ("text", [" Renéx\x7f \r".encode()], 1),
            ("select", [b"\x03"], 130), ("text", [b"\x04"], 130),
        ]:
            with self.subTest(mode=mode, answers=answers):
                master, slave = self.terminal()
                before = termios.tcgetattr(slave)
                with sp.Popen([fixture, mode], cwd=work, stdin=slave, stderr=slave,
                              start_new_session=True) as child:
                    try:
                        hint = b"2. Debian Server (default)" if mode == "select" else b"Name [Sam]"
                        for answer in answers:
                            output = b""
                            while hint not in output:
                                self.assertTrue(select.select([master], [], [], 2)[0])
                                output += os.read(master, 512)
                            os.write(master, answer)
                        self.assertEqual(child.wait(timeout=2), expected)
                        self.assertEqual(termios.tcgetattr(slave), before)
                    finally:
                        if child.poll() is None:
                            child.kill()

    def test_lost_confirmation(self):
        for answer, expected in [(b"y", 1), (b"\r", 1), (b"\x03", 130)]:
            with self.subTest(answer=answer):
                master, slave = self.terminal()
                before = termios.tcgetattr(slave)
                child = sp.Popen([fixture, "prompt"], cwd=work, stdin=slave, stderr=sp.PIPE,
                                 start_new_session=True)
                try:
                    self.assertTrue(select.select([child.stderr], [], [], 2)[0])
                    self.assertIn(b"Continue?", os.read(child.stderr.fileno(), 512))
                    child.stderr.close()
                    os.write(master, answer)
                    self.assertEqual(child.wait(timeout=2), expected)
                    self.assertEqual(termios.tcgetattr(slave), before)
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()
                    child.stderr.close()

    def test_log_command_uses_live_supervision(self):
        _, slave = self.terminal()
        (work / "lines").write_bytes(b"abcdef\n" * 30000)
        child = sp.run([fixture, "log"], stdout=slave, stderr=sp.PIPE, cwd=work,
                       start_new_session=True, timeout=3.5)
        self.assertEqual(child.returncode, 7)
        self.assertEqual(child.stderr, b"done\n")
        log, = (work / "logs").glob("*.log")
        self.assertIn("Exit: 7", log.read_text())
        lines = log.read_text().splitlines()
        start = lines.index("Stdout (last 50 lines):")
        self.assertEqual(lines.count("abcdef"), 50)
        self.assertEqual(lines[start + 1:start + 51], ["abcdef"] * 50)
        self.assertIn("[output capped]", lines)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        fixture = build(work, CALLER)
        unittest.main()

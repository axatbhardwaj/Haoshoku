"""Run with python3 -B tests/sudo_session.py from the offline Blood environment."""
import os
from pathlib import Path
import shutil
import signal
import subprocess as sp
import tempfile
import time
import unittest

CALLER = r"""
namespace fixture
pub fn main() -> u8 {
    provide { std.sys.Host } {
        let result = haoshoku_tooling.withLiveSudoSession({ =>
            std.sys.Clock.sleep(std.time.millis(30000))
            0u8
        })
        result ?? 1
    }
}
"""


class Session(unittest.TestCase):
    def test_interruption_during_blocking_setup(self):
        for sig in (signal.SIGINT, signal.SIGTERM):
            with self.subTest(signal=sig), tempfile.TemporaryDirectory() as home:
                marker = Path(home, "ticks")
                sudo = Path(home, "sudo")
                sudo.write_text("""#!/bin/sh
[ "$*" = "-v" ] && exit 0
[ "$*" = "-n -v" ] || exit 2
echo "$$" >> ticks
echo unexpected
echo unexpected >&2
exit 1
""")
                sleep = Path(home, "sleep")
                sleep.write_text('#!/bin/sh\n[ "$1" = 60 ] || exit 2\nexec /bin/sleep 1\n')
                sudo.chmod(0o700)
                sleep.chmod(0o700)
                with sp.Popen([fixture], cwd=home, stdout=sp.PIPE, stderr=sp.PIPE,
                              env={"HOME": home, "PATH": home}, start_new_session=True) as child:
                    try:
                        deadline = time.monotonic() + 5
                        while not marker.exists() or not marker.stat().st_size:
                            self.assertIsNone(child.poll())
                            self.assertLess(time.monotonic(), deadline)
                            time.sleep(0.02)
                        group = int(Path(f"/proc/{child.pid}/task/{child.pid}/children").read_text())
                        self.assertEqual(os.getpgid(group), group)
                        child.send_signal(sig)
                        self.assertEqual(child.wait(timeout=2), -sig)
                        self.assertEqual(child.communicate(timeout=2), (b"", b""))
                        ticks = marker.read_bytes()
                        time.sleep(1.1)
                        self.assertEqual(marker.read_bytes(), ticks)
                        for stat in Path("/proc").glob("[0-9]*/stat"):
                            try:
                                state, _, pgid, *_ = stat.read_bytes().rsplit(b") ", 1)[1].split()
                            except (FileNotFoundError, ProcessLookupError):
                                continue
                            if int(pgid) == group:
                                self.assertEqual(state, b"Z", str(stat))
                    finally:
                        if child.poll() is None:
                            child.kill()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        workspace = shutil.copytree(Path(__file__).resolve().parents[2], root / "native")
        app = workspace / "fixture"
        app.mkdir()
        (app / "main.blood").write_text(CALLER)
        (app / "package.blood").write_text("""
Package {
    name: "fixture"
    caps: [.Process, .Clock, .Stdio, .Env, .Fs, .Net, .Tty]
    deps: [
        Dep { name: "haoshoku_tooling", caps: [.Process, .Clock, .Stdio, .Env, .Fs, .Net, .Tty], allow_ffi: true }
    ]
}
""")
        fixture = root / "fixture"
        sp.run(["blood", "build", "fixture.main", "-o", fixture],
               cwd=workspace, check=True, env=dict(os.environ, BLOOD_DB=str(root / "db")))
        unittest.main()

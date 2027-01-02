"""Run python3 -B native/packages/test_offline.py REVISION from its clean full
export with Git objects available. Use a disposable networkless environment
with npm, Python 3.12+, Bash, coreutils, curl and tar. Never use release binaries.
"""

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile


ROOT = Path.cwd()
SELECTOR = "native/packages/haoshoku"
QML = "src/helpers/kde_connect_commands_writer.qml"
SCRIPT = "configs/scripts/haoshoku-browser"
TARGETS = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory(root):
    files = {}
    for path in root.rglob("*"):
        assert not path.is_symlink(), path
        if not path.is_dir():
            assert path.is_file(), path
            files[str(path.relative_to(root))] = (
                stat.S_IMODE(path.stat().st_mode), digest(path.read_bytes())
            )
    return files


def verify(label, actual, expected):
    missing = expected.keys() - actual.keys()
    extra = actual.keys() - expected.keys()
    changed = [p for p in actual.keys() & expected.keys() if actual[p] != expected[p]]
    assert not (missing or extra or changed), (label, missing, extra, changed)
    print(label, len(actual), "files, inventory SHA256", digest(json.dumps(actual, sort_keys=True).encode()))


def resources(revision):
    listing = subprocess.check_output([
        "git", "ls-tree", "-rz", revision, "--", "common", "configs", "icons", "deskback", QML,
    ])
    files = {}
    for row in listing.rstrip(b"\0").split(b"\0"):
        meta, name = row.decode().split("\t", 1)
        mode, kind, oid = meta.split()
        assert kind == "blob" and mode in ("100644", "100755"), name
        data = (ROOT / name).read_bytes()
        assert hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == oid, name
        files[name] = (int(mode, 8) & 0o777, digest(data))
    assert QML in files and files[SCRIPT][0] == 0o755
    print(len(files), "resources,", sum(m == 0o755 for m, _ in files.values()), "executable")
    return files


def check_tar(path, expected, prefix=""):
    print(path.name, digest(path.read_bytes()))
    files = {}
    with tarfile.open(path) as archive:
        for member in archive:
            assert member.isfile() and member.name.startswith(prefix), member
            name = member.name.removeprefix(prefix)
            assert name not in files, name
            files[name] = (member.mode, digest(archive.extractfile(member).read()))
    verify(path.name, files, expected)


def executable(path, script):
    path.write_text("#!/bin/sh\nset -eu\n" + script)
    path.chmod(0o755)


def probe(command, machine, cwd, tools, os_name="Linux", error=None):
    args = ["", "two words", "--leading", "*"]
    result = subprocess.run(
        [command, *args], cwd=cwd, capture_output=True,
        env={"PATH": str(tools), "OS_NAME": os_name, "CPU": machine},
    )
    if error:
        assert result.returncode and not result.stdout and error in result.stderr, result
        print("Rejected", result.stderr.decode().strip())
        return
    marker = (ROOT / QML).read_bytes()
    expected = [TARGETS[machine], *args]
    assert result.returncode == 37 and not result.stderr, result
    assert result.stdout == b"".join(s.encode() + b"\0" for s in expected) + marker
    print(command, machine, expected, "exit 37, QML SHA256", digest(marker))


def check_npm(work, output, assets, programs, tools, cwd):
    stage = output / "npm"
    current = json.loads((ROOT / "package.json").read_text())
    manifest = json.loads((stage / "package.json").read_text())
    expected = assets | programs | {
        "README.md": (0o644, digest((ROOT / "README.md").read_bytes())),
        SELECTOR: (0o755, digest((ROOT / SELECTOR).read_bytes())),
    }
    assert manifest == {
        "name": current["name"], "version": current["version"], "repository": current["repository"],
        "bin": {"haoshoku": SELECTOR}, "files": [SELECTOR, *programs, *sorted(assets)],
    }
    expected["package.json"] = (0o644, digest((stage / "package.json").read_bytes()))
    verify("npm stage", inventory(stage), expected)

    prefix = work / "empty prefix"
    prefix.mkdir()
    flags = ["--offline", "--ignore-scripts", "--no-audit", "--no-fund",
             "--no-update-notifier", "--cache", work / "cache", "--loglevel=error"]
    env = {"HOME": str(work), "PATH": os.environ["PATH"], "TMPDIR": str(work)}
    subprocess.run(["npm", "pack", *flags, "--pack-destination", work], cwd=stage, env=env, check=True)
    package, = work.glob("*.tgz")
    check_tar(package, expected, "package/")
    subprocess.run(["npm", "install", *flags, "--global", "--prefix", prefix, package],
                   cwd=work, env=env, check=True)
    root = prefix / "lib/node_modules/haoshoku"
    verify("global install", inventory(root), expected)
    command = prefix / "bin/haoshoku"
    print(command, "->", command.readlink(), "->", command.resolve())
    assert command.resolve(strict=True) == root / SELECTOR

    absolute = work / "absolute"
    absolute.symlink_to(command)
    nested = work / "links"
    nested.mkdir()
    (nested / "next").symlink_to("../absolute")
    link = nested / "first link"
    link.symlink_to("next")
    for machine in TARGETS:
        probe(command, machine, cwd, tools)
        probe(link, machine, cwd, tools)
    probe(command, "amd64", cwd, tools, os_name="Darwin", error=b"Unsupported operating system")
    probe(command, "sparc", cwd, tools, error=b"Unsupported architecture")

    target = "haoshoku-linux-x64"
    for name, content in [(QML, None), (SCRIPT, b"changed"), ("tests/probe.py", b"extra"),
                          (target, (root / "haoshoku-linux-arm64").read_bytes()), (target, None)]:
        path = root / name
        if content is None:
            path.unlink()
        else:
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(content)
        try:
            verify("altered install", inventory(root), expected)
        except AssertionError as mismatch:
            assert name in str(mismatch), mismatch
            print("Rejected", mismatch)
        else:
            raise AssertionError(f"Undetected change: {name}")
        if name == target and content is None:
            probe(command, "amd64", cwd, tools, error=b"Missing executable")
        if name in expected:
            shutil.copy2(stage / name, path)
        else:
            path.unlink()
            path.parent.rmdir()
    verify("restored install", inventory(root), expected)


def check_installer(work, output, linux, tools, cwd):
    script = (ROOT / "install.sh").read_bytes()
    home = work / "installer home"
    home.mkdir()
    command = home / ".local/bin/haoshoku"
    custom = home / "custom path/haoshoku"
    env = {
        "HOME": str(home), "PATH": f"{tools}:/usr/bin:/bin", "CPU": "amd64",
        "HAOSHOKU_BASE_URL": output.as_uri(), "HAOSHOKU_HOME": str(custom),
    }

    def pipe(data=script):
        return subprocess.run(["bash"], cwd=cwd, env=env, input=data, capture_output=True)

    lines = script.splitlines(keepends=True)
    for end in range(1, len(lines)):
        pipe(b"".join(lines[:end]))
        assert not list(home.iterdir()), end
    env["CPU"] = "sparc"
    result = pipe()
    assert result.returncode and b"Unsupported architecture" in result.stderr, result
    assert not list(home.iterdir())
    print("No files after", len(lines) - 1, "truncated pipes or unsupported CPU")

    for machine, destination in [("amd64", custom), ("aarch64", home / ".local/share/haoshoku")]:
        env.update(CPU=machine, HAOSHOKU_HOME=str(custom) if destination == custom else "")
        result = pipe()
        assert result.returncode == 0 and b"not on PATH" in result.stderr, result
        print(destination, "->", destination.readlink(), command, "->", command.readlink())
        assert command.readlink() == destination / "haoshoku"
        expected = linux[TARGETS[machine]]
        verify("fresh install", inventory(destination.resolve()), expected)
        probe(command, machine, cwd, tools)

        previous = destination.resolve()
        (previous / "configs/stale").touch()
        env["PATH"] = f"{command.parent}:{tools}:/usr/bin:/bin"
        result = pipe()
        assert result.returncode == 0 and b"PATH" not in result.stderr, result
        assert not previous.exists()
        installed = destination.resolve(strict=True)
        verify("replacement", inventory(installed), expected)

        env["HAOSHOKU_TARBALL"] = (work / "missing.tar.gz").as_uri()
        result = pipe()
        assert result.returncode and b"Download failed" in result.stderr, result
        assert destination.resolve(strict=True) == installed
        verify("after failed download", inventory(installed), expected)
        probe(command, machine, cwd, tools)
        del env["HAOSHOKU_TARBALL"]
        env["PATH"] = f"{tools}:/usr/bin:/bin"


def run(work, revision):
    assets = resources(revision)
    tools, cwd, binaries = work / "tools", work / "empty", work / "programs"
    for folder in (tools, cwd, binaries):
        folder.mkdir()
    for name in ("readlink", "cat"):
        (tools / name).symlink_to(shutil.which(name))
    executable(tools / "uname", '''case "$1" in
    -s) echo "$OS_NAME" ;;
    -m) echo "$CPU" ;;
    *) exit 2 ;;
esac
''')
    programs = {}
    linux = {}
    for arch in ("x64", "arm64"):
        name = f"haoshoku-linux-{arch}"
        program = binaries / name
        executable(program, f'''self=$(readlink -f -- "$0")
printf '%s\\0' {arch} "$@"
cat "${{self%/*}}/{QML}"
exit 37
''')
        programs[name] = (0o755, digest(program.read_bytes()))
        linux[arch] = assets | {"haoshoku": programs[name]}

    output = work / "package output"
    subprocess.run([sys.executable, "native/packages/stage.py", revision, binaries, output], check=True)
    for arch, expected in linux.items():
        check_tar(output / f"haoshoku-linux-{arch}.tar.gz", expected)
    check_npm(work, output, assets, programs, tools, cwd)
    check_installer(work, output, linux, tools, cwd)
    assert not list(cwd.iterdir())


if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 2:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory() as scratch:
        run(Path(scratch), sys.argv[1])
    print("Offline package checks passed, temporary prefix and installs removed")

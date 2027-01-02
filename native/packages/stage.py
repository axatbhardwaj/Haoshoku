"""From the repository root, run stage.py REVISION BIN_DIR NEW_OUTPUT.

BIN_DIR supplies executable haoshoku-linux-x64 and haoshoku-linux-arm64.
Only NEW_OUTPUT/npm is an npm pack input. Keep the pack destination outside it.
Requires Git and Python 3.12+.
"""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile


RESOURCES = ("configs", "common", "deskback", "icons",
             "src/helpers/kde_connect_commands_writer.qml")
SELECTOR = "native/packages/haoshoku"
PROGRAMS = ("haoshoku-linux-x64", "haoshoku-linux-arm64")


def stage(revision, binaries, output):
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        text=True,
    ).strip()
    if output.exists():
        raise FileExistsError(output)
    for name in PROGRAMS:
        program = binaries / name
        if not program.is_file() or not program.stat().st_mode & 0o111:
            raise ValueError(f"Missing executable: {program}")

    with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
        build = Path(scratch) / "build"
        npm = build / "npm"
        npm.mkdir(parents=True)
        # Read the commit directly so a dirty checkout cannot supply release files.
        source = Path(scratch) / "inputs.tar"
        subprocess.run([
            "git", "-c", "tar.umask=0022", "archive", "--format=tar", "-o", source,
            commit, "--", *RESOURCES, "package.json", "README.md", SELECTOR,
        ], check=True)
        with tarfile.open(source) as archive:
            for entry in archive:
                if not entry.isdir() and not entry.isfile():
                    raise ValueError(f"Expected regular file: {entry.name}")
                archive.extract(entry, npm, filter="data")

        resources = []
        for name in RESOURCES:
            path = npm / name
            if path.is_file():
                resources.append(name)
            else:
                resources.extend(str(p.relative_to(npm)) for p in path.rglob("*") if p.is_file())
        resources.sort()
        for name in PROGRAMS:
            shutil.copyfile(binaries / name, npm / name)
            (npm / name).chmod(0o755)
            with tarfile.open(build / (name + ".tar.gz"), "w:gz") as linux:
                linux.add(npm / name, "haoshoku")
                for path in resources:
                    linux.add(npm / path, path)

        manifest = npm / "package.json"
        current = json.loads(manifest.read_text())
        metadata = {key: current[key] for key in ("name", "version", "repository")}
        metadata["bin"] = {"haoshoku": SELECTOR}
        metadata["files"] = [SELECTOR, *PROGRAMS, *resources]
        manifest.write_text(json.dumps(metadata, indent=2) + "\n")
        build.rename(output)
    print(f"Staged {commit}: {len(resources)} resources, {output}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    stage(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))

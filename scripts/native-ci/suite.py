from collections import Counter
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


VERSION = "0.0.26"
ORIGINAL_MEMBERS = ("arguments", "files", "runtime", "versioning")
PROGRAM_MEMBERS = ("cli", "cutover")
TOKEN = re.compile(r'//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|[A-Za-z_]\w*|[^\s]')


@dataclass(frozen=True)
class Member:
    path: Path
    name: str
    caps: list[str]
    ffi: bool


def require(condition, message):
    if not condition:
        raise ValueError(message)


def manifest_fields(path, kind):
    tokens = [
        token for token in TOKEN.findall(path.read_text(encoding="utf-8"))
        if not token.startswith(("//", "/*"))
    ]
    require(tokens[:2] == [kind, "{"] and tokens[-1:] == ["}"],
            f"{path} must declare a {kind}")
    fields = {}
    depth = 1
    for index, token in enumerate(tokens[2:-1], 2):
        if depth == 1 and tokens[index + 1] == ":":
            require(token not in fields, f"{path} repeats {token}")
            fields[token] = index + 2
        depth += int(token in ("[", "{")) - int(token in ("]", "}"))
    ends = list(fields.values())[1:] + [len(tokens) + 1]
    return {
        key: [token for token in tokens[start:end - 2] if token != ","]
        for (key, start), end in zip(fields.items(), ends)
    }


def workspace_members(native):
    fields = manifest_fields(native / "workspace.blood", "Workspace")
    require(fields.get("toolchain") == [f'"{VERSION}"'],
            f"native/workspace.blood must pin Blood {VERSION}")
    require(fields.get("members") == ["[", '"*"', "]"],
            'native/workspace.blood must use wildcard members ["*"]')
    for name in ORIGINAL_MEMBERS:
        require((native / name).is_dir(), f"{native / name} is a required workspace member")

    members = []
    for directory in sorted(path for path in native.iterdir() if path.is_dir()):
        path = directory / "package.blood"
        require(path.is_file(), f"{path} is required for every direct package directory")
        name = f"haoshoku_{directory.name}"
        require(re.fullmatch(r"haoshoku_[a-z][a-z0-9_]*", name), f"invalid library name {name}")
        fields = manifest_fields(path, "Package")
        require(fields.get("name") == [f'"{name}"'], f"{path} must declare {name}")
        require("toolchain" not in fields, f"{path} must use the workspace toolchain pin")
        if directory.name not in PROGRAM_MEMBERS:
            require("entry" not in fields, f"{path} must be a library without a program entry")
        caps = "".join(fields.get("caps", ["[", "]"]))
        require(re.fullmatch(r"\[(?:\.[A-Z][A-Za-z0-9]*)*\]", caps), f"invalid caps in {path}")
        members.append(Member(directory, name, caps[1:-1].split(".")[1:], "ffi" in fields))
    return members


def blood_json(native, *args):
    result = subprocess.run(
        ["blood", *args, "--json"], cwd=native, text=True, stdout=subprocess.PIPE,
        stdin=subprocess.DEVNULL,
    )
    if result.returncode:
        raise ValueError(f"blood {' '.join(args)} exited {result.returncode}\n{result.stdout}")
    return json.loads(result.stdout)


def check_and_discover(native, members):
    checked = blood_json(native, "check")
    names = sorted(member.name for member in members)
    require(checked["ok"] and sorted(checked["packages"]) == names,
            f"blood check covered {checked['packages']}, expected {names}")
    print(f"Checked {', '.join(names)}", flush=True)

    scope = [arg for member in members for arg in ("--in", member.path.name)]
    symbols = blood_json(native, "map", "--all", *scope)
    allowed = {f"haoshoku_{name}.main": name for name in PROGRAM_MEMBERS}
    mains = [row["name"] for row in symbols
             if row["kind"] == "fn" and row["name"].endswith(".main")
             and allowed.get(row["name"]) != Path(row["file"]).parts[0]]
    require(not mains, f"Native library defines a program main: {mains}")

    tests = [row for row in symbols if row["kind"] == "test"]
    mapped_files = {Path(row["file"]) for row in symbols}
    test_files = {Path(test["file"]) for test in tests}
    for member in members:
        require(any(path.parts[0] == member.path.name for path in test_files),
                f"Blood discovered no tests for {member.name}")
        sources = {path.relative_to(native) for path in member.path.rglob("*_tests.blood")}
        missing = sources - mapped_files
        require(not missing, f"Blood omitted test sources: {', '.join(map(str, sorted(missing)))}")
    return Counter((test["file"], test["name"]) for test in tests)


def joined_tests(native, expected):
    report = blood_json(native, "test", "--engine", "native")
    summary = {key: report[key] for key in
               ("picked", "executed", "passed", "failed", "skipped", "refused", "omitted", "cached")}
    print(f"Joined native tests: {summary}", flush=True)
    count = expected.total()
    require(report["scope"] == "Workspace" and report["ok"], "blood test did not pass in workspace scope")
    require(
        all(summary[key] == count for key in ("picked", "executed", "passed"))
        and all(summary[key] == 0 for key in ("failed", "skipped", "refused", "omitted", "cached"))
        and not report["exclusions"] and not report["refusals"],
        f"Expected {count} executed and passing tests with no exclusions: {summary}",
    )
    selected = Counter((test["path"], test["name"]) for test in report["choices"])
    require(selected == expected,
            f"Missing tests: {list((expected - selected).elements())}. "
            f"Unexpected tests: {list((selected - expected).elements())}.")


def integration_test(native, package, filename):
    print(f"{package.capitalize()} tests: {filename}", flush=True)
    result = subprocess.run(
        [sys.executable, "-B", f"tests/{filename}"], cwd=native / package,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        stdin=subprocess.DEVNULL,
    )
    print(result.stdout, end="", flush=True)
    require(result.returncode == 0 and
            re.search(r"\nRan [1-9]\d* tests? in [^\n]+\n\nOK\n?\Z", result.stdout),
            f"{filename} must execute its tests without skips")


def runtime_tests(native):
    for filename in ("forward.py", "records.py"):
        integration_test(native, "runtime", filename)


def caps_list(caps):
    return "[" + ", ".join(f".{cap}" for cap in caps) + "]"


def standalone_caller(root, work, members):
    members = [member for member in members if member.path.name not in PROGRAM_MEMBERS]
    # Blood 0.0.26 resolves local deps inside one workspace. Use a second,
    # disposable workspace to build the caller against copies of the libraries.
    workspace = work / "import-workspace"
    app = workspace / "_native_ci_import"
    app.mkdir(parents=True)
    shutil.copyfile(root / "native/workspace.blood", workspace / "workspace.blood")
    shutil.copyfile(Path(__file__).with_name("caller.blood"), app / "caller.blood")
    deps = []
    for member in members:
        shutil.copytree(member.path, workspace / member.path.name)
        ffi = ", allow_ffi: true" if member.ffi else ""
        deps.append(f'        Dep {{ name: "{member.name}", caps: {caps_list(member.caps)}{ffi} }}')
    caps = sorted({cap for member in members for cap in member.caps})
    (app / "package.blood").write_text(
        f'Package {{\n    name: "native_ci_import"\n    caps: {caps_list(caps)}\n'
        "    ffi: Ffi {}\n    deps: [\n" + ",\n".join(deps) + "\n    ]\n}\n",
        encoding="utf-8",
    )
    binary = work / "caller"
    subprocess.run(
        ["blood", "build", "native_ci_import.main", "-o", binary], cwd=app,
        env=dict(os.environ, BLOOD_DB=str(work / "import-db")),
        check=True, stdin=subprocess.DEVNULL,
    )
    observed = subprocess.check_output([binary], cwd=app, text=True, stdin=subprocess.DEVNULL)
    expected = json.loads((root / "package.json").read_text(encoding="utf-8"))["version"]
    require(observed == f"{expected}\n",
            f"currentVersion() returned {observed.rstrip()!r}, expected {expected!r} from package.json")
    print(f"Standalone library caller verified currentVersion() = {expected}", flush=True)


def main(work):
    version = subprocess.check_output(
        ["blood", "--version"], cwd=work, text=True, env=dict(os.environ, BLOOD_TOOLCHAIN="local"),
    ).strip()
    require(re.match(rf"blood {re.escape(VERSION)}(?:\s|$)", version),
            f"installed Blood must be {VERSION}, found {version!r}")
    clang = subprocess.check_output(["clang", "--version"], cwd=work, text=True).splitlines()[0]
    require(re.search(r"\bclang version 19(?:[.\s]|$)", clang), f"expected Clang 19, found {clang}")
    print(f"{version}\n{clang}", flush=True)
    os.environ["BLOOD_TOOLCHAIN"] = VERSION

    root = Path.cwd()
    native = root / "native"
    members = workspace_members(native)
    expected = check_and_discover(native, members)
    joined_tests(native, expected)
    subprocess.run(["blood", "lint"], cwd=native, check=True, stdin=subprocess.DEVNULL)
    runtime_tests(native)
    if any(member.path.name == "tooling" for member in members):
        integration_test(native, "tooling", "sudo_session.py")
    standalone_caller(root, work, members)


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]).resolve())
    except (OSError, KeyError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"native CI: {error}")

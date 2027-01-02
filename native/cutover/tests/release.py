"""Run with python3 -B tests/release.py /absolute/path/to/haoshoku-cutover."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SOURCE = "native/versioning/version.blood"
FILES = ["package.json", SOURCE, "CHANGELOG.md"]
HEAD, OBJECT = "c" * 40, "a" * 40
X64, ARM = ("haoshoku-linux-" + arch + ".tar.gz" for arch in ("x64", "arm64"))
SUMS = f"{'1' * 64}  {X64}\n{'2' * 64}  {ARM}\n"


def fake(tool, args):
    state = json.loads(Path("state").read_text())
    tag = state["tag"]
    ref = "refs/tags/" + tag
    with Path("log").open("a") as log:
        print(tool, *args, file=log)
    if tool == "git":
        if args == ["status", "--porcelain"]:
            return state.get("dirty", "")
        if args == ["log", "-1", "--format=%s"]:
            return state.get("subject", "")
        if args[0] == "show":
            return state["original"][args[1].split(":")[1]]
        if args == ["tag", "--list", tag]:
            return state.get("local", "")
        if args == ["ls-remote", "--tags", "origin", ref, ref + "^{}"]:
            return state.get("remote", "")
        if args == ["rev-parse", "HEAD"]:
            return HEAD
        if args == ["rev-parse", "--verify", ref + "^{tag}"]:
            return state.get("object", OBJECT)
        if args == ["rev-parse", "--verify", ref + "^{commit}"]:
            return state.get("target", HEAD)
        if args == ["commit", "-m", "chore: release " + tag, "--", *FILES]:
            state["subject"] = args[2]
        elif args == ["tag", "-a", tag, "-m", "Release " + tag, HEAD]:
            assert not state.get("local")
            state["local"] = tag
        elif args == ["push", "--atomic", "--no-follow-tags", "origin", "HEAD", ref]:
            assert state["local"] == tag and not state.get("remote")
            state["remote"] = f"{OBJECT}\t{ref}\n{HEAD}\t{ref}^{{}}"
        else:
            raise AssertionError(args)
    elif args[:2] == ["api", "--paginate"]:
        assert args[2:4] == ["repos/{owner}/{repo}/releases?per_page=100", "--jq"]
        assert f'.tag_name == "{tag}"' in args[4]
        return state.get("release", "")
    elif args == ["release", "create", tag, "--draft", "--verify-tag", "--generate-notes"]:
        assert state["remote"] and not state.get("release")
        state["release"] = "true"
    elif args == ["workflow", "run", "release-binary.yml", "--ref", tag]:
        assert state["release"] == "true"
        state["run"] = tag + "\tqueued"
    elif args[:8] == ["run", "list", "--workflow", "release-binary.yml", "--event", "workflow_dispatch", "--commit", HEAD]:
        return state.get("run", "")
    elif args == ["api", "repos/{owner}/{repo}/releases/assets/3", "-H", "Accept: application/octet-stream"]:
        return state.get("sums", SUMS)
    else:
        raise AssertionError(args)
    fault = state.get("fault")
    if fault == args[0]:
        sys.exit(1)
    Path("state").write_text(json.dumps(state))
    if fault == "lost " + args[0]:
        sys.exit(1)
    return ""


class Cutover(unittest.TestCase):
    def checkout(self, **fields):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for tool in ("git", "gh"):
            path = self.bin / tool
            path.write_text(f"#!{sys.executable} -I\n" + Path(__file__).read_text())
            path.chmod(0o700)
        repo = Path(__file__).resolve().parents[3]
        base = json.loads((repo / "package.json").read_text())["version"]
        prefix, patch = base.rsplit(".", 1)
        self.version = f"{prefix}.{int(patch) + 1}"
        self.tag = "v" + self.version
        original = {"package.json": json.dumps({"version": base}), SOURCE: (repo / SOURCE).read_text(),
                    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n- Entry\n"}
        for name, text in original.items():
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_text(text)
        self.state = self.root / "state"
        self.state.write_text(json.dumps(dict(original=original, tag=self.tag, **fields)))

    def update(self, **changes):
        self.state.write_text(json.dumps(json.loads(self.state.read_text()) | changes))

    def invoke(self, code, *args, ready=False):
        result = subprocess.run([BINARY, *(args or ("--bump=patch", "--yes"))], cwd=self.root,
                                env={"PATH": str(self.bin), "HOME": str(self.root)}, stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=20)
        text = result.stdout + result.stderr
        self.assertEqual(result.returncode, code, text)
        self.assertNotIn("Traceback", text)
        self.assertNotRegex(self.trace(), r"(?m)^(git .*--force|git tag -(d|f)|git push .*:|gh release (edit|delete|upload))")
        self.assertEqual(text.count("gh release edit"), int(ready), text)
        return text

    def trace(self):
        return (self.root / "log").read_text()

    def test_build_then_review_mutable_draft(self):
        self.checkout()
        self.assertIn("build started", self.invoke(0))
        self.assertEqual(json.loads((self.root / "package.json").read_text())["version"], self.version)
        self.assertIn(f'"{self.version}"', (self.root / SOURCE).read_text())
        self.assertIn("## " + self.version + " - ", (self.root / "CHANGELOG.md").read_text())
        self.assertIn("pending", self.invoke(1))
        success = self.tag + "\tcompleted\tsuccess"
        assets = f"true\t{X64}\t1\tsha256:{'1'*64}\t{ARM}\t2\tsha256:{'2'*64}\tSHA256SUMS\t3\t-"
        self.update(run=success, release=assets)
        text = self.invoke(0, "--version=" + self.version, "-y", ready=True)
        for line in (HEAD, self.tag, SUMS, f"gh release edit {self.tag} --draft=false"):
            self.assertIn(line, text)
        saved = self.state.read_text()
        for change in (dict(run=self.tag + "\tcompleted\tfailure"), dict(run=self.tag + "\tqueued"),
                       dict(release=assets.split(ARM)[0]), dict(sums=SUMS.replace("1", "3")),
                       dict(release=assets.replace(ARM, X64)), dict(release="false"), dict(target="b"*40),
                       dict(object=""), dict(remote="wrong"), dict(release="true\ntrue")):
            self.state.write_text(saved)
            self.update(**change)
            self.invoke(1)
        self.assertEqual(self.trace().count("gh workflow run"), 1)
        self.assertNotIn("gh release edit", self.trace())

    def test_resume_after_failures(self):
        for fault in ("lost commit", "tag", "lost tag", "push", "lost push", "release", "lost release", "lost workflow", "workflow"):
            with self.subTest(fault=fault):
                self.checkout(fault=fault)
                self.assertIn("--version=" + self.version, self.invoke(1))
                self.update(fault="")
                if fault in ("lost release", "workflow"):
                    self.assertIn("gh workflow run release-binary.yml --ref " + self.tag, self.invoke(1))
                    self.update(run=self.tag + "\tqueued")
                elif fault != "lost workflow":
                    self.invoke(0)
                self.assertIn("pending", self.invoke(1))
                log = self.trace()
                for action in ("git commit", "git tag -a", "git push", "gh release create"):
                    self.assertEqual(log.count(action), 2 if fault == action.split()[1] else 1, log)

    def test_refuse_existing_tags_releases_and_dirty_trees(self):
        for state in (dict(local="tag"), dict(remote="tag"), dict(release="false"),
                      dict(release="true"), dict(dirty=" M package.json")):
            self.checkout(**state)
            self.invoke(1)
            self.assertIn("Unreleased", (self.root / "CHANGELOG.md").read_text())
            self.assertNotRegex(self.trace(), r"git (commit|push|tag -a)|gh (release|workflow)")

    def test_commit_failure_gives_manual_continuation(self):
        self.checkout(fault="commit")
        text = self.invoke(1)
        self.assertIn(f"git commit -m 'chore: release {self.tag}' -- " + " ".join(FILES), text)
        self.assertNotIn("git tag -a", self.trace())
        self.update(subject="chore: release " + self.tag, fault="")
        self.assertIn("build started", self.invoke(0))
        self.assertEqual(self.trace().count("git commit"), 1)


if __name__ == "__main__":
    tool = Path(sys.argv[0]).name
    if tool in ("git", "gh"):
        print(fake(tool, sys.argv[1:]), end="")
    else:
        BINARY = Path(sys.argv.pop(1)).resolve(strict=True)
        unittest.main()

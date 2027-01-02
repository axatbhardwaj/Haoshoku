#!/bin/bash
set -euo pipefail
umask 077

suite=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")/test.sh")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/home" TMPDIR="$work/tmp"
mkdir "$HOME" "$TMPDIR"
cd "$work"
printf '{"version":"1.0.0"}\n' > package.json
for member in arguments files runtime versioning; do
    package="haoshoku_$member"
    mkdir -p "native/$member"
    printf 'Package { name: "%s", caps: [] }\n' "$package" > "native/$member/package.blood"
    printf 'namespace %s\npub fn answer() -> u8 { 42 }\n' "$package" > "native/$member/answer.blood"
    printf 'namespace %s\ntest "passes" { assert answer() == 42 }\n' "$package" > "native/$member/answer_tests.blood"
done

expect_rejection() {
    local control=$1 expected=$2
    if bash "$suite" > "$work/result" 2>&1 || ! grep -Fq -- "$expected" "$work/result"; then
        cat "$work/result" >&2
        echo "native CI regression control failed: $control" >&2
        exit 1
    fi
    cat "$work/result"
    echo "Rejected $control"
}

# Each control starts with the other inputs valid.
printf 'Workspace { members: ["*"], toolchain: "0.0.25" }\n' > native/workspace.blood
expect_rejection "wrong root pin" "native/workspace.blood must pin Blood 0.0.26"

printf 'Workspace { members: ["arguments"], toolchain: "0.0.26" }\n' > native/workspace.blood
expect_rejection "omitted package" 'native/workspace.blood must use wildcard members ["*"]'
printf 'Workspace { members: ["*"], toolchain: "0.0.26" }\n' > native/workspace.blood

mv native/runtime .
expect_rejection "removed original member" "native/runtime is a required workspace member"
mv runtime native/

mv native/files/package.blood .
expect_rejection "original member without a manifest" "native/files/package.blood is required"
mv package.blood native/files/

mkdir native/shared
printf 'namespace haoshoku_shared\npub fn answer() -> u8 { "wrong type" }\n' > native/shared/answer.blood
expect_rejection "new member without a manifest" "native/shared/package.blood is required"
printf 'Package { name: "haoshoku_shared", caps: [] }\n' > native/shared/package.blood
expect_rejection "broken new wildcard member" "shared/answer.blood"
rm -r native/shared

cat >> native/arguments/answer_tests.blood <<'EOF'
@skip("regression control")
test "must run" { assert false }
EOF
expect_rejection "skipped test" "Expected 5 executed and passing tests with no exclusions"
sed -i '/@skip/,$d' native/arguments/answer_tests.blood

printf 'namespace haoshoku_files\npub fn main() {}\n' > native/files/main.blood
expect_rejection "library main" "Native library defines a program main: ['haoshoku_files.main']"
rm native/files/main.blood
sed -i 's/caps: /entry: "haoshoku_files.main", caps: /' native/files/package.blood
expect_rejection "library entry" "must be a library without a program entry"
sed -i 's/entry: "haoshoku_files.main", //' native/files/package.blood

mkdir native/cli
printf 'Package { name: "haoshoku_cli", caps: [] }\n' > native/cli/package.blood
printf 'namespace haoshoku_cli\npub fn main() {}\n' > native/cli/main.blood
printf 'namespace haoshoku_cli\ntest "cli test" { assert true }\n' > native/cli/main_tests.blood
# The small workspace has no runtime integration fixtures or standalone caller.
PYTHONPATH="$(dirname "$suite")" python3 -B - <<'PY'
from pathlib import Path
import suite

native = Path("native")
tests = suite.check_and_discover(native, suite.workspace_members(native))
suite.joined_tests(native, tests)
PY
echo "Accepted CLI main and ran its tests"

mkdir bin
printf '#!/bin/sh\nprintf "blood 0.0.25\\n"\n' > bin/blood
chmod +x bin/blood
PATH="$work/bin:$PATH" expect_rejection "wrong installed compiler" "installed Blood must be 0.0.26"

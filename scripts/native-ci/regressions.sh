#!/bin/bash
set -euo pipefail
umask 077

suite=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")/test.sh")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/home" TMPDIR="$work/tmp"
mkdir "$HOME" "$TMPDIR"
cd "$work"
mkdir -p native/healthy
printf '{"version":"1.0.0"}\n' > package.json
printf 'Package { name: "haoshoku_healthy", caps: [] }\n' > native/healthy/package.blood
printf 'namespace haoshoku_healthy\npub fn answer() -> u8 { 42 }\n' > native/healthy/answer.blood
cat > native/healthy/answer_tests.blood <<'EOF'
namespace haoshoku_healthy
test "passes" { assert answer() == 42 }
EOF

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

mkdir native/omitted
printf 'Package { name: "haoshoku_omitted", caps: [] }\n' > native/omitted/package.blood
printf 'namespace haoshoku_omitted\npub fn answer() -> u8 { "wrong type" }\n' > native/omitted/answer.blood
printf 'Workspace { members: ["healthy"], toolchain: "0.0.26" }\n' > native/workspace.blood
expect_rejection "omitted package" 'native/workspace.blood must use wildcard members ["*"]'
printf 'Workspace { members: ["*"], toolchain: "0.0.26" }\n' > native/workspace.blood
expect_rejection "broken new wildcard member" "omitted/answer.blood"
rm -r native/omitted

cat >> native/healthy/answer_tests.blood <<'EOF'
@skip("regression control")
test "must run" { assert false }
EOF
expect_rejection "skipped test" "Expected 2 executed and passing tests with no exclusions"
sed -i '/@skip/,$d' native/healthy/answer_tests.blood

mkdir bin
printf '#!/bin/sh\nprintf "blood 0.0.25\\n"\n' > bin/blood
chmod +x bin/blood
PATH="$work/bin:$PATH" expect_rejection "wrong installed compiler" "installed Blood must be 0.0.26"

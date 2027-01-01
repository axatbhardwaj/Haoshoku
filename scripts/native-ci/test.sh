#!/bin/bash
set -euo pipefail
umask 077

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

clang=$(command -v clang-19) || {
    echo "native CI: clang-19 is required on PATH" >&2
    exit 1
}
mkdir "$work/home" "$work/tmp" "$work/bin"
ln -s "$(realpath -- "$clang")" "$work/bin/clang"

env -i PATH="$work/bin:$PATH" HOME="$work/home" TMPDIR="$work/tmp" LC_ALL=C.UTF-8 \
    BLOOD_OFFLINE=1 BLOOD_CPU=generic BLOOD_JOBS=1 BLOOD_NO_VERDICT_CACHE=1 \
    BLOOD_CC=clang BLOOD_TEST_CC=clang BLOOD_CACHE="$work/cache" \
    BLOOD_PKG_CACHE="$work/packages" BLOOD_DB="$work/db" \
    python3 -B "$(dirname -- "${BASH_SOURCE[0]}")/suite.py" "$work"

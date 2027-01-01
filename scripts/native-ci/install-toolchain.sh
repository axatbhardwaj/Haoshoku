#!/bin/bash
set -euo pipefail

target_arch=${1:-}
case "$target_arch" in
    amd64)
        arch=x86_64
        sha=48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6
        ;;
    arm64)
        arch=arm64
        sha=5dfb7513c951b806aa32caf6c2bfedefd07e509571634624f5f27062ad219870
        ;;
    *)
        printf 'Expected amd64 or arm64 for the Blood image, got "%s"\n' "$target_arch" >&2
        exit 1
        ;;
esac
image_arch=$(dpkg --print-architecture)
if [[ "$target_arch" != "$image_arch" ]]; then
    printf 'Blood archive architecture %s differs from image %s\n' "$target_arch" "$image_arch" >&2
    exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive=blood-0.0.26-linux-$arch.tar.gz
url=https://github.com/anomalyco/blood/releases/download/v0.0.26/$archive
cd "$scratch"
curl --disable --fail --silent --show-error --location --retry 3 \
    --proto '=https' --proto-redir '=https' --output "$archive" "$url"
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --strict

mkdir -p /opt/blood
tar --extract --gzip --file "$archive" --directory /opt/blood \
    --no-same-owner --no-same-permissions
if [[ ! -x /opt/blood/blood || ! -s /opt/blood/std-store/sysroot.k2 ]]; then
    printf 'Blood archive is missing the compiler or its standard library store\n' >&2
    exit 1
fi

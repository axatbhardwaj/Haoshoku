#!/bin/bash
set -euo pipefail
umask 077

mkdir -m 700 /tmp/home /tmp/scratch /tmp/repo /tmp/guards
export PATH=/tmp/guards:/opt/blood:/usr/local/bin:/usr/lib/llvm-19/bin:/usr/bin:/bin
export BLOOD_TOOLCHAIN=0.0.26 BLOOD_CPU=generic BLOOD_OFFLINE=1 BLOOD_JOBS=1
export BLOOD_NO_VERDICT_CACHE=1 BLOOD_TEST_CC=clang

python3 - <<'PY'
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess

assert os.getuid() == os.getgid() == 10001, 'unexpected test user'
status = Path('/proc/self/status').read_text()
assert 'CapEff:\t0000000000000000' in status and 'NoNewPrivs:\t1' in status
assert set(os.listdir('/sys/class/net')) == {'lo'}, 'unexpected network interface'
assert os.statvfs('/').f_flag & os.ST_RDONLY, 'writable root'
for name in ['home', 'scratch', 'repo', 'guards']:
    path = Path('/tmp') / name
    assert path.resolve() == path and path.stat().st_uid == os.getuid(), path
    assert stat.S_IMODE(path.stat().st_mode) == 0o700, path
for name in ['/run/tailscale/tailscaled.sock', '/var/run/tailscale/tailscaled.sock', '/var/run/docker.sock']:
    assert not Path(name).exists(), name
for name in ['T3CODE_HOME', 'OP_SERVICE_ACCOUNT_TOKEN', 'SSH_AUTH_SOCK', 'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN']:
    assert name not in os.environ, name
print('RUNTIME ISOLATION PASS: nonroot, no capabilities, read-only root, loopback only, owned 0700 scratch', flush=True)

for name in ['tailscale', 'gh', 'lua', 'lua5.4']:
    guard = Path('/tmp/guards') / name
    guard.write_text('#!/bin/sh\nexit 1\n')
    guard.chmod(0o700)
    assert shutil.which(name) == '/tmp/guards/' + name, name
    assert subprocess.run([name]).returncode == 1, name
    print(f'{guard} returned 1', flush=True)
print('EXTERNAL COMMAND GUARDS PASS', flush=True)

version = subprocess.check_output(['luac5.4', '-v'], text=True).strip()
assert re.match(r'^Lua 5\.4\.7\b', version), version
print(f'luac5.4 -v: {version}', flush=True)
probe = Path('/tmp/scratch/probe.lua')
bad = Path('/tmp/scratch/bad.lua')
trace = Path('/tmp/scratch/trace')
try:
    probe.write_text(f'io.open("{trace}", "w"):write("ran"):close()')
    subprocess.run(['luac5.4', '-p', probe], check=True)
    assert not trace.exists(), 'Lua probe executed'
    bad.write_text('local = (')
    assert subprocess.run(['luac5.4', '-p', bad], stderr=subprocess.PIPE).returncode != 0
finally:
    probe.unlink(missing_ok=True)
    bad.unlink(missing_ok=True)
print('LUA PARSE-ONLY CHECK PASS: luac5.4 -p exited 0, trace absent, invalid syntax rejected', flush=True)

for tool, version in [
    ('blood', r'^blood 0\.0\.26(?:\s|$)'),
    ('clang-19', r'\bclang version 19\.'),
    ('clang', r'\bclang version 19\.'),
]:
    assert shutil.which(tool), f'missing tool: {tool}'
    found = subprocess.check_output([tool, '--version'], text=True).partition('\n')[0]
    assert re.search(version, found), f'unexpected {tool} version: {found!r}'
    print(f'{tool}: {found}', flush=True)
PY

cd /tmp/repo
cp -R /opt/haoshoku/native /opt/haoshoku/package.json /opt/haoshoku/scripts .
cp -R /opt/haoshoku/common /opt/haoshoku/configs /opt/haoshoku/tests .
jq --version
node --version
python3 -B scripts/native-ci/retained.py
bash scripts/native-ci/regressions.sh
exec bash scripts/native-ci/test.sh

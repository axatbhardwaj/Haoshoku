#!/bin/bash
set -euo pipefail
umask 077

mkdir -m 700 /tmp/home /tmp/scratch /tmp/repo /tmp/guards
export PATH=/tmp/guards:/opt/blood:/usr/local/bin:/usr/lib/llvm-19/bin:/usr/bin:/bin
export BLOOD_TOOLCHAIN=0.0.26 BLOOD_CPU=generic BLOOD_OFFLINE=1 BLOOD_JOBS=1
export BLOOD_NO_VERDICT_CACHE=1 BLOOD_TEST_CC=clang

printf '#!/bin/sh\nexit 1\n' > /tmp/guards/tailscale
cp /tmp/guards/tailscale /tmp/guards/gh
chmod 700 /tmp/guards/tailscale /tmp/guards/gh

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

for name in ['tailscale', 'gh']:
    assert shutil.which(name) == '/tmp/guards/' + name, name
    assert subprocess.run([name]).returncode == 1, name
print('EXTERNAL COMMAND GUARDS PASS', flush=True)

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
mkdir common
cp /opt/haoshoku/common/omarchy-plugins.json common/
mkdir configs
cp -R /opt/haoshoku/configs/worktree-cleanup configs/
bash scripts/native-ci/regressions.sh
exec bash scripts/native-ci/test.sh

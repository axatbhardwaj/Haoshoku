FROM python:3.13-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

ARG TARGETARCH
COPY scripts/native-ci/install-toolchain.sh /tmp/install-toolchain.sh
# The archived indexes retain Debian signatures beyond their live-mirror expiry.
RUN rm /etc/apt/sources.list.d/debian.sources \
    && printf '%s\n' \
        'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg check-valid-until=no] https://snapshot.debian.org/archive/debian/20261231T000000Z/ trixie main' \
        'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg check-valid-until=no] https://snapshot.debian.org/archive/debian-security/20261231T000000Z/ trixie-security main' \
        > /etc/apt/sources.list.d/native-ci.list \
    && apt-get -o APT::Update::Error-Mode=any update \
    && apt-get install -y --no-install-recommends clang-19 curl jq lua5.4=5.4.7-1+b2 nodejs \
    && bash /tmp/install-toolchain.sh "$TARGETARCH" \
    && rm -rf /var/lib/apt/lists/* /tmp/install-toolchain.sh \
    && useradd --uid 10001 --user-group --no-create-home --home-dir /tmp/home verifier

COPY scripts/native-ci/run-suite.sh /opt/haoshoku/.github/ci/run-suite.sh
COPY native/ /opt/haoshoku/native/
COPY common/ /opt/haoshoku/common/
COPY configs/ /opt/haoshoku/configs/
COPY package.json /opt/haoshoku/package.json
COPY tests/shell/haoshoku-gaming-workspace.test.sh /opt/haoshoku/tests/shell/
COPY tests/shell/fixtures/activeworkspace-2.json tests/shell/fixtures/activeworkspace-3.json \
    tests/shell/fixtures/activeworkspace-empty.json tests/shell/fixtures/clients-empty.json \
    tests/shell/fixtures/clients-malformed.json tests/shell/fixtures/clients-one-already-placed.json \
    tests/shell/fixtures/clients-two-same-pid.json tests/shell/fixtures/clients-two.json \
    /opt/haoshoku/tests/shell/fixtures/
COPY tests/report_glass/chrome.test.js tests/report_glass/chrome.js tests/report_glass/png.js \
    /opt/haoshoku/tests/report_glass/
COPY scripts/native-ci/caller.blood scripts/native-ci/regressions.sh \
    scripts/native-ci/retained.py scripts/native-ci/suite.py scripts/native-ci/test.sh \
    /opt/haoshoku/scripts/native-ci/

ENV HOME=/tmp/home TMPDIR=/tmp/scratch
USER 10001:10001
ENTRYPOINT ["/bin/bash", "/opt/haoshoku/.github/ci/run-suite.sh"]
CMD []

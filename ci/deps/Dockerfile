# Builds the production node_modules of CloudUI for the workspace VM
# (Linux x86_64) on a Mac: companion/bin/lib/workspace-vm-deps.sh runs it as
# linux/amd64. Node is the exact version the VM runs (infra/versions.env),
# checked against its SHA-256, so native modules (better-sqlite3, node-pty,
# bcrypt) get the VM's ABI. Debian bookworm's glibc (2.36) is older than the
# VM's, so what links here loads there.
FROM debian:bookworm-slim

ARG NODE_VERSION
ARG NODE_SHA256

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils python3 make g++ git \
 && rm -rf /var/lib/apt/lists/*

RUN test -n "$NODE_VERSION" && test -n "$NODE_SHA256" \
 && curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md \
 && rm /tmp/node.tar.xz \
 && node --version

WORKDIR /work

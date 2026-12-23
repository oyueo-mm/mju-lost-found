#!/usr/bin/env bash
# Claude Code Web environment setup script for MJU Find.
#
# Paste this file's contents into claude.ai/code > environment > "Setup script"
# (docs/CLOUD_DEVELOPMENT.md). It runs as root on Ubuntu 24.04 before the
# session starts and its result is cached (~7 days), so it only installs the
# toolchain: Node 24 (the cloud image ships 20/21/22; Vercel runs 24.x).
# Project dependencies are installed by the SessionStart hook
# (scripts/cloud/session-start.sh), which can see the repository.
#
# Needs network access to nodejs.org (on the default "Limited" allowlist).
# Must exit 0; keep it well under the ~5 minute cache limit.
set -uo pipefail

NODE_VERSION=24.19.0
DEST=/opt/node24

# The Claude Code Web image already ships a Node 24 under /opt/node24 (v24.22.3 on 2026-12-08); keep any 24.x.
if [ -x "$DEST/bin/node" ] && "$DEST/bin/node" -v | grep -q '^v24\.'; then
  echo "node $("$DEST/bin/node" -v) already installed"
else
  arch=$(uname -m)
  case "$arch" in x86_64) a=x64 ;; aarch64) a=arm64 ;; *) echo "unsupported arch $arch"; exit 0 ;; esac
  file="node-v$NODE_VERSION-linux-$a.tar.xz"
  tmp=$(mktemp -d)
  if curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$file" -o "$tmp/$file" &&
     curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" &&
     (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -); then
    rm -rf "$DEST" && mkdir -p "$DEST" && tar -xJf "$tmp/$file" -C "$DEST" --strip-components=1
    echo "installed node $("$DEST/bin/node" -v)"
  else
    echo "WARNING: Node $NODE_VERSION download or checksum failed; sessions fall back to the image's Node 22"
  fi
  rm -rf "$tmp"
fi

# Put Node 24 first for every shell (login and non-login).
if [ -x "$DEST/bin/node" ]; then
  for b in node npm npx corepack; do ln -sf "$DEST/bin/$b" "/usr/local/bin/$b"; done
  echo "export PATH=$DEST/bin:\$PATH" > /etc/profile.d/node24.sh
fi
exit 0

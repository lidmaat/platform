#!/bin/sh
# Installs pnpm from its npm tarball after checking the hash (Dockerfile).
# Usage: install-pnpm.sh <version> <integrity as `npm view pnpm@<version> dist.integrity`>
set -eu
cd /tmp
npm pack "pnpm@$1" --silent
node -e '
  const { createHash } = require("node:crypto");
  const hash = "sha512-" + createHash("sha512").update(require("node:fs").readFileSync(process.argv[1])).digest("base64");
  if (hash !== process.argv[2]) {
    console.error("pnpm tarball does not match the expected hash: " + hash);
    process.exit(1);
  }
' "pnpm-$1.tgz" "$2"
npm install -g "/tmp/pnpm-$1.tgz"
rm -f /tmp/pnpm-*.tgz

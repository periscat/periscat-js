#!/usr/bin/env bash
# Publishes one packed package (a .tgz made by `npm pack`) unless its exact version is already on npm, so a
# half-finished release can be re-run. "Not found" means publish; any other registry error stops the release.
# It reads the name and version from the tarball itself, so it needs no checkout and no installed dependencies.
# Usage: scripts/publish-if-new.sh ./release/periscat-web-0.1.0.tgz
# PUBLISH_CMD (default: npm publish <tarball> --provenance --access public) exists so the logic can be tried without publishing.
set -euo pipefail

# npm reads "release/x.tgz" as the GitHub repository release/x.tgz: a relative path needs its "./"
case $1 in
  /* | ./* | ../* | ?:*) tarball=$1 ;;
  *) tarball=./$1 ;;
esac
manifest=$(tar -xzOf "$tarball" package/package.json)
field() { printf '%s' "$manifest" | node -e "process.stdout.write(String(JSON.parse(require('fs').readFileSync(0, 'utf8')).$1))"; }
name=$(field name)
version=$(field version)

if out=$(npm view "$name@$version" version 2>&1); then
  if [ "$out" = "$version" ]; then
    echo "$name@$version is already on npm, skipping"
    exit 0
  fi
  # the package exists but this version does not: npm prints nothing
  [ -z "$out" ] || { echo "::error::unexpected answer from npm for $name@$version: $out"; exit 1; }
elif ! printf '%s' "$out" | grep -q 'E404'; then
  echo "::error::could not check whether $name@$version is on npm: $out"
  exit 1
fi

echo "publishing $name@$version"
${PUBLISH_CMD:-npm publish "$tarball" --provenance --access public}

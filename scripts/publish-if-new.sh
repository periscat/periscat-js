#!/usr/bin/env bash
# Publishes one package unless its exact version is already on npm, so a half-finished release can be re-run.
# "Not found" means publish; any other registry error stops the release.
# Usage: scripts/publish-if-new.sh packages/web
# PUBLISH_CMD (default: npm publish ... --provenance --access public) exists so the logic can be tried without publishing.
set -euo pipefail

dir=$1
name=$(node -p "require('./$dir/package.json').name")
version=$(node -p "require('./$dir/package.json').version")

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
${PUBLISH_CMD:-npm publish "./$dir" --provenance --access public}

#!/usr/bin/env bash
# Publishes the release artifact, which must hold exactly periscat-web-<version>.tgz and periscat-node-<version>.tgz.
# Any other file in it stops the release before anything is published. Run this from a checkout of the tag, never
# from the artifact: what the build job uploaded is data and none of it is executed.
# Usage: scripts/publish-release.sh release 0.1.0
set -euo pipefail

dir=$1
version=$2
web="periscat-web-$version.tgz"
node="periscat-node-$version.tgz"

shopt -s nullglob dotglob
for path in "$dir"/*; do
  name=${path##*/}
  if [ "$name" != "$web" ] && [ "$name" != "$node" ]; then
    printf '::error::unexpected file in the release artifact: %q\n' "$name"
    exit 1
  fi
done
for name in "$web" "$node"; do
  if [ ! -f "$dir/$name" ] || [ -L "$dir/$name" ]; then
    echo "::error::missing from the release artifact: $name"
    exit 1
  fi
done

for name in "$web" "$node"; do
  bash "$(dirname "$0")/publish-if-new.sh" "$dir/$name"
done

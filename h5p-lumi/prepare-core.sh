#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu
target="${1:-core-assets}"
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
mkdir -p "$target/core" "$target/editor"
curl -fsSL --retry 3 -o "$archive" \
  https://codeload.github.com/h5p/h5p-php-library/tar.gz/2aeb0b83fa603e331381b3a6b8bf42c3773ba140
tar -xzf "$archive" --strip-components=1 -C "$target/core"
curl -fsSL --retry 3 -o "$archive" \
  https://codeload.github.com/h5p/h5p-editor-php-library/tar.gz/ab2daa18bd61b19e7f8729e22eec88f3b637a868
tar -xzf "$archive" --strip-components=1 -C "$target/editor"

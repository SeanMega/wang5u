#!/bin/sh
set -eu

# Build the named production targets directly. This avoids Compose's Bake
# session transport, which is unreliable on some OrbStack releases when the
# workspace path contains non-ASCII characters.
docker build --progress=plain --target tools -t wangwuyou-tools:local .
docker build --progress=plain --target runner -t wangwuyou-app:local .

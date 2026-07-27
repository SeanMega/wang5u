#!/bin/sh
set -eu

# Always rebuild both images before starting so source changes cannot be hidden
# behind an older local image. Use docker:up:no-build only for an intentional,
# unchanged restart.
sh scripts/docker-build.sh
docker compose up -d --remove-orphans --wait --wait-timeout 180

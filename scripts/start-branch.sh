#!/bin/sh
# Start a new branch from a freshly fetched origin/main WITHOUT touching your working tree: uncommitted edits are carried over by
# `git checkout -b` and must not be "restored" afterwards (restoring from the old branch overwrites them).   usage: scripts/start-branch.sh <name>
set -e
[ -n "$1" ] || { echo "usage: scripts/start-branch.sh <branch-name>" >&2; exit 2; }
git fetch -q origin main
git checkout -q -b "$1" origin/main
echo "on $(git branch --show-current) from origin/main; carried over:"; git status --short | head -20

#!/bin/bash
# Run from any directory. The default only imports a local branch.
set -euo pipefail
source_repo="$(cd "$(dirname "$0")/.." && pwd -P)"
project="${SHEPFLIPS_PROJECT:-$HOME/ShepFlips}"
branch=codex/shepflips-v2
ref="refs/heads/$branch"
mode="${1:---local}"
case "$mode" in
  --local|--push) ;;
  *) echo "Usage: review-branch.sh [--local|--push]" >&2; exit 2 ;;
esac
git -C "$project" rev-parse --verify 'a2b33d4791750ffcd321549022b2597ae28e9fd4^{commit}' >/dev/null
tip=$(git -C "$source_repo" rev-parse --verify "$ref^{commit}")
git -C "$source_repo" merge-base --is-ancestor a2b33d4791750ffcd321549022b2597ae28e9fd4 "$tip"
if [[ "$(git -C "$project" rev-parse --verify "$ref" 2>/dev/null || true)" != "$tip" ]]; then
  git -C "$project" fetch --no-tags --no-write-fetch-head "$source_repo" "$ref:$ref"
fi
test "$(git -C "$project" rev-parse --verify "$ref")" = "$tip"
printf 'Local review branch %s at %s\n' "$branch" "$tip"
if [[ "$mode" == --push ]]; then
  case "$(git -C "$project" remote get-url --push origin)" in
    https://github.com/matthewjshep-bit/prvt-reviews.git|git@github.com:matthewjshep-bit/prvt-reviews.git) ;;
    *) echo "Unexpected push destination. No push attempted." >&2; exit 1 ;;
  esac
  git -C "$project" push --no-follow-tags --set-upstream origin "$ref:$ref"
  echo 'Open a review at https://github.com/matthewjshep-bit/prvt-reviews/compare/main...codex/shepflips-v2?expand=1'
fi

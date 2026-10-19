#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
failed=()
for suite in test:backend:unit test:backend:python test:backend:scripts test:approach-metrics test:release-policies test:integration:isolated; do
  if npm run "$suite"; then :; else failed+=("$suite"); fi
done
if (( ${#failed[@]} )); then
  printf 'Backend qualification failed: %s\n' "${failed[*]}" >&2
  exit 1
fi

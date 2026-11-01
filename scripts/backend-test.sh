#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
failed=()
# The raster digest suites shell out to poppler and GDAL. GitHub's Ubuntu image
# ships neither, so install them there (runners have passwordless sudo).
if [[ "${GITHUB_ACTIONS:-}" == true ]] && ! { command -v pdfimages && command -v gdalwarp; } >/dev/null; then
  sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends poppler-utils gdal-bin
fi
for suite in test:backend:unit test:backend:python test:backend:scripts test:approach-metrics test:release-policies test:integration:isolated; do
  if npm run "$suite"; then :; else failed+=("$suite"); fi
done
if (( ${#failed[@]} )); then
  printf 'Backend qualification failed: %s\n' "${failed[*]}" >&2
  exit 1
fi

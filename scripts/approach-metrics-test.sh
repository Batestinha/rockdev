#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
status=0
npm --workspace @topomare/rockdev-contracts run test -- test/approach-metrics.test.ts test/shared-approach-model-v3.test.ts --maxWorkers=2 --allowOnly=false || status=1
npm --workspace @topomare/rockdev-web run test -- test/approach-elevation.test.ts test/display-terrain-png.test.ts test/offline-approach-drafts-v3.test.ts test/offline-approach-recovery-v3.test.ts test/map-vector-filter.test.ts test/place-symbol.test.tsx --maxWorkers=2 --allowOnly=false || status=1
node apps/rockdev-web/test/approach-metrics-browser.mjs || status=1
exit "$status"

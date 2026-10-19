#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."
status=0
node --test scripts/test/*.test.mjs || status=1
./node_modules/.bin/vitest run scripts/test --exclude '**/*.test.mjs' --exclude '**/*.integration.test.*' --exclude '**/*.postgis.test.*' --maxWorkers=2 --allowOnly=false || status=1
exit "$status"

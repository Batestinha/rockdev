#!/usr/bin/env python3
"""The former hardcoded geographic scheduler is retired.

Retained geographic receipts remain immutable in PostgreSQL. New plans are
compiled through the versioned Scanning plan preview/apply APIs from complete
boundary snapshots and actual import diagnostics.
"""
raise SystemExit("Use acquire-scanning-boundaries.py and import-scanning-boundaries.ts, then preview/apply the Scanning plan. No boundary availability is hardcoded.")

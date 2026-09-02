import { describe, expect, it } from "vitest";
import {
  migrationLedgerBlockers,
  mapPackCutoverBlockers,
  productionReadinessBacklogBlockers,
  type ProductionReadinessSnapshot,
} from "../lib/production-readiness.js";

const readySnapshot: ProductionReadinessSnapshot = {
  role_name: "rockdev_api",
  database_name: "rockdev",
  can_login: true,
  inherits: false,
  is_superuser: false,
  can_create_role: false,
  can_create_database: false,
  can_replicate: false,
  bypasses_rls: false,
  connection_limit: 16,
  credential_valid_without_expiry: true,
  has_role_settings: false,
  has_memberships: false,
  can_connect_database: true,
  can_create_in_database: false,
  can_create_temporary: false,
  can_use_schema: true,
  can_create_in_schema: false,
  owns_database_object: false,
  required_schema_present: true,
  forbidden_authority_schema_present: false,
  mergin_source_reconciliation_backlog: 0,
  drawpile_export_publication_backlog: 0,
  map_pack_queued_or_building: 0,
};

describe("production readiness", () => {
  it("accepts drained source reconciliation and publication ledgers", () => {
    expect(productionReadinessBacklogBlockers(readySnapshot)).toEqual([]);
  });

  it("reports stable blocker codes for each undrained ledger", () => {
    expect(productionReadinessBacklogBlockers({
      ...readySnapshot,
      mergin_source_reconciliation_backlog: 1,
      drawpile_export_publication_backlog: 2,
    })).toEqual([
      "mergin_source_reconciliation_backlog",
      "drawpile_export_publication_backlog",
    ]);
  });

  it("requires the exact append-only migration ledger", () => {
    expect(migrationLedgerBlockers(
      new Map([["001.sql", "a"], ["002.sql", "b"]]),
      new Map([["001.sql", "changed"], ["003.sql", "c"]]),
    )).toEqual([
      "migration_hash_mismatch:001.sql",
      "migration_missing:002.sql",
      "migration_unknown:003.sql",
    ]);
  });

  it("blocks an imagery cutover until queued and building map packs drain", () => {
    const busy = { ...readySnapshot, map_pack_queued_or_building: 2 };
    expect(mapPackCutoverBlockers(busy, false)).toEqual([]);
    expect(mapPackCutoverBlockers(busy, true)).toEqual(["map_pack_queued_or_building"]);
    expect(mapPackCutoverBlockers(readySnapshot, true)).toEqual([]);
  });
});

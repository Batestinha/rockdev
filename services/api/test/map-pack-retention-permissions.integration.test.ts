import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RetiredMapPackRetention } from "../../map-pack-worker/src/retired-map-pack-retention.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)("current worker retention permissions", () => {
  it("repairs the real retention admission failure without restoring historical publication or mutable evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-retention-permissions-"));
    try {
      await discoveryDatabaseFixture(file!, async (client) => {
        const worker = new RetiredMapPackRetention({ dataRoot: root });
        // Reproduce the pre-103 role boundary; the outer transaction restores ACLs.
        await client.query("REVOKE SELECT ON rockdev.map_pack_retention_evidence_v2 FROM rockdev_map_pack_worker");
        await client.query("SET LOCAL ROLE rockdev_map_pack_worker");
        await client.query("SAVEPOINT before_missing_permission");
        await expect(worker.runOnce(client)).rejects.toMatchObject({ code: "42501" });
        await client.query("ROLLBACK TO SAVEPOINT before_missing_permission");
        await client.query("SET LOCAL ROLE NONE");
        await client.query(await readFile(new URL("../../../db/migrations/103_map_pack_retention_permissions.sql", import.meta.url), "utf8"));
        await client.query("SET LOCAL ROLE rockdev_map_pack_worker");
        // All real historical retention selectors must complete before current work.
        await expect(worker.runOnce(client)).resolves.toBe(false);
        const permissions = (await client.query(`SELECT
          has_table_privilege(current_user,'rockdev.map_pack_retention_evidence_v2','SELECT') AS read_schedule,
          has_table_privilege(current_user,'rockdev.map_pack_retention_evidence_v2','INSERT') AS append_evidence,
          has_sequence_privilege(current_user,'rockdev.map_pack_retention_evidence_v2_id_seq','USAGE') AS append_identity,
          has_table_privilege(current_user,'rockdev.map_pack_retention_evidence_v2','UPDATE') AS rewrite_evidence,
          has_table_privilege(current_user,'rockdev.map_pack_retention_evidence_v2','DELETE') AS delete_evidence,
          has_table_privilege(current_user,'rockdev.map_pack_requests_v2','INSERT') AS create_retired_request,
          has_table_privilege(current_user,'rockdev.map_pack_publication_intents_v2','INSERT') AS publish_retired_pack
        `)).rows[0];
        expect(permissions).toEqual({ read_schedule: true, append_evidence: true, append_identity: true,
          rewrite_evidence: false, delete_evidence: false, create_retired_request: false, publish_retired_pack: false });
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

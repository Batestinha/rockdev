import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RockdevBrowseService } from "../src/rockdev/browse-service.js";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";
import { RockdevPhotoService, type RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import { RockdevTopoWorkflowService } from "../src/rockdev/topo-workflow-service.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("Browse on an isolated PostGIS database", () => {
  it("keeps blank search typed, escapes search, paginates and lists standalone roots with archive filters", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), first = randomUUID(), second = randomUUID(), archived = randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'integration-contract-browse',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", ["a".repeat(64), actor]);
      for (const [id, name] of [[first, "Alpha root"], [second, "Bravo 100%_root"], [archived, "Charlie archived"]]) {
        await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
          position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,$2,'DIRECT',$3,2,
          ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`, [id, name, actor]);
      }
      // Removing a mistaken place is distinct from archiving its topo. A
      // tombstone must never reappear in either active or archived results.
      await owner.query("UPDATE rockdev.boulders SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,tombstone_reason='user_confirmed_mistake',aggregate_revision=aggregate_revision+1 WHERE id=$1", [archived, actor]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const inventory = new RockdevPlaceService(pool, { check: async () => ({ allowed: true }) } as never);
      for (const q of ["", "   "]) {
        const page = await inventory.inventory(actor, { q, includeCandidates: false, limit: 1 });
        expect(page.entries).toHaveLength(1);
        expect(page.nextCursor).not.toBeNull();
        const next = await inventory.inventory(actor, { q, includeCandidates: false, limit: 1, cursor: page.nextCursor });
        expect(next.entries).toHaveLength(1); expect(next.entries[0]).not.toEqual(page.entries[0]);
      }
      // Punctuation is normalized out of names; a literal wildcard search must
      // not accidentally match every saved place.
      expect((await inventory.inventory(actor, { q: "%_", includeCandidates: false })).entries).toEqual([]);
      expect((await inventory.inventory(actor, { q: "100", includeCandidates: false })).entries).toMatchObject([{ placeId: second }]);
      expect((await inventory.inventory(actor, { q: "Alpha", kind: "BOULDER", includeCandidates: false })).entries).toMatchObject([{ placeId: first }]);
      expect((await inventory.inventory(actor, { q: "missing", includeCandidates: false })).entries).toEqual([]);
      const browse = new RockdevBrowseService(pool);
      const root = await browse.tree({ parentKind: "ROOT", archive: "ACTIVE", limit: 1 });
      expect(root.children).toMatchObject([{ kind: "BOULDER", id: first, name: "Alpha root", archiveState: "ACTIVE" }]);
      const next = await browse.tree({ parentKind: "ROOT", archive: "ACTIVE", limit: 1, cursor: root.nextCursor });
      expect(next.children).toMatchObject([{ id: second }]); expect(next.nextCursor).toBeNull();
      expect((await browse.tree({ parentKind: "ROOT", archive: "ARCHIVED" })).children).toEqual([]);
      expect((await browse.tree({ parentKind: "ROOT", archive: "ALL" })).children).toHaveLength(2);
      await expect(browse.tree({ parentKind: "ROOT", cursor: "invalid" })).rejects.toMatchObject({ code: "invalid_cursor" });
    });
  }, 30_000);
  it("keeps archived problems and topos reachable through a standalone root and restores media", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), boulder = randomUUID(), sha = "a".repeat(64), pixel = "b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'integration-contract-media',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", [sha, actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Media root','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`, [boulder, actor]);
      const gateway: RockdevMediaGateway = {
        authorizeUpload: async () => ({ uploadUrl: "https://media.test.invalid/upload", uploadMethod: "PUT", requiredHeaders: {} }),
        finalizeUpload: async () => ({ objectKey: `sha256/aa/${sha}`, sha256: sha, byteSize: 2048, mimeType: "image/jpeg",
          width: 100, height: 100, canonicalPixelSha256: pixel, pixelDecoderSha256: "c".repeat(64), verifiedAt: new Date().toISOString() }),
        authorizeRead: async () => ({ url: "https://media.test.invalid/photo", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      };
      const photos = new RockdevPhotoService(pool, { check: async () => ({ allowed: true }) } as never, gateway);
      const workflow = new RockdevTopoWorkflowService(pool, photos, gateway);
      const browse = new RockdevBrowseService(pool);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const upload = await photos.createUploadIntent(actor, boulder, { mutationId: randomUUID(), fileName: "fixture.jpg",
        byteSize: 2048, mimeType: "image/jpeg", sha256: sha, width: 100, height: 100, capturedAt: new Date().toISOString() });
      const photo = await photos.completeUpload(actor, upload.uploadId, {});
      const drawing = await photos.startTopo(actor, photo.photoId, { expectedBackgroundPixelSha256: pixel });
      const problem = await photos.createLine(actor, drawing.drawingDocumentId, { mutationId: randomUUID(), problemName: "First problem",
        description: "Sit start", observedAt: new Date().toISOString(), characteristics: [] });
      await workflow.archiveTopo(actor, drawing.drawingDocumentId, { mutationId: randomUUID(), reason: "Pending fixture archive" });
      await workflow.restoreTopo(actor, drawing.drawingDocumentId, { mutationId: randomUUID(), reason: "Pending fixture restore" });
      expect((await pool.query("SELECT state::text FROM rockdev.drawing_documents WHERE id=$1", [drawing.drawingDocumentId])).rows[0]!.state).toBe("PENDING_PROVISION");
      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`, [drawing.drawingDocumentId]);
      await owner.query("UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1", [problem.lineId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      expect(await workflow.authorizePreview(actor, photo.photoId)).toMatchObject({ photoId: photo.photoId, previewKind: "PHOTO", sha256: sha });
      expect((await browse.flat({ archive: "ACTIVE" })).rows).toMatchObject([{ boulder: { id: boulder }, problem: { problemName: "First problem" } }]);
      await workflow.archiveProblem(actor, problem.lineId, { mutationId: randomUUID(), reason: "Fixture archive" });
      expect((await browse.flat({ archive: "ACTIVE" })).rows).toEqual([]);
      expect((await browse.flat({ archive: "ARCHIVED" })).rows).toMatchObject([{ problem: { id: problem.lineId, archiveState: "ARCHIVED" } }]);
      let branch=(await browse.tree({ parentKind: "ROOT", archive: "ARCHIVED" })).children[0]!;
      for(let depth=0;branch.kind!=="BOULDER"&&depth<3;depth++)
        branch=(await browse.tree({parentKind:branch.kind,parentId:branch.id,archive:"ARCHIVED"})).children[0]!;
      expect(branch).toMatchObject({id:boulder,archiveState:"ACTIVE",archivedProblemCount:1});
      await workflow.restoreProblem(actor, problem.lineId, { mutationId: randomUUID(), reason: "Fixture restore" });
      expect((await browse.tree({ parentKind: "ROOT", archive: "ARCHIVED" })).children).toEqual([]);
      await workflow.archiveTopo(actor, drawing.drawingDocumentId, { mutationId: randomUUID(), reason: "Fixture topo archive" });
      expect((await browse.flat({ archive: "ARCHIVED" })).rows).toMatchObject([{ lifecycleState: "ARCHIVED" }]);
      expect((await browse.tree({ parentKind: "ROOT", archive: "ARCHIVED" })).children).toHaveLength(1);
      const tx = await pool.connect();
      await tx.query("BEGIN");
      await expect(tx.query("UPDATE rockdev.drawing_documents SET state='ACTIVE',archived_at=NULL,archived_by=NULL,archive_reason=NULL,pre_archive_state=NULL,restored_at=clock_timestamp() WHERE id=$1",
        [drawing.drawingDocumentId])).rejects.toThrow("invalid revisioned topo restore");
      await tx.query("ROLLBACK"); tx.release();
      await workflow.restoreTopo(actor, drawing.drawingDocumentId, { mutationId: randomUUID(), reason: "Fixture topo restore" });
      expect((await browse.flat({ archive: "ACTIVE" })).rows).toMatchObject([{ problem: { id: problem.lineId, archiveState: "ACTIVE" } }]);
      expect((await photos.listPlaceMedia(actor, boulder)).boulders[0]!.photos).toHaveLength(1);
      await workflow.archiveProblem(actor, problem.lineId, { mutationId: randomUUID(), reason: "Retained history" });
      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.boulders SET archived_at=clock_timestamp(),archived_by=$2,
        archive_reason='Integration archive fixture',standalone_lifecycle='BUSTED',
        aggregate_revision=aggregate_revision+1 WHERE id=$1`, [boulder, actor]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      await expect(photos.listPlaceMedia(actor, boulder)).rejects.toMatchObject({ code: "place_not_found" });
      const history = await workflow.listPlaceMedia(actor, boulder, {
        boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: true,
      });
      expect(history).toMatchObject({ placeId: boulder, acceptsNewBoulderMedia: false,
        capabilities: { canAddPhoto: false, canDrawTopo: false },
        boulders: [{ photos: [{ id: photo.photoId, canDelete: false,
          drawing: { problems: [{ id: problem.lineId, archiveState: "ARCHIVED" }] } }] }] });
      expect(await workflow.authorizePreview(actor, photo.photoId)).toMatchObject({
        photoId: photo.photoId, previewKind: "PHOTO", sha256: sha,
      });
    });
  }, 30_000);
});

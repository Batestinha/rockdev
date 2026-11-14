import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, CatalogPhotoReplacementReceiptSchema } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { RockdevPhotoService, type RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import { RockdevPhotoReplacementService } from "../src/rockdev/photo-replacement-service.js";
import { ManagedCatalogUnavailableError } from "../src/rockdev/managed-catalog-boundary.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const actor = () => randomUUID();

async function fixture(run: (context: {
  owner: import("pg").PoolClient;
  pool: import("../src/database.js").DatabasePool;
  photos: RockdevPhotoService;
  replacements: RockdevPhotoReplacementService;
  userId: string;
  boulderId: string;
  upload: (sha: string) => Promise<string>;
}) => Promise<void>) {
  await discoveryDatabaseFixture(file!, async (owner, pool) => {
    const userId = actor(), boulderId = randomUUID();
    await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'replacement-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
      ["a".repeat(64), userId]);
    await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
      position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Replacement fixture','DIRECT',$2,2,
      ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,
    [boulderId, userId]);
    const expected = new Map<string,string>();
    const gateway: RockdevMediaGateway = {
      authorizeUpload: async (request) => { expected.set(request.uploadId, request.expectedSha256);
        return { uploadUrl: "https://media.example/upload", uploadMethod: "PUT", requiredHeaders: {} }; },
      finalizeUpload: async (request) => { const sha = expected.get(request.uploadId)!;
        return { objectKey: `sha256/${sha.slice(0,2)}/${sha}`, sha256: sha, byteSize: 2048,
          mimeType: "image/jpeg", width: 100, height: 100, canonicalPixelSha256: sha,
          pixelDecoderSha256: "c".repeat(64), verifiedAt: new Date().toISOString() }; },
      authorizeRead: async () => ({ url: "https://media.example/photo", expiresAt: new Date(Date.now()+60_000).toISOString() }),
    };
    const access = { check: async () => ({ allowed: true }) } as never;
    const photos = new RockdevPhotoService(pool, access, gateway);
    const replacements = new RockdevPhotoReplacementService(pool, access, photos);
    const upload = async (sha: string) => {
      const intent = await photos.createUploadIntent(userId, boulderId, {
        mutationId: randomUUID(), fileName: "fixture.jpg", byteSize: 2048,
        mimeType: "image/jpeg", sha256: sha, width: 100, height: 100,
        capturedAt: new Date().toISOString(),
      });
      return (await photos.completeUpload(userId, intent.uploadId, {})).photoId;
    };
    await run({ owner, pool, photos, replacements, userId, boulderId, upload });
  });
}

describe.skipIf(!file)("photo replacement against PostgreSQL", () => {
  it("keeps the old photo visible until a zero-problem replacement is confirmed", async () => {
    await fixture(async ({owner,pool,photos,replacements,userId,boulderId,upload}) => {
      const sourcePhotoId = await upload("1".repeat(64));
      await owner.query(`UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',
        aggregate_revision=aggregate_revision+1 WHERE id=$1`,[boulderId]);
      const transitionsBefore=(await pool.query(`SELECT count(*)::int count
        FROM rockdev.automatic_stage_events WHERE boulder_id=$1`,[boulderId])).rows[0]!.count;
      const started = await replacements.begin(userId,sourcePhotoId,{mutationId:randomUUID()});
      const uploadIntent = await replacements.uploadIntent(userId,started.replacementId,{
        mutationId:randomUUID(),fileName:"new.jpg",byteSize:2048,mimeType:"image/jpeg",
        sha256:"2".repeat(64),width:100,height:100,capturedAt:new Date().toISOString(),
      });
      const candidatePhotoId=(await photos.completeUpload(userId,uploadIntent.uploadId,{})).photoId;
      expect((await photos.listPlaceMedia(userId,boulderId)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([sourcePhotoId]);
      const prepared=await replacements.prepare(userId,started.replacementId);
      expect(prepared).toMatchObject({state:"REDRAWING",activeProblemCount:0,candidatePhotoId,
        candidateDrawingId:expect.any(String)});
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,
      [prepared.candidateDrawingId]);
      const completed=await replacements.confirm(userId,started.replacementId,{} as never);
      expect(completed.state).toBe("COMPLETED");
      expect((await pool.query(`SELECT standalone_lifecycle FROM rockdev.boulders
        WHERE id=$1`,[boulderId])).rows[0]!.standalone_lifecycle).toBe('DEVELOPMENT_ADVANCED');
      expect((await pool.query(`SELECT count(*)::int count FROM rockdev.automatic_stage_events
        WHERE boulder_id=$1`,[boulderId])).rows[0]!.count).toBe(transitionsBefore);
      expect((await photos.listPlaceMedia(userId,boulderId)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([candidatePhotoId]);
      expect((await replacements.confirm(userId,started.replacementId,{} as never)).state).toBe("COMPLETED");
      expect((await pool.query<{publication_state:string}>(
        "SELECT publication_state FROM rockdev.protected_photos WHERE id=$1",[candidatePhotoId])).rows[0]!.publication_state).toBe("ACTIVE");
    });
  },30_000);

  it("carries active identities into blank layers, leaves archived problems behind, and allows cancellation", async () => {
    await fixture(async ({owner,pool,photos,replacements,userId,boulderId,upload}) => {
      const sourcePhotoId=await upload("3".repeat(64));
      const drawing=await photos.startTopo(userId,sourcePhotoId,{expectedBackgroundPixelSha256:"3".repeat(64)});
      const create=async (name:string) => photos.createLine(userId,drawing.drawingDocumentId,{
        mutationId:randomUUID(),problemName:name,description:`${name} constraints`,observedAt:new Date().toISOString(),
        characteristics:[{key:"LANDING",valueSchemaVersion:1,value:{stars:2}}],
      });
      const one=await create("First"),two=await create("Second"),archived=await create("Historical");
      await owner.query(`UPDATE rockdev.topo_lines SET archived_at=clock_timestamp(),archived_by=$2,
        archive_reason='Historical fixture',lifecycle_revision=lifecycle_revision+1 WHERE id=$1`,[archived.lineId,userId]);
      const started=await replacements.begin(userId,sourcePhotoId,{mutationId:randomUUID()});
      expect(started.activeProblemCount).toBe(2);
      const intent=await replacements.uploadIntent(userId,started.replacementId,{
        mutationId:randomUUID(),fileName:"new.jpg",byteSize:2048,mimeType:"image/jpeg",
        sha256:"4".repeat(64),width:100,height:100,capturedAt:new Date().toISOString(),
      });
      const candidatePhotoId=(await photos.completeUpload(userId,intent.uploadId,{})).photoId;
      const prepared=await replacements.prepare(userId,started.replacementId);
      expect(prepared.problems.map(problem=>problem.sourceProblemId).sort()).toEqual([one.lineId,two.lineId].sort());
      expect(prepared.problems.every(problem=>Boolean(problem.candidateProblemId))).toBe(true);
      const candidate=(await pool.query<{stable_code:string;problem_name:string|null;drawpile_layer_id:number|null}>(`
        SELECT stable_code,problem_name,drawpile_layer_id FROM rockdev.topo_lines
        WHERE drawing_document_id=$1 ORDER BY stable_code`,[prepared.candidateDrawingId])).rows;
      expect(candidate).toHaveLength(2);
      expect(candidate.map(line=>line.problem_name).sort()).toEqual(["First","Second"]);
      expect(candidate.every(line=>line.drawpile_layer_id===null)).toBe(true);
      await expect(replacements.confirm(userId,started.replacementId,{} as never)).rejects.toThrow();
      const cancelled=await replacements.cancel(userId,started.replacementId);
      expect(cancelled.state).toBe("CANCELLED");
      expect((await photos.listPlaceMedia(userId,boulderId)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([sourcePhotoId]);
      expect((await pool.query<{publication_state:string}>(
        "SELECT publication_state FROM rockdev.protected_photos WHERE id=$1",[candidatePhotoId])).rows[0]!.publication_state)
        .toBe("CANCELLED_REPLACEMENT");
    });
  },30_000);

  it("keeps a linked old photo active through a Catalog interruption and finalizes a replayed receipt", async () => {
    await fixture(async ({owner,pool,photos,userId,boulderId,upload}) => {
      const sourcePhotoId=await upload("5".repeat(64));
      const sourceDrawing=await photos.startTopo(userId,sourcePhotoId,{expectedBackgroundPixelSha256:"5".repeat(64)});
      const sourceLine=await photos.createLine(userId,sourceDrawing.drawingDocumentId,{
        mutationId:randomUUID(),problemName:"Linked route",description:"Start low and top out.",
        observedAt:new Date().toISOString(),characteristics:[],
      });
      const linkId=randomUUID(),catalogLinkId=randomUUID(),topoId=randomUUID(),problemId=randomUUID();
      await owner.query(`INSERT INTO rockdev.managed_catalog_links
        (id,drawing_document_id,catalog_link_id,accepted_proposal_id,state,boulder_catalog_entity_id,
          catalog_topo_entity_id,catalog_topo_version,visibility,accepted_by_curator_id,accepted_at)
        VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,1,'MEMBERS',$7,clock_timestamp())`,
      [linkId,sourceDrawing.drawingDocumentId,catalogLinkId,randomUUID(),randomUUID(),topoId,userId]);
      await owner.query(`INSERT INTO rockdev.managed_catalog_problem_mappings
        (managed_link_id,topo_line_id,stable_code,catalog_problem_entity_id,catalog_version,last_metadata_revision)
        VALUES($1,$2,$3,$4,1,1)`,[linkId,sourceLine.lineId,sourceLine.stableCode,problemId]);
      let published=false,calls=0;
      const catalog={replacePhoto:async (request: import("@topomare/rockdev-contracts").CatalogPhotoReplacementRequest) => {
        calls++;
        if(!published){published=true;throw new ManagedCatalogUnavailableError("Catalog response was interrupted");}
        const receipt={schemaVersion:1,contract:"topomare.rockdb.photo-replacement.v1",
          replacementId:request.replacementId,linkId:request.linkId,
          requestSha256:createHash("sha256").update(canonicalJson(request)).digest("hex"),
          topoEntityId:topoId,topoVersion:2,sourcePhotoId:request.sourcePhotoId,
          candidatePhotoId:request.candidatePhotoId,candidateDrawingDocumentId:request.candidateDrawingDocumentId,
          drawingRevisionId:request.drawingRevisionId,photoAssetId:randomUUID(),renderAssetId:randomUUID(),
          photoCopyReceiptSha256:"6".repeat(64),renderCopyReceiptSha256:"7".repeat(64),
          problems:[{sourceProblemId:sourceLine.lineId,candidateProblemId:candidateLineId,
            catalogEntityId:problemId,catalogVersion:1,stableCode:sourceLine.stableCode}],
          publishedAt:new Date().toISOString(),replayed:true};
        return CatalogPhotoReplacementReceiptSchema.parse(receipt);
      }} as never;
      const replacements=new RockdevPhotoReplacementService(pool,{check:async()=>({allowed:true})} as never,photos,catalog);
      const started=await replacements.begin(userId,sourcePhotoId,{mutationId:randomUUID()});
      const intent=await replacements.uploadIntent(userId,started.replacementId,{
        mutationId:randomUUID(),fileName:"new.jpg",byteSize:2048,mimeType:"image/jpeg",
        sha256:"6".repeat(64),width:100,height:100,capturedAt:new Date().toISOString(),
      });
      const candidatePhotoId=(await photos.completeUpload(userId,intent.uploadId,{})).photoId;
      const prepared=await replacements.prepare(userId,started.replacementId);
      const candidateLineId=prepared.problems[0]!.candidateProblemId!;
      const revisionId=randomUUID();
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,
      [prepared.candidateDrawingId]);
      await owner.query(`UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1`,[candidateLineId]);
      const mapping=[{problemId:candidateLineId,stableCode:sourceLine.stableCode,
        semanticLayerId:(await pool.query<{semantic_layer_id:string}>(
          "SELECT semantic_layer_id FROM rockdev.topo_lines WHERE id=$1",[candidateLineId])).rows[0]!.semantic_layer_id,
        drawpileLayerId:"257",metadataRevision:1}];
      await owner.query(`INSERT INTO rockdev.drawing_revisions
        (id,drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
          recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,
          rendered_object_key,rendered_png_sha256,rendered_png_byte_size,verification_result,
          verified,requested_at,verified_at)
        VALUES($1,$2,1,'01j5a7b8c9d0e1f2g3h4jkmnpq',0,1,$3,$4,$5::jsonb,1,$6,$7,2048,$8::jsonb,
          true,clock_timestamp(),clock_timestamp())`,
      [revisionId,prepared.candidateDrawingId,"8".repeat(64),"9".repeat(64),JSON.stringify(mapping),
        `sha256/aa/${"a".repeat(64)}`,"a".repeat(64),
        JSON.stringify({activeLinePixelCounts:{[candidateLineId]:42}})]);
      await owner.query("UPDATE rockdev.drawing_documents SET latest_verified_revision_id=$2 WHERE id=$1",
        [prepared.candidateDrawingId,revisionId]);
      await expect(replacements.confirm(userId,started.replacementId,{} as never))
        .rejects.toBeInstanceOf(ManagedCatalogUnavailableError);
      expect((await replacements.read(userId,started.replacementId)).state).toBe("PUBLISHING");
      expect((await photos.listPlaceMedia(userId,boulderId)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([sourcePhotoId]);
      expect((await replacements.confirm(userId,started.replacementId,{} as never)).state).toBe("COMPLETED");
      expect((await photos.listPlaceMedia(userId,boulderId)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([candidatePhotoId]);
      expect((await replacements.confirm(userId,started.replacementId,{} as never)).state).toBe("COMPLETED");
      expect(calls).toBe(2);
    });
  },30_000);
});

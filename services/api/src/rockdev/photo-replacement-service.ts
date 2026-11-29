import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, CatalogPhotoReplacementRequestSchema,
  CatalogPhotoReplacementReceiptSchema, RockdevPhotoUploadIntentRequestSchema, DrawingRevisionActiveLineSchema, UuidSchema,
  type RockdevPhotoUploadIntentRequest, type RockdevOfflineOperationV9 } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { RockdevPhotoPolicyError, type RockdevPhotoService } from "./photo-service.js";
import type { ManagedCatalogBoundary } from "./managed-catalog-boundary.js";
import type { RockdbRequestCredential } from "./catalog-proposal-boundary.js";

const SnapshotLineSchema = z.object({ id: UuidSchema, stableCode: z.string().regex(/^R[0-9]{3,}$/u),
  metadataRevision: z.number().int().positive(), lifecycleRevision: z.number().int().positive(),
  problemName: z.string().nullable(), gradeSystem: z.string().nullable(), gradeValue: z.string().nullable(),
  description: z.string().nullable(), targetCatalogEntityId: UuidSchema.nullable(),
  baseCatalogVersion: z.number().int().positive().nullable(),
  catalogEntityId: UuidSchema.nullable(), catalogVersion: z.number().int().positive().nullable(),
  characteristics: z.array(z.object({ key: z.string(), valueSchemaVersion: z.number().int().positive(),
    value: z.unknown() }).strict()).max(3) }).strict();
const SnapshotSchema = z.object({ sourcePhotoId: UuidSchema, boulderId: UuidSchema,
  sourceImportActor:UuidSchema.optional(),
  drawingDocumentId: UuidSchema.nullable(), photoBlobSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  photoPixelSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  drawingBase:z.object({drawingDocumentId:UuidSchema,lifecycleRevision:z.number().int().positive().safe(),
    revisionId:UuidSchema.nullable()}).strict().nullable().optional(),
  managedLink: z.object({ id: UuidSchema, catalogLinkId: UuidSchema, topoVersion: z.number().int().positive() }).strict().nullable(),
  lines: z.array(SnapshotLineSchema).max(500) }).strict();
type Snapshot = z.infer<typeof SnapshotSchema>;
type DraftRow = { id: string; source_photo_id: string; actor_user_id: string; state: string;
  source_snapshot: unknown; source_snapshot_sha256: string; candidate_photo_id: string | null;
  candidate_drawing_id: string | null; catalog_link_id: string | null;
  catalog_request: unknown | null; catalog_request_sha256: string | null;
  catalog_receipt: unknown | null };
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const conflict = (message: string) => new RockdevPhotoPolicyError("archive_conflict", message);
export class SourcePhotoHasEditorWork extends RockdevPhotoPolicyError {
  constructor(){super("archive_conflict","The retained source topo has editor work requiring review");}
}

export class RockdevPhotoReplacementService {
  constructor(private readonly pool: DatabasePool, private readonly access: AccessService,
    private readonly photos: RockdevPhotoService,
    private readonly catalog?: ManagedCatalogBoundary) {}

  private linked(source:Snapshot){return !this.photos.climbing&&Boolean(source.managedLink);}

  private async requireEditor(actorId: string) {
    for (const permissionKey of ["rockdev.photo.add", "rockdev.topo.draw"] as const) {
      const decision = await this.access.check({ userId: actorId, applicationKey: "rockdev", permissionKey });
      if (!decision.allowed) throw new RockdevPhotoPolicyError("permission_denied",
        `Permission ${permissionKey} is required`, permissionKey, decision.reason);
    }
  }

  private async snapshot(client: PoolClient, photoId: string, base:boolean|Snapshot=false, sourceImportActor?:string): Promise<Snapshot> {
    const withDrawingBase=typeof base==="boolean"?base:base.drawingBase!==undefined;
    if(typeof base!=="boolean")sourceImportActor=base.sourceImportActor;
    const photo = (await client.query<{ boulder_id: string; drawing_document_id: string | null;
      sha256: string; canonical_pixel_sha256: string; archived_at: Date | null;
      deleted_at: Date | null; purged_at: Date | null; publication_state: string }>(`
      SELECT submission.boulder_id,document.id drawing_document_id,blob.sha256,
        photo.canonical_pixel_sha256,submission.archived_at,photo.deleted_at,blob.purged_at,
        photo.publication_state
      FROM rockdev.protected_photos photo
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
      LEFT JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
      WHERE photo.id=$1 FOR UPDATE OF photo,submission`, [photoId])).rows[0];
    if (!photo || photo.archived_at || photo.deleted_at || photo.purged_at ||
        photo.publication_state !== "ACTIVE") throw conflict("Source photo is unavailable");
    const link = photo.drawing_document_id ? (await client.query<{ id: string; catalog_link_id: string;
      catalog_topo_version: string; state: string }>(`
      SELECT id,catalog_link_id,catalog_topo_version::text,state FROM rockdev.managed_catalog_links
      WHERE drawing_document_id=$1 FOR SHARE`, [photo.drawing_document_id])).rows[0] : undefined;
    if (link && !["ACTIVE","REPLACING"].includes(link.state))
      throw conflict("RockDB link needs attention before replacing this photo");
    const lines = photo.drawing_document_id ? (await client.query<{ id: string; stable_code: string;
      metadata_revision: string; lifecycle_revision: string; problem_name: string | null;
      grade_system: string | null; grade_value: string | null; description: string | null;
      target_catalog_entity_id: string | null; base_catalog_version: number | null;
      catalog_problem_entity_id: string | null; catalog_version: string | null }>(`
      SELECT line.id,line.stable_code,line.metadata_revision::text,line.lifecycle_revision::text,
        line.problem_name,line.grade_system,line.grade_value,line.description,
        line.target_catalog_entity_id,line.base_catalog_version,
        mapping.catalog_problem_entity_id,mapping.catalog_version::text
      FROM rockdev.topo_lines line
      LEFT JOIN rockdev.managed_catalog_problem_mappings mapping ON mapping.topo_line_id=line.id
      WHERE line.drawing_document_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL
      ORDER BY line.stable_code FOR SHARE OF line`, [photo.drawing_document_id])).rows : [];
    const ids = lines.map((line) => line.id);
    const values = ids.length ? (await client.query<{ topo_line_id: string; key: string;
      value_schema_version: number; payload: unknown }>(`
      SELECT topo_line_id,key::text,value_schema_version,payload FROM rockdev.media_characteristics
      WHERE topo_line_id=ANY($1::uuid[]) AND status='ACTIVE' ORDER BY topo_line_id,key`,[ids])).rows : [];
    if(sourceImportActor&&photo.drawing_document_id){
      // A native editing session can change ink without an offline contribution.
      const touched=await client.query(`SELECT 1 FROM rockdev.topo_lines l WHERE l.id=ANY($1::uuid[]) AND
        (l.created_by IS DISTINCT FROM $2::uuid OR
         EXISTS(SELECT 1 FROM rockdev.topo_line_contributions c WHERE c.line_id=l.id AND NOT c.source_import))
        UNION ALL SELECT 1 FROM rockdev.topo_editor_leases WHERE drawing_document_id=$3 AND actor_user_id<>$2 LIMIT 1`,
        [ids,sourceImportActor,photo.drawing_document_id]);
      if(touched.rowCount)throw new SourcePhotoHasEditorWork();
    }
    let drawingBase:Snapshot["drawingBase"];
    if(withDrawingBase){
      const document=photo.drawing_document_id?(await client.query<{id:string;lifecycle_revision:string;latest_verified_revision_id:string|null;state:string}>(`
        SELECT id,lifecycle_revision::text,latest_verified_revision_id,state::text FROM rockdev.drawing_documents
        WHERE id=$1 FOR UPDATE`,[photo.drawing_document_id])).rows[0]:undefined;
      if(document&&document.state!=="ACTIVE")throw conflict("Source drawing is unavailable");
      if(document&&(await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
        WHERE drawing_document_id=$1 AND released_at IS NULL LIMIT 1`,[document.id])).rows[0])
        throw conflict("Close the source editor before synchronizing its replacement");
      drawingBase=document?{drawingDocumentId:document.id,lifecycleRevision:Number(document.lifecycle_revision),
        revisionId:document.latest_verified_revision_id}:null;
      const pinned=typeof base==="object"?base.drawingBase?.revisionId:null;
      if(sourceImportActor&&pinned&&drawingBase?.revisionId&&drawingBase.revisionId!==pinned){
        // A numbering or metadata publication can seal the same imported ink
        // again. Compare both verified revisions while the document is locked.
        // The original pin remains an audit reference in the retained draft.
        const equivalent=await client.query(`SELECT 1 FROM rockdev.drawing_revisions a,rockdev.drawing_revisions b
          WHERE a.id=$1 AND b.id=$2 AND a.verified AND b.verified AND a.drawing_document_id=b.drawing_document_id
         AND a.cut_session_ulid=b.cut_session_ulid AND a.cut_reset_start_id=b.cut_reset_start_id AND a.cut_history_position>=b.cut_history_position
         AND a.verification_result->'activeLinePixelCounts'=b.verification_result->'activeLinePixelCounts'
         AND a.verification_result->'background'=b.verification_result->'background'
         AND coalesce(a.verification_result->'attributedContributions','[]')=coalesce(b.verification_result->'attributedContributions','[]')
         AND (SELECT jsonb_agg(v-'metadataRevision' ORDER BY v->>'problemId') FROM jsonb_array_elements(b.active_line_mapping) v)=
         (SELECT jsonb_agg(v-'metadataRevision' ORDER BY v->>'problemId') FROM jsonb_array_elements(a.active_line_mapping) v)
         AND (SELECT jsonb_agg(jsonb_build_array(v->>'lineId',v->'startPosition') ORDER BY v->>'lineId') FROM jsonb_array_elements(b.verification_result#>'{presentation,routes}') v)=
         (SELECT jsonb_agg(jsonb_build_array(v->>'lineId',v->'startPosition') ORDER BY v->>'lineId') FROM jsonb_array_elements(a.verification_result#>'{presentation,routes}') v)
         AND NOT EXISTS(SELECT 1 FROM rockdev.topo_line_contributions c JOIN rockdev.topo_lines l ON l.id=c.line_id
         WHERE l.drawing_document_id=a.drawing_document_id AND (c.state IN ('RECEIVED','LAYER_PENDING') OR c.applied_at>b.verified_at))`,[drawingBase.revisionId,pinned]);
        if(equivalent.rowCount)drawingBase.revisionId=pinned;
      }
    }
    return SnapshotSchema.parse({ sourcePhotoId: photoId, boulderId: photo.boulder_id,
      ...(withDrawingBase?{drawingBase}:{}),...(sourceImportActor?{sourceImportActor}:{}),
      drawingDocumentId: photo.drawing_document_id, photoBlobSha256: photo.sha256,
      photoPixelSha256: photo.canonical_pixel_sha256,
      managedLink: link ? { id: link.id, catalogLinkId: link.catalog_link_id,
        topoVersion: Number(link.catalog_topo_version) } : null,
      lines: lines.map((line) => ({ id: line.id, stableCode: line.stable_code,
        metadataRevision: Number(line.metadata_revision), lifecycleRevision: Number(line.lifecycle_revision),
        problemName: line.problem_name, gradeSystem: line.grade_system, gradeValue: line.grade_value,
        description: line.description, targetCatalogEntityId: line.target_catalog_entity_id,
        baseCatalogVersion: line.base_catalog_version, catalogEntityId: line.catalog_problem_entity_id,
        catalogVersion: line.catalog_version ? Number(line.catalog_version) : null,
        characteristics: values.filter((value) => value.topo_line_id === line.id).map((value) => ({
          key: value.key, valueSchemaVersion: value.value_schema_version, value: value.payload })) })) });
  }

  async begin(actorInput: string, sourcePhotoInput: string, requestInput: unknown,
    offline?:Extract<RockdevOfflineOperationV9,{kind:"PHOTO_REPLACEMENT"}>,sourceOnly=false) {
    const actorId = UuidSchema.parse(actorInput), sourcePhotoId = UuidSchema.parse(sourcePhotoInput);
    const { mutationId } = z.object({ mutationId: UuidSchema }).strict().parse(requestInput);
    await this.requireEditor(actorId);
    if(this.photos.climbing)await this.photos.climbing.photo(actorId,sourcePhotoId,true);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const prior = (await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE actor_user_id=$1 AND mutation_id=$2 FOR UPDATE`,[actorId,mutationId])).rows[0];
      if (prior) {
        if (prior.source_photo_id !== sourcePhotoId) throw conflict("Mutation ID belongs to another photo");
        await client.query("COMMIT"); return this.present(prior);
      }
      const snapshot = await this.snapshot(client,sourcePhotoId,Boolean(offline)||sourceOnly,sourceOnly?actorId:undefined);
      if(offline){
        const ids=(values:readonly {id:string;metadataRevision:number;lifecycleRevision:number}[])=>
          [...values].sort((a,b)=>a.id.localeCompare(b.id));
        if(offline.sourcePhotoId!==sourcePhotoId||offline.operationId!==mutationId||
          offline.sourceBlobSha256!==snapshot.photoBlobSha256||offline.boulder.placeId!==snapshot.boulderId||
          canonicalJson(offline.sourceDrawing)!==canonicalJson(snapshot.drawingBase)||
          canonicalJson(ids(offline.sourceProblems.map(problem=>({id:problem.problemId,metadataRevision:problem.metadataRevision,
            lifecycleRevision:problem.lifecycleRevision}))))!==canonicalJson(ids(snapshot.lines.map(line=>({id:line.id,
              metadataRevision:line.metadataRevision,lifecycleRevision:line.lifecycleRevision})))))
          throw conflict("The saved source photo, drawing or carried problems changed. Review the retained replacement draft.");
      }
      const active = (await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE source_photo_id=$1 AND state IN ('AWAITING_UPLOAD','REDRAWING','PUBLISHING','CATALOG_PUBLISHED')
        FOR UPDATE`,[sourcePhotoId])).rows[0];
      if (active) {
        if(offline)throw conflict("Another replacement already owns this source photo");
        if (active.actor_user_id !== actorId) throw conflict("A replacement is already in progress");
        await client.query("COMMIT"); return this.present(active);
      }
      const id = randomUUID();
      const draft = (await client.query<DraftRow>(`INSERT INTO rockdev.photo_replacements
        (id,source_photo_id,actor_user_id,mutation_id,state,source_snapshot,source_snapshot_sha256,catalog_link_id)
        VALUES($1,$2,$3,$4,'AWAITING_UPLOAD',$5::jsonb,$6,$7) RETURNING *`,
      [id,sourcePhotoId,actorId,mutationId,canonicalJson(snapshot),digest(snapshot),snapshot.managedLink?.id ?? null])).rows[0]!;
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.started','photo.replacement',$2,$3::jsonb)`,
      [actorId,id,JSON.stringify({sourcePhotoId,activeProblemCount:snapshot.lines.length})]);
      await client.query("COMMIT"); return this.present(draft);
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async read(actorInput: string, replacementInput: string) {
    const actorId = UuidSchema.parse(actorInput), replacementId = UuidSchema.parse(replacementInput);
    await this.requireEditor(actorId);
    const row = (await this.pool.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
      WHERE id=$1 AND actor_user_id=$2`,[replacementId,actorId])).rows[0];
    if (!row) throw conflict("Photo replacement was not found");
    if(this.photos.climbing)await this.photos.climbing.photo(actorId,row.source_photo_id,true);
    const mappings = (await this.pool.query<{ source_line_id: string; candidate_line_id: string }>(`
      SELECT source_line_id,candidate_line_id FROM rockdev.photo_replacement_line_versions
      WHERE replacement_id=$1`,[replacementId])).rows;
    const candidateBySource = new Map(mappings.map((mapping) => [mapping.source_line_id,mapping.candidate_line_id]));
    return { ...this.present(row), problems: this.present(row).problems.map((problem) => ({
      ...problem, candidateProblemId: candidateBySource.get(problem.sourceProblemId) ?? null })) };
  }

  async uploadIntent(actorInput: string, replacementInput: string, requestInput: RockdevPhotoUploadIntentRequest) {
    const actorId = UuidSchema.parse(actorInput), replacementId = UuidSchema.parse(replacementInput);
    const request = RockdevPhotoUploadIntentRequestSchema.parse(requestInput);
    await this.requireEditor(actorId);
    const row = (await this.pool.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
      WHERE id=$1 AND actor_user_id=$2`,[replacementId,actorId])).rows[0];
    if (!row || row.state !== "AWAITING_UPLOAD") throw conflict("Replacement is not awaiting an upload");
    const snapshot = SnapshotSchema.parse(row.source_snapshot);
    return this.photos.createUploadIntent(actorId,snapshot.boulderId,request,replacementId);
  }

  /** An untouched source photo can follow its climbs to a corrected owner while
   * an empty replacement is waiting. Keep that draft as cancelled history and
   * start a new one only when the owner is the sole snapshot difference. */
  async restartRelocatedSource(actorInput:string,replacementInput:string,mutationInput:string){
    const actorId=UuidSchema.parse(actorInput),replacementId=UuidSchema.parse(replacementInput),mutationId=UuidSchema.parse(mutationInput);
    await this.requireEditor(actorId);
    const before=(await this.pool.query<DraftRow>('SELECT * FROM rockdev.photo_replacements WHERE id=$1 AND actor_user_id=$2',
      [replacementId,actorId])).rows[0];
    if(!before)throw conflict('Source replacement was not found');
    if(this.photos.climbing)await this.photos.climbing.photo(actorId,before.source_photo_id,true);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const old=(await client.query<DraftRow>('SELECT * FROM rockdev.photo_replacements WHERE id=$1 AND actor_user_id=$2 FOR UPDATE',
        [replacementId,actorId])).rows[0]!;
      // A crash after this transaction but before the importer records the new
      // identity resumes the same replacement, including any upload in progress.
      const prior=(await client.query<DraftRow>('SELECT * FROM rockdev.photo_replacements WHERE actor_user_id=$1 AND mutation_id=$2',
        [actorId,mutationId])).rows[0];
      if(prior){
        if(prior.source_photo_id!==old.source_photo_id)throw conflict('Recovery mutation belongs to another photo');
        await client.query('COMMIT');return this.present(prior);
      }
      if(old.state!=='AWAITING_UPLOAD'||old.candidate_photo_id||old.candidate_drawing_id)throw conflict('Only an empty source replacement can follow its owner');
      const previous=SnapshotSchema.parse(old.source_snapshot),current=await this.snapshot(client,old.source_photo_id,previous);
      if(current.boulderId===previous.boulderId){await client.query('COMMIT');return this.present(old);}
      if(canonicalJson({...previous,boulderId:current.boulderId})!==canonicalJson(current))throw conflict('Source photo or drawing changed beyond its owner');
      const native=(await client.query(`SELECT 1 FROM rockdev.source_topo_restyles r
        JOIN rockdev.source_topo_imports i ON i.id=r.import_id
        WHERE r.replacement_id=$1 AND r.state='PENDING' AND i.state='APPLIED'
          AND i.photo_id=$2 AND i.boulder_id=$3 AND NOT i.provisional`,[replacementId,old.source_photo_id,current.boulderId])).rowCount;
      const started=(await client.query('SELECT 1 FROM rockdev.photo_upload_intents WHERE replacement_id=$1 LIMIT 1',[replacementId])).rowCount;
      const edited=(await client.query(`SELECT 1 FROM rockdev.topo_line_contributions
        WHERE line_id=ANY($1::uuid[]) AND NOT source_import LIMIT 1`,[current.lines.map(line=>line.id)])).rowCount;
      const open=current.drawingDocumentId&&(await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
        WHERE drawing_document_id=$1 AND released_at IS NULL LIMIT 1`,[current.drawingDocumentId])).rowCount;
      if(!native||started||edited||open)throw conflict('Source replacement needs review before restarting');
      await client.query(`UPDATE rockdev.photo_replacements SET state='CANCELLED',cancelled_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1`,[replacementId]);
      const next=(await client.query<DraftRow>(`INSERT INTO rockdev.photo_replacements
        (id,source_photo_id,actor_user_id,mutation_id,state,source_snapshot,source_snapshot_sha256,catalog_link_id)
        VALUES($1,$2,$3,$4,'AWAITING_UPLOAD',$5::jsonb,$6,$7) RETURNING *`,
        [randomUUID(),old.source_photo_id,actorId,mutationId,canonicalJson(current),digest(current),old.catalog_link_id])).rows[0]!;
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.restarted_after_owner_move','photo.replacement',$2,$3::jsonb)`,
        [actorId,next.id,JSON.stringify({previousReplacementId:replacementId,sourcePhotoId:old.source_photo_id,
          previousOwnerId:previous.boulderId,ownerId:current.boulderId})]);
      await client.query('COMMIT');return this.present(next);
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async prepare(actorInput: string, replacementInput: string) {
    const actorId=UuidSchema.parse(actorInput),replacementId=UuidSchema.parse(replacementInput);
    await this.requireEditor(actorId);
    const before=(await this.pool.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
      WHERE id=$1 AND actor_user_id=$2`,[replacementId,actorId])).rows[0];
    if (!before || before.state!=="REDRAWING" || !before.candidate_photo_id) throw conflict(
      "Replacement photo must finish protected upload verification first");
    const candidate=(await this.pool.query<{ canonical_pixel_sha256: string; publication_state: string }>(`
      SELECT canonical_pixel_sha256,publication_state FROM rockdev.protected_photos WHERE id=$1`,
    [before.candidate_photo_id])).rows[0];
    if (!candidate || candidate.publication_state!=="PENDING_REPLACEMENT") throw conflict(
      "Replacement photo is unavailable");
    const drawing=await this.photos.startTopo(actorId,before.candidate_photo_id,
      {expectedBackgroundPixelSha256:candidate.canonical_pixel_sha256});
    const client=await this.pool.connect();
    try { await client.query("BEGIN");
      const current=await this.snapshot(client,before.source_photo_id,SnapshotSchema.parse(before.source_snapshot));
      const draft=(await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements WHERE id=$1 FOR UPDATE`,
      [replacementId])).rows[0];
      if (!draft || draft.actor_user_id!==actorId || draft.state!=="REDRAWING" ||
        draft.candidate_photo_id!==before.candidate_photo_id ||
        draft.source_snapshot_sha256!==digest(current)) throw conflict(
        "Source problems changed while this replacement was being prepared");
      if (draft.candidate_drawing_id && draft.candidate_drawing_id!==drawing.drawingDocumentId) throw conflict(
        "Replacement drawing identity changed");
      const source=SnapshotSchema.parse(draft.source_snapshot);
      const existing=(await client.query<{ source_line_id: string; candidate_line_id: string }>(`
        SELECT source_line_id,candidate_line_id FROM rockdev.photo_replacement_line_versions
        WHERE replacement_id=$1 FOR UPDATE`,[replacementId])).rows;
      if (existing.length>0 && existing.length!==source.lines.length) throw conflict(
        "Replacement line preparation is incomplete");
      const mapped=new Map(existing.map((line)=>[line.source_line_id,line.candidate_line_id]));
      for (const line of source.lines) {
        if (mapped.has(line.id)) continue;
        const mutationId=randomUUID(),requestSha=digest({replacementId,sourceLineId:line.id,
          candidateDrawingId:drawing.drawingDocumentId});
        const inserted=(await client.query<{ id: string; semantic_layer_id: string }>(`
          INSERT INTO rockdev.topo_lines(drawing_document_id,stable_code,label,problem_name,
            grade_system,grade_value,description,target_catalog_entity_id,base_catalog_version,
            created_by,mutation_id,request_sha256,canonical_problem_id)
          VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,(SELECT canonical_problem_id FROM rockdev.topo_lines WHERE id=$12))
          RETURNING id,semantic_layer_id`,
        [drawing.drawingDocumentId,line.stableCode,line.problemName,line.gradeSystem,line.gradeValue,
          line.description,line.targetCatalogEntityId,line.baseCatalogVersion,actorId,mutationId,requestSha,line.id])).rows[0]!;
        await client.query(`INSERT INTO rockdev.photo_replacement_line_versions
          (replacement_id,source_line_id,candidate_line_id,stable_code,
            source_metadata_revision,source_lifecycle_revision)
          VALUES($1,$2,$3,$4,$5,$6)`,[replacementId,line.id,inserted.id,line.stableCode,
          line.metadataRevision,line.lifecycleRevision]);
        for (const characteristic of this.photos.climbing?[]:line.characteristics) await client.query(`
          INSERT INTO rockdev.subject_characteristics
            (topo_line_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
          VALUES($1,$2,$3,$4::jsonb,$5,clock_timestamp(),'WEB')`,
        [inserted.id,characteristic.key,characteristic.valueSchemaVersion,
          JSON.stringify(characteristic.value),actorId]);
        await client.query("SELECT rockdev.enqueue_subject_projection_v5('TOPO_LINE',$1,$2)",
          [inserted.id,actorId]);
        await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          VALUES('drawpile.route_layer.create',$1,$2::jsonb)`,[drawing.drawingDocumentId,
          JSON.stringify({drawingDocumentId:drawing.drawingDocumentId,lineId:inserted.id,
            stableCode:line.stableCode,semanticLayerId:inserted.semantic_layer_id,
            label:line.stableCode,layerName:line.stableCode,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",idempotencyKey:`drawpile-layer:${inserted.id}`})]);
        mapped.set(line.id,inserted.id);
      }
      await client.query(`UPDATE rockdev.photo_replacements SET candidate_drawing_id=$2,
        updated_at=clock_timestamp() WHERE id=$1`,[replacementId,drawing.drawingDocumentId]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.prepared','photo.replacement',$2,$3::jsonb)`,
      [actorId,replacementId,JSON.stringify({candidatePhotoId:draft.candidate_photo_id,
        drawingDocumentId:drawing.drawingDocumentId,problemCount:source.lines.length})]);
      await client.query("COMMIT");
      return this.read(actorId,replacementId);
    } catch(error) {await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async cancel(actorInput: string, replacementInput: string) {
    const actorId=UuidSchema.parse(actorInput),replacementId=UuidSchema.parse(replacementInput);
    await this.requireEditor(actorId);
    const client=await this.pool.connect();
    try { await client.query("BEGIN");
      const draft=(await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE id=$1 AND actor_user_id=$2 FOR UPDATE`,[replacementId,actorId])).rows[0];
      if (!draft) throw conflict("Photo replacement was not found");
      if (draft.state==="CANCELLED") {await client.query("COMMIT");return this.present(draft);}
      if (!["AWAITING_UPLOAD","REDRAWING"].includes(draft.state)) throw conflict(
        "Publication has started; retry confirmation to finish this replacement");
      if (draft.candidate_drawing_id) {
        const active=(await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
          WHERE drawing_document_id=$1 AND released_at IS NULL LIMIT 1`,[draft.candidate_drawing_id])).rows[0];
        if (active) throw conflict("Close the topo editor before cancelling the replacement");
      }
      await client.query(`UPDATE rockdev.photo_upload_intents SET state='CANCELLED'
        WHERE replacement_id=$1 AND state='PENDING'`,[replacementId]);
      if (draft.candidate_photo_id) {
        await client.query(`UPDATE rockdev.protected_photos SET publication_state='CANCELLED_REPLACEMENT'
          WHERE id=$1 AND publication_state='PENDING_REPLACEMENT'`,[draft.candidate_photo_id]);
        await client.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),
          archived_by=$2,archive_reason='Cancelled photo replacement'
          WHERE id=(SELECT submission_id FROM rockdev.protected_photos WHERE id=$1)
            AND archived_at IS NULL`,[draft.candidate_photo_id,actorId]);
      }
      const changed=(await client.query<DraftRow>(`UPDATE rockdev.photo_replacements
        SET state='CANCELLED',cancelled_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING *`,[replacementId])).rows[0]!;
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.cancelled','photo.replacement',$2,$3::jsonb)`,
      [actorId,replacementId,JSON.stringify({candidatePhotoId:draft.candidate_photo_id})]);
      await client.query("COMMIT");return this.present(changed);
    } catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async evidence(replacementInput: string, input: unknown) {
    const replacementId=UuidSchema.parse(replacementInput);
    const request=z.object({ requestId: UuidSchema, requestSha256: z.string().regex(/^[a-f0-9]{64}$/u) })
      .strict().parse(input);
    const client=await this.pool.connect();
    try { await client.query("BEGIN");
      const draft=(await client.query<DraftRow & { catalog_request_sha256: string | null }>(`
        SELECT * FROM rockdev.photo_replacements WHERE id=$1 FOR SHARE`,[replacementId])).rows[0];
      if (!draft || draft.state!=="PUBLISHING" || !draft.candidate_photo_id || !draft.candidate_drawing_id ||
        draft.catalog_request_sha256!==request.requestSha256) throw conflict(
        "Replacement publication request is unavailable");
      const source=SnapshotSchema.parse(draft.source_snapshot);
      if (!source.managedLink || !source.drawingDocumentId || source.lines.length<1)
        throw conflict("RockDB replacement requires a linked source topo");
      if (digest(await this.snapshot(client,draft.source_photo_id,source.drawingBase!==undefined))!==draft.source_snapshot_sha256)
        throw conflict("Source photo or problems changed after replacement started");
      const candidate=(await client.query<{ blob_id: string; object_key: string; sha256: string;
        byte_size: string; mime_type: string; width: number; height: number;
        canonical_pixel_sha256: string; pixel_decoder_sha256: string; upload_intent_id: string;
        publication_state: string }>(`
        SELECT photo.blob_id,blob.object_key,blob.sha256,blob.byte_size::text,blob.mime_type,
          blob.width,blob.height,photo.canonical_pixel_sha256,photo.pixel_decoder_sha256,
          submission.upload_intent_id,photo.publication_state
        FROM rockdev.protected_photos photo
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
        WHERE photo.id=$1 FOR SHARE OF photo,blob`,[draft.candidate_photo_id])).rows[0];
      if (!candidate || candidate.publication_state!=="PENDING_REPLACEMENT" ||
        !candidate.upload_intent_id) throw conflict("Verified replacement photo is unavailable");
      const revision=(await client.query<{ id: string; revision_number: string; recording_prefix_sha256: string;
        snapshot_sha256: string; active_line_mapping: unknown; rendered_object_key: string;
        rendered_png_sha256: string; rendered_png_byte_size: string; verification_result: unknown;
        verified_at: Date }>(`
        SELECT revision.id,revision.revision_number::text,revision.recording_prefix_sha256,
          revision.snapshot_sha256,revision.active_line_mapping,revision.rendered_object_key,
          revision.rendered_png_sha256,revision.rendered_png_byte_size::text,
          revision.verification_result,revision.verified_at
        FROM rockdev.drawing_documents document
        JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
        WHERE document.id=$1 AND revision.verified FOR SHARE OF revision`,
      [draft.candidate_drawing_id])).rows[0];
      if (!revision) throw conflict("Replacement drawing needs a verified revision");
      const activeLease=(await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
        WHERE drawing_document_id=ANY($1::uuid[]) AND released_at IS NULL LIMIT 1`,
      [[draft.candidate_drawing_id,source.drawingDocumentId].filter(Boolean)])).rows[0];
      if (activeLease) throw conflict("All topo editors must close before confirmation");
      const mapping=z.array(DrawingRevisionActiveLineSchema).max(500).parse(revision.active_line_mapping);
      const pixelCounts=z.object({ activeLinePixelCounts: z.record(UuidSchema,z.number().int().nonnegative().safe()) })
        .passthrough().parse(revision.verification_result).activeLinePixelCounts;
      const versions=(await client.query<{ source_line_id: string; candidate_line_id: string;
        stable_code: string; semantic_layer_id: string; drawpile_layer_id: string | null;
        problem_name: string | null; grade_system: string | null; grade_value: string | null;
        description: string | null; metadata_revision: string }>(`
        SELECT version.source_line_id,version.candidate_line_id,line.stable_code,
          line.semantic_layer_id,line.drawpile_layer_id::text,line.problem_name,
          line.grade_system,line.grade_value,line.description,line.metadata_revision::text
        FROM rockdev.photo_replacement_line_versions version
        JOIN rockdev.topo_lines line ON line.id=version.candidate_line_id
        WHERE version.replacement_id=$1 AND line.drawing_document_id=$2
          AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL ORDER BY line.stable_code
        FOR SHARE OF line`,[replacementId,draft.candidate_drawing_id])).rows;
      if (versions.length!==source.lines.length || mapping.length!==versions.length)
        throw conflict("Replacement revision does not contain every carried problem");
      const candidateCharacteristics=(await client.query<{ topo_line_id: string; key: string;
        value_schema_version: number; payload: unknown }>(`
        SELECT characteristic.topo_line_id,characteristic.key::text,
          characteristic.value_schema_version,characteristic.payload
        FROM rockdev.media_characteristics characteristic
        WHERE characteristic.topo_line_id=ANY($1::uuid[]) AND characteristic.status='ACTIVE'
        ORDER BY characteristic.topo_line_id,characteristic.key FOR SHARE`,
      [versions.map((version)=>version.candidate_line_id)])).rows;
      const problems=versions.map((version) => {
        const original=source.lines.find((line)=>line.id===version.source_line_id);
        const drawn=mapping.find((line)=>line.problemId===version.candidate_line_id);
        const painted=pixelCounts[version.candidate_line_id] ?? 0;
        if (!original || !original.catalogEntityId || !original.catalogVersion ||
          original.stableCode!==version.stable_code || !version.drawpile_layer_id ||
          original.problemName!==version.problem_name || original.gradeSystem!==version.grade_system ||
          original.gradeValue!==version.grade_value || original.description!==version.description ||
          !drawn || drawn.stableCode!==version.stable_code ||
          drawn.semanticLayerId!==version.semantic_layer_id ||
          drawn.drawpileLayerId!==version.drawpile_layer_id ||
          drawn.metadataRevision!==Number(version.metadata_revision) || painted<1 ||
          canonicalJson(original.characteristics.map((item)=>({key:item.key,
            valueSchemaVersion:item.valueSchemaVersion,value:item.value})))!==
          canonicalJson(candidateCharacteristics.filter((item)=>item.topo_line_id===version.candidate_line_id)
            .map((item)=>({key:item.key,valueSchemaVersion:item.value_schema_version,value:item.payload}))))
          throw conflict("Every carried problem needs unchanged metadata and a verified nonempty line");
        return { sourceProblemId:original.id,candidateProblemId:version.candidate_line_id,
          stableCode:original.stableCode,semanticLayerId:version.semantic_layer_id,
          drawpileLayerId:version.drawpile_layer_id,catalogEntityId:original.catalogEntityId,
          expectedCatalogVersion:original.catalogVersion,problemName:original.problemName,
          grade:original.gradeSystem && original.gradeValue
            ? {system:original.gradeSystem,value:original.gradeValue}:null,
          description:original.description,
          characteristics:original.characteristics.map((value)=>({key:value.key,
            valueSchemaVersion:value.valueSchemaVersion,resolution:"DIRECT" as const,value:value.value})),
          verifiedPixelCount:painted };
      });
      const now=new Date(),body={schemaVersion:1 as const,
        contract:"topomare.rockdev.photo-replacement-evidence.v1" as const,
        requestId:request.requestId,replacementId,requestSha256:request.requestSha256,
        sourceSnapshotSha256:draft.source_snapshot_sha256,sourcePhotoId:draft.source_photo_id,
        candidatePhotoId:draft.candidate_photo_id,
        sourceDrawingDocumentId:source.drawingDocumentId,candidateDrawingDocumentId:draft.candidate_drawing_id,
        photo:{kind:"ROCKDEV_PHOTO" as const,protectedPhotoId:draft.candidate_photo_id,
          blobId:candidate.blob_id,sourceLocator:{kind:"DIRECT_PROTECTED_UPLOAD" as const,
            uploadId:candidate.upload_intent_id},objectKey:candidate.object_key,sha256:candidate.sha256,
          byteSize:Number(candidate.byte_size),mimeType:candidate.mime_type,width:candidate.width,
          height:candidate.height,canonicalPixelSha256:candidate.canonical_pixel_sha256,
          pixelDecoderSha256:candidate.pixel_decoder_sha256},
        render:{drawingRevisionId:revision.id,revisionNumber:Number(revision.revision_number),
          verifiedAt:revision.verified_at.toISOString(),source:{kind:"DRAWPILE_REVISION_PNG" as const,
            drawingDocumentId:draft.candidate_drawing_id,drawingRevisionId:revision.id,
            revisionNumber:Number(revision.revision_number),objectKey:revision.rendered_object_key,
            sha256:revision.rendered_png_sha256,byteSize:Number(revision.rendered_png_byte_size),
            mimeType:"image/png" as const,recordingPrefixSha256:revision.recording_prefix_sha256,
            snapshotSha256:revision.snapshot_sha256,lineMappingSha256:digest(mapping)}},problems,
        generatedAt:now.toISOString(),expiresAt:new Date(now.getTime()+60_000).toISOString()};
      await client.query("COMMIT");
      return {...body,evidenceSha256:digest(body)};
    } catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async confirm(actorInput:string,replacementInput:string,credential:RockdbRequestCredential) {
    const actorId=UuidSchema.parse(actorInput),replacementId=UuidSchema.parse(replacementInput);
    await this.requireEditor(actorId);
    if(this.photos.climbing)await this.read(actorId,replacementId);
    const reserved=await this.reserveConfirmation(actorId,replacementId);
    if(reserved.state==="COMPLETED")return this.read(actorId,replacementId);
    if(reserved.state==="CATALOG_PUBLISHED")return this.finalize(actorId,replacementId);
    if(reserved.request){
      if(!this.catalog?.replacePhoto)throw new RockdevPhotoPolicyError("media_gateway_unavailable",
        "RockDB replacement boundary is unavailable");
      const receipt=await this.catalog.replacePhoto(reserved.request,credential);
      const requestSha=digest(reserved.request);
      if(receipt.linkId!==reserved.request.linkId||receipt.replacementId!==replacementId||
        receipt.requestSha256!==requestSha||receipt.sourcePhotoId!==reserved.request.sourcePhotoId||
        receipt.candidatePhotoId!==reserved.request.candidatePhotoId||
        receipt.candidateDrawingDocumentId!==reserved.request.candidateDrawingDocumentId||
        receipt.drawingRevisionId!==reserved.request.drawingRevisionId||
        receipt.topoVersion!==reserved.request.expectedTopoVersion+1)
        throw conflict("RockDB replacement receipt differs from the frozen request");
      await this.storeReceipt(actorId,replacementId,receipt);
    }
    return this.finalize(actorId,replacementId);
  }

  private async reserveConfirmation(actorId:string,replacementId:string):Promise<{
    state:string;request?:z.infer<typeof CatalogPhotoReplacementRequestSchema> }> {
    const first=(await this.pool.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
      WHERE id=$1 AND actor_user_id=$2`,[replacementId,actorId])).rows[0];
    if(!first)throw conflict("Photo replacement was not found");
    if(first.state==="COMPLETED")return {state:"COMPLETED"};
    const client=await this.pool.connect();
    try{await client.query("BEGIN");
      const current=await this.snapshot(client,first.source_photo_id,SnapshotSchema.parse(first.source_snapshot));
      const draft=(await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE id=$1 AND actor_user_id=$2 FOR UPDATE`,[replacementId,actorId])).rows[0];
      if(!draft||draft.source_snapshot_sha256!==digest(current))throw conflict(
        "Source photo or problems changed; start a new replacement");
      if(draft.state==="COMPLETED"){await client.query("COMMIT");return {state:"COMPLETED"};}
      if(draft.state==="CATALOG_PUBLISHED"){await client.query("COMMIT");return {state:"CATALOG_PUBLISHED"};}
      if(draft.state==="PUBLISHING"){
        const request=!this.photos.climbing&&draft.catalog_request?CatalogPhotoReplacementRequestSchema.parse(draft.catalog_request):undefined;
        await client.query("COMMIT");return {state:"PUBLISHING",...(request?{request}:{})};
      }
      if(draft.state!=="REDRAWING"||!draft.candidate_photo_id||!draft.candidate_drawing_id)
        throw conflict("Upload and prepare the replacement drawing before confirmation");
      const photo=(await client.query<{publication_state:string}>(`
        SELECT publication_state FROM rockdev.protected_photos WHERE id=$1 FOR UPDATE`,
      [draft.candidate_photo_id])).rows[0];
      if(photo?.publication_state!=="PENDING_REPLACEMENT")throw conflict(
        "Replacement photo is no longer pending");
      const drawing=(await client.query<{state:string;revision_id:string|null;
        active_line_mapping:unknown|null;verification_result:unknown|null}>(`
        SELECT document.state::text,revision.id revision_id,revision.active_line_mapping,
          revision.verification_result FROM rockdev.drawing_documents document
        LEFT JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
        WHERE document.id=$1 AND document.photo_id=$2 FOR UPDATE OF document`,
      [draft.candidate_drawing_id,draft.candidate_photo_id])).rows[0];
      if(!drawing||drawing.state!=="ACTIVE")throw conflict("Replacement drawing is still being prepared");
      const activeLease=(await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
        WHERE drawing_document_id=ANY($1::uuid[]) AND released_at IS NULL LIMIT 1`,
      [[draft.candidate_drawing_id,current.drawingDocumentId].filter(Boolean)])).rows[0];
      if(activeLease)throw conflict("Close every topo editor before confirming the replacement");
      const lineVersions=(await client.query<{source_line_id:string;candidate_line_id:string;
        stable_code:string;problem_name:string|null;grade_system:string|null;
        grade_value:string|null;description:string|null;metadata_revision:string;
        semantic_layer_id:string;drawpile_layer_id:string|null}>(`
        SELECT version.source_line_id,version.candidate_line_id,version.stable_code,
          line.problem_name,line.grade_system,line.grade_value,line.description,
          line.metadata_revision::text,line.semantic_layer_id,line.drawpile_layer_id::text
        FROM rockdev.photo_replacement_line_versions version
        JOIN rockdev.topo_lines line ON line.id=version.candidate_line_id
        WHERE version.replacement_id=$1 AND line.drawing_document_id=$2
          AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL
        ORDER BY version.stable_code FOR SHARE OF line`,
      [replacementId,draft.candidate_drawing_id])).rows;
      const source=SnapshotSchema.parse(draft.source_snapshot);
      if(lineVersions.length!==source.lines.length)throw conflict(
        "Replacement drawing is missing a carried problem");
      const activeLines=(await client.query<{id:string}>(`
        SELECT id FROM rockdev.topo_lines WHERE drawing_document_id=$1
          AND state='ACTIVE' AND archived_at IS NULL AND climbing_archived_at IS NULL ORDER BY id FOR SHARE`,
      [draft.candidate_drawing_id])).rows.map((row)=>row.id);
      if(canonicalJson(activeLines)!==canonicalJson(lineVersions.map((line)=>line.candidate_line_id).sort()))
        throw conflict("Replacement drawing contains an unexpected active problem");
      const candidateCharacteristics=(await client.query<{topo_line_id:string;key:string;
        value_schema_version:number;payload:unknown}>(`
        SELECT topo_line_id,key::text,value_schema_version,payload
        FROM rockdev.media_characteristics
        WHERE topo_line_id=ANY($1::uuid[]) AND status='ACTIVE'
        ORDER BY topo_line_id,key`,[activeLines])).rows;
      for(const line of lineVersions){
        const original=source.lines.find((item)=>item.id===line.source_line_id);
        if(!original||canonicalJson(original.characteristics)!==canonicalJson(
          candidateCharacteristics.filter((item)=>item.topo_line_id===line.candidate_line_id)
            .map((item)=>({key:item.key,valueSchemaVersion:item.value_schema_version,value:item.payload}))))
          throw conflict("Carried problem characteristics changed before confirmation");
      }
      if(source.lines.length>0){
        if(!drawing.revision_id)throw conflict("Replacement needs a verified drawing revision");
        const mapping=z.array(DrawingRevisionActiveLineSchema).max(500).parse(drawing.active_line_mapping);
        const counts=z.object({activeLinePixelCounts:z.record(UuidSchema,
          z.number().int().nonnegative().safe())}).passthrough()
          .parse(drawing.verification_result).activeLinePixelCounts;
        if(mapping.length!==lineVersions.length)throw conflict("Verified drawing omits a carried problem");
        for(const line of lineVersions){
          const original=source.lines.find((item)=>item.id===line.source_line_id);
          const painted=mapping.find((item)=>item.problemId===line.candidate_line_id);
          if(!original||original.stableCode!==line.stable_code||
            original.problemName!==line.problem_name||original.gradeSystem!==line.grade_system||
            original.gradeValue!==line.grade_value||original.description!==line.description||
            !line.drawpile_layer_id||!painted||painted.stableCode!==line.stable_code||
            painted.semanticLayerId!==line.semantic_layer_id||
            painted.drawpileLayerId!==line.drawpile_layer_id||
            painted.metadataRevision!==Number(line.metadata_revision)||
            (counts[line.candidate_line_id]??0)<1)throw conflict(
            "Every carried problem needs unchanged metadata and a verified nonempty line");
        }
      }
      const request=this.linked(source)&&source.managedLink&&source.drawingDocumentId&&drawing.revision_id
        ?CatalogPhotoReplacementRequestSchema.parse({schemaVersion:1,
          contract:"topomare.rockdb.photo-replacement.v1",replacementId,
          linkId:source.managedLink.catalogLinkId,idempotencyKey:replacementId,
          sourcePhotoId:draft.source_photo_id,candidatePhotoId:draft.candidate_photo_id,
          sourceDrawingDocumentId:source.drawingDocumentId,
          candidateDrawingDocumentId:draft.candidate_drawing_id,
          sourceSnapshotSha256:draft.source_snapshot_sha256,
          expectedTopoVersion:source.managedLink.topoVersion,
          drawingRevisionId:drawing.revision_id}) : undefined;
      if(this.linked(source)&&!request)throw conflict("Linked RockDB topo needs a verified drawing revision");
      if(this.linked(source)&&source.managedLink){
        const changed=await client.query(`UPDATE rockdev.managed_catalog_links
          SET state='REPLACING' WHERE id=$1 AND state='ACTIVE'`,[source.managedLink.id]);
        if(changed.rowCount!==1)throw conflict("RockDB link changed before replacement confirmation");
      }
      await client.query(`UPDATE rockdev.photo_replacements SET state='PUBLISHING',
        catalog_request=$2::jsonb,catalog_request_sha256=$3,updated_at=clock_timestamp()
        WHERE id=$1`,[replacementId,request?canonicalJson(request):null,request?digest(request):null]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.confirmation_started','photo.replacement',$2,$3::jsonb)`,
      [actorId,replacementId,JSON.stringify({candidatePhotoId:draft.candidate_photo_id,
        drawingRevisionId:drawing.revision_id,catalogLinked:!!request})]);
      await client.query("COMMIT");return {state:"PUBLISHING",...(request?{request}:{})};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async storeReceipt(actorId:string,replacementId:string,input:unknown){
    const receipt=CatalogPhotoReplacementReceiptSchema.parse(input),client=await this.pool.connect();
    try{await client.query("BEGIN");
      const draft=(await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE id=$1 AND actor_user_id=$2 FOR UPDATE`,[replacementId,actorId])).rows[0];
      if(!draft)throw conflict("Photo replacement was not found");
      if(draft.state==="CATALOG_PUBLISHED"||draft.state==="COMPLETED"){
        const prior=CatalogPhotoReplacementReceiptSchema.parse(draft.catalog_receipt);
        if(digest({...prior,replayed:false})!==digest({...receipt,replayed:false}))
          throw conflict("RockDB receipt changed during retry");
        await client.query("COMMIT");return;
      }
      const request=CatalogPhotoReplacementRequestSchema.parse(draft.catalog_request);
      const source=SnapshotSchema.parse(draft.source_snapshot);
      if(draft.state!=="PUBLISHING"||receipt.requestSha256!==draft.catalog_request_sha256||
        receipt.replacementId!==replacementId||receipt.linkId!==request.linkId||
        receipt.problems.length!==source.lines.length||source.lines.some((line)=>{
          const mapped=receipt.problems.find((item)=>item.sourceProblemId===line.id);
          return !mapped||mapped.stableCode!==line.stableCode||mapped.catalogEntityId!==line.catalogEntityId;
        }))throw conflict("RockDB receipt does not match the frozen replacement");
      await client.query(`UPDATE rockdev.photo_replacements SET state='CATALOG_PUBLISHED',
        catalog_receipt=$2::jsonb,updated_at=clock_timestamp() WHERE id=$1`,
      [replacementId,canonicalJson(receipt)]);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async finalize(actorId:string,replacementId:string){
    const first=(await this.pool.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
      WHERE id=$1 AND actor_user_id=$2`,[replacementId,actorId])).rows[0];
    if(!first)throw conflict("Photo replacement was not found");
    if(first.state==="COMPLETED")return this.read(actorId,replacementId);
    const ownerPlace=this.photos.climbing?await this.photos.climbing.photo(actorId,first.source_photo_id,true):null;
    const client=await this.pool.connect();
    try{await client.query("BEGIN");
      const current=await this.snapshot(client,first.source_photo_id,SnapshotSchema.parse(first.source_snapshot));
      const draft=(await client.query<DraftRow>(`SELECT * FROM rockdev.photo_replacements
        WHERE id=$1 AND actor_user_id=$2 FOR UPDATE`,[replacementId,actorId])).rows[0];
      if(!draft||!draft.candidate_photo_id||!draft.candidate_drawing_id||
        draft.source_snapshot_sha256!==digest(current))throw conflict(
        "Source photo changed before replacement finalization");
      if(draft.state==="COMPLETED"){await client.query("COMMIT");return this.read(actorId,replacementId);}
      const source=SnapshotSchema.parse(draft.source_snapshot);
      const receipt=this.linked(source)?CatalogPhotoReplacementReceiptSchema.parse(draft.catalog_receipt):null;
      if(this.linked(source)&&draft.state!=="CATALOG_PUBLISHED")throw conflict(
        "RockDB publication must finish before switching photos");
      if(!this.linked(source)&&!["PUBLISHING","CATALOG_PUBLISHED"].includes(draft.state))throw conflict(
        "Replacement is not ready for local finalization");
      await client.query(`UPDATE rockdev.photo_replacements SET state='COMPLETED',
        climbing_place_id=$2,completed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1`,[replacementId,ownerPlace?.id??null]);
      // Activate the verified replacement before retiring its source. Stage
      // evaluation must never observe a photo-less boulder during this swap.
      await client.query(`UPDATE rockdev.protected_photos SET publication_state='ACTIVE'
        WHERE id=$1 AND publication_state='PENDING_REPLACEMENT'`,[draft.candidate_photo_id]);
      await client.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),
        archived_by=$2,archive_reason='Replaced by verified photo'
        WHERE id=(SELECT submission_id FROM rockdev.protected_photos WHERE id=$1)
          AND archived_at IS NULL`,[draft.source_photo_id,actorId]);
      if(source.drawingDocumentId){
        await client.query(`UPDATE rockdev.topo_lines SET archived_at=clock_timestamp(),archived_by=$2,
          archive_reason='Photo replaced',lifecycle_revision=lifecycle_revision+1
          WHERE drawing_document_id=$1 AND state='ACTIVE' AND archived_at IS NULL`,
        [source.drawingDocumentId,actorId]);
        await client.query(`UPDATE rockdev.drawing_documents SET pre_archive_state=state,
          state='ARCHIVED',archived_at=clock_timestamp(),archived_by=$2,
          archive_reason='Photo replaced',lifecycle_revision=lifecycle_revision+1
          WHERE id=$1 AND state<>'ARCHIVED'`,[source.drawingDocumentId,actorId]);
      }
      if(source.managedLink&&receipt){
        await client.query(`UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),
          attempts=attempts+1,last_error='superseded by photo replacement'
          WHERE topic='catalog.managed_revision' AND aggregate_id=$1 AND delivered_at IS NULL`,
        [source.managedLink.id]);
        await client.query(`UPDATE rockdev.managed_catalog_links SET state='ACTIVE',
          drawing_document_id=$2,catalog_topo_version=$3 WHERE id=$1 AND state='REPLACING'`,
        [source.managedLink.id,draft.candidate_drawing_id,receipt.topoVersion]);
        const versions=(await client.query<{source_line_id:string;candidate_line_id:string;
          metadata_revision:string}>(`SELECT version.source_line_id,version.candidate_line_id,
          line.metadata_revision::text FROM rockdev.photo_replacement_line_versions version
          JOIN rockdev.topo_lines line ON line.id=version.candidate_line_id
          WHERE version.replacement_id=$1`,[replacementId])).rows;
        for(const version of versions)await client.query(`UPDATE rockdev.managed_catalog_problem_mappings
          SET topo_line_id=$3,last_metadata_revision=$4 WHERE managed_link_id=$1 AND topo_line_id=$2`,
        [source.managedLink.id,version.source_line_id,version.candidate_line_id,
          version.metadata_revision]);
      }
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.photo.replacement.completed','photo.replacement',$2,$3::jsonb)`,
      [actorId,replacementId,JSON.stringify({sourcePhotoId:draft.source_photo_id,
        candidatePhotoId:draft.candidate_photo_id,catalogReceipt:!!receipt})]);
      await client.query("COMMIT");return this.read(actorId,replacementId);
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private present(row: DraftRow) {
    const snapshot = SnapshotSchema.parse(row.source_snapshot);
    return { schemaVersion: 1 as const, replacementId: row.id, sourcePhotoId: row.source_photo_id,
      state: row.state, candidatePhotoId: row.candidate_photo_id, candidateDrawingId: row.candidate_drawing_id,
      activeProblemCount: snapshot.lines.length, requiresCatalogPublication: this.linked(snapshot),
      problems: snapshot.lines.map((line) => ({ sourceProblemId: line.id, stableCode: line.stableCode,
        problemName: line.problemName ?? `Problem ${line.stableCode}` })) };
  }
}

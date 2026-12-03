import {createHash} from 'node:crypto';
import {RockdevOfflineMarkupV1Schema,ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS} from '@topomare/rockdev-contracts';
import {RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {DatabasePool} from '../database.js';
import {hasVisibleTopoInk} from './catalog-topo-presentation.js';

const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const uuid=z.string().uuid().regex(/^[0-9a-f-]+$/u);
const cutSchema=z.object({climb:RecordIdSchema,revision:uuid,png:hash,background:hash}).strict();
const requestSchema=z.object({publications:z.array(cutSchema).min(1).max(4)}).strict();
const identitySchema=z.object({line:uuid,semanticLayer:uuid,operation:uuid,recording:hash,
  layerPixels:z.number().int().positive().safe()}).strict();
const recordingLimit=ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS*26+128;
const markupLimit=128*1024;
const verificationLimit=1024*1024;

// Keep at most two rows per requested cut, including rows whose evidence is too large
// to return. A second attribution makes the result ambiguous even if one is unreadable.
export const currentNativeEvidenceQuery=`WITH cuts AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) cut(climb text,revision uuid,png text,background text)
)
SELECT cut.climb,cut.revision,cut.png,cut.background,evidence.*
FROM cuts cut CROSS JOIN LATERAL (
  SELECT line.id AS line,line.semantic_layer_id AS "semanticLayer",contribution.journal_operation_id AS operation,
    tape.sha256 AS recording,tape.byte_size::integer AS "byteSize",
    revision.verification_result#>ARRAY['activeLinePixelCounts',line.id::text] AS "layerPixels",
    CASE WHEN tape.byte_size BETWEEN 1 AND $2 THEN tape.bytes END AS bytes,
    CASE WHEN octet_length(material.markup::text)<=$3 THEN material.markup END AS markup,
    CASE WHEN octet_length(revision.verification_result::text)<=$4 THEN revision.verification_result END AS proof
  FROM rockdev.drawing_revisions revision
  JOIN rockdev.drawing_documents drawing ON drawing.id=revision.drawing_document_id
  JOIN rockdev.protected_photos photo ON photo.id=drawing.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
  JOIN rockdev.media_blobs background ON background.id=photo.blob_id
  JOIN rockdev.topo_lines line ON line.drawing_document_id=drawing.id AND line.canonical_problem_id=cut.climb
  JOIN LATERAL jsonb_array_elements(revision.active_line_mapping) mapping
    ON mapping->>'problemId'=line.id::text AND mapping->>'semanticLayerId'=line.semantic_layer_id::text
  JOIN rockdev.topo_line_contributions contribution ON contribution.line_id=line.id
    AND contribution.journal_operation_id=line.mutation_id AND contribution.source_import
    AND contribution.state='APPLIED' AND contribution.applied_at<=revision.verified_at
  JOIN rockdev.offline_markup_recordings_v9 tape ON tape.contribution_id=coalesce(contribution.source_reset_replay_of,contribution.id)
    AND tape.operation_id=contribution.journal_operation_id AND tape.line_id=line.id AND tape.photo_id=photo.id
    AND tape.actor_user_id=contribution.actor_user_id AND tape.sha256=contribution.recording_sha256
  JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=tape.batch_id
    AND batch.actor_user_id=tape.actor_user_id AND batch.payload->>'source'='SOURCE_TOPO_IMPORT'
  JOIN LATERAL (SELECT m.markup FROM rockdev.source_topo_import_lines m WHERE m.operation_id=tape.operation_id
      AND m.batch_id=tape.batch_id AND m.line_id=line.id AND m.contribution_id=contribution.id
    UNION ALL SELECT m.markup FROM rockdev.source_topo_restyle_lines m WHERE m.operation_id=tape.operation_id
      AND m.batch_id=tape.batch_id AND m.candidate_line_id=line.id AND m.contribution_id=contribution.id) material ON true
  JOIN LATERAL jsonb_array_elements(batch.payload->'operations') command
    ON command->>'operationId'=tape.operation_id::text AND command->>'kind'='TOPO_MARKUP'
    AND command#>>'{photo,referenceKind}'='PHOTO' AND command#>>'{photo,photoId}'=photo.id::text
    AND command->'markup'=material.markup
  WHERE revision.id=cut.revision AND revision.verified AND revision.rendered_png_sha256=cut.png
    AND revision.verification_result#>>'{background,blobSha256}'=cut.background AND background.sha256=cut.background
    AND revision.verification_result->'exactPrefixVerified'='true'::jsonb
    AND revision.verification_result->'activeLineMappingVerified'='true'::jsonb
    AND drawing.archived_at IS NULL AND drawing.state<>'ARCHIVED' AND line.archived_at IS NULL AND line.state='ACTIVE'
    AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE' AND submission.archived_at IS NULL AND background.purged_at IS NULL
    AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos published WHERE published.photo_id=photo.id)
    AND EXISTS(SELECT 1 FROM rockdev.presented_drawing_revisions shown
      WHERE shown.drawing_document_id=drawing.id AND shown.revision_id=revision.id)
    AND NOT EXISTS(SELECT 1 FROM rockdev.presented_drawing_revisions shown
      WHERE shown.drawing_document_id=drawing.id AND shown.revision_id<>revision.id)
    AND NOT EXISTS(SELECT 1 FROM rockdev.topo_lines other
      WHERE other.drawing_document_id=drawing.id AND other.canonical_problem_id=cut.climb AND other.id<>line.id
        AND revision.active_line_mapping @> jsonb_build_array(jsonb_build_object('problemId',other.id::text)))
  LIMIT 2
) evidence`;

type Cut=z.infer<typeof cutSchema>;
type Row=Cut&z.infer<typeof identitySchema>&{byteSize:number;bytes:Buffer|null;markup:unknown;proof:unknown};

function cutKey(cut:Cut){return JSON.stringify([cut.climb,cut.revision,cut.png,cut.background]);}

function recording(row:Row){
  const {line,semanticLayer,operation,recording,layerPixels,climb,revision,png,background,byteSize,bytes}=row;
  const identity=identitySchema.safeParse({line,semanticLayer,operation,recording,layerPixels});
  const markup=RockdevOfflineMarkupV1Schema.safeParse(row.markup);
  if(!identity.success||!markup.success||markup.data.image.sha256!==background||
      !hasVisibleTopoInk(row.proof)||!(row.proof as {activeLineIds:string[]}).activeLineIds.includes(line)||
      !Buffer.isBuffer(bytes)||bytes.length!==byteSize||bytes.length<1||bytes.length>recordingLimit||
      createHash('sha256').update(bytes).digest('hex')!==recording)return;
  return {climb,revision,png,background,...identity.data,bytes:bytes.toString('base64'),markup:markup.data};
}

/** Source ink for exact published cuts, available only through the machine provider. */
export function registerClimbingNativeEvidence(server:FastifyInstance,pool:DatabasePool,path:string,
  authenticate:(request:FastifyRequest)=>Promise<void>){
  let active=0;
  server.post(path,{onRequest:authenticate,bodyLimit:8192},async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    const body=requestSchema.safeParse(request.body);
    if(!body.success)return reply.code(400).send({error:'invalid_native_cuts'});
    const cuts=body.data.publications,keys=cuts.map(cutKey);
    if(new Set(cuts.map(cut=>JSON.stringify([cut.climb,cut.revision]))).size!==cuts.length)
      return reply.code(400).send({error:'duplicate_native_cut'});
    if(active>=2)return reply.header('retry-after','1').code(429).send({error:'native_evidence_busy'});
    active++;
    try{
      const db=await pool.connect();
      let rows:Row[];
      try{
        await db.query('BEGIN READ ONLY');
        await db.query('SET LOCAL statement_timeout=10000');
        rows=(await db.query<Row>(currentNativeEvidenceQuery,[JSON.stringify(cuts),recordingLimit,markupLimit,verificationLimit])).rows;
        await db.query('COMMIT');
      }catch(error){await db.query('ROLLBACK').catch(()=>undefined);throw error;}
      finally{db.release();}
      const evidence=new Map<string,Row>();
      for(const row of rows){
        const key=cutKey(row);
        if(!keys.includes(key)||evidence.has(key))return reply.code(409).send({error:'ambiguous_native_evidence'});
        evidence.set(key,row);
      }
      if(evidence.size!==keys.length)return reply.code(404).send({error:'native_evidence_unavailable'});
      const recordings=keys.map(key=>recording(evidence.get(key)!));
      if(recordings.some(value=>!value))return reply.code(409).send({error:'invalid_native_evidence'});
      return reply.send({schemaVersion:1,recordings});
    }finally{active--;}
  });
}

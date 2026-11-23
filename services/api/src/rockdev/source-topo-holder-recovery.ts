import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {sourceMarkup} from './source-topo-importer.js';

const uuid=z.string().uuid();
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const point=z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).strict();
const trace=z.array(point).min(2).max(1024);
const line=z.object({sourceSubjectId:uuid,canonicalClimbId:uuid,mediaOwnerId:uuid,
  label:z.string().min(1).max(100),points:trace,strokes:z.array(trace).min(1).max(64)}).strict();
export const SourceTopoRecoveryScope=z.object({sourceId:uuid,documentId:uuid,sectorId:uuid,
  photos:z.array(z.object({inbox:z.string().regex(/^-[1-9][0-9]{0,9}$/u),sha256:hash,priorImportId:uuid,
    priorHolder:uuid,receiptKey:z.string().regex(/^canonical-photo-v3:[a-f0-9]{32}$/u)}).strict()).length(2),
}).strict().refine(s=>s.photos[0]!.sha256!==s.photos[1]!.sha256&&s.photos[0]!.inbox!==s.photos[1]!.inbox&&
  s.photos.every(p=>p.priorHolder!==s.sectorId&&p.priorImportId===derivedUuid(`rocksuite:source-view:${p.sha256}:${s.sectorId}`)),
  'Recovery requires two distinct canonical sector imports with displaced holders');

type Photo={sequence:string;width:number;height:number;lines:unknown;old_audit:string;old_failure:string;byte_size:string};

function derivedUuid(seed:string){
  const digest=createHash('sha256').update(seed).digest();
  digest[6]=(digest[6]!&15)|64;
  digest[8]=(digest[8]!&63)|128;
  const x=digest.toString('hex',0,16);
  return [x.slice(0,8),x.slice(8,12),x.slice(12,16),x.slice(16,20),x.slice(20,32)].join('-');
}
function requireProof(ok:unknown,message:string):asserts ok{
  if(!ok)throw Error(message);
}

/** Prepare fresh work on the currently verified sector. The normal source-topo importer
 * owns all photo upload, line creation, ink recording, native verification and publication. */
export async function recoverSourceTopoHolders(client:Pick<PoolClient,'query'>,raw:unknown,reviewed?:string){
  const scope=SourceTopoRecoveryScope.parse(raw);
  await client.query(reviewed?'BEGIN':'BEGIN READ ONLY');
  try{
    await client.query("SET LOCAL statement_timeout='1500ms'");
    await client.query("SET LOCAL lock_timeout='500ms'");
    const ready=await client.query(`SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured AND ready
      AND refreshed_at>clock_timestamp()-interval '60 seconds'`);
    requireProof(ready.rowCount===1,'Canonical cache is not current');
    const holder=await client.query(`SELECT 1 FROM rockdev.climbing_media_bindings b JOIN rockdev.climbing_cache c ON c.id=b.canonical_id
      WHERE b.id=$1::uuid AND b.canonical_id=$1::uuid::text AND c.available AND c.record->>'kind'='SECTOR'
        AND c.record->>'stage'<>'ARCHIVED'`,[scope.sectorId]);
    requireProof(holder.rowCount===1,'Exact sector media binding is unavailable');

    const photos=[];
    for(const requested of [...scope.photos].sort((a,b)=>a.sha256.localeCompare(b.sha256))){
      if(reviewed)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rocksuite:source-view:${requested.sha256}`]);
      const row=(await client.query<Photo>(`SELECT i.sequence::text,i.width,i.height,i.lines,
          octet_length(i.image_bytes)::text byte_size,proof.id::text old_audit,old.failure_code old_failure
        FROM rockdev.source_topo_inbox i
        JOIN rockdev.canonical_topo_receipts r ON r.sequence=i.sequence AND r.key=$5 AND r.asset_sha256=i.image_sha256
        JOIN rockdev.source_topo_imports old ON old.id=$6 AND old.source_id=i.source_id::text
          AND old.image_sha256=i.image_sha256 AND old.boulder_id=$7
        JOIN LATERAL (SELECT a.id,a.detail FROM rockdev.audit_events a WHERE a.target_type='source_topo_import'
          AND a.target_id=old.id::text AND a.action='source_topo_import.superseded'
          AND a.detail->>'reason'='old_generation_superseded_by_current_photo_import'
          ORDER BY a.occurred_at DESC LIMIT 1) proof ON true
        WHERE i.sequence=$1 AND i.source_id=$2 AND i.source_document_id=$3 AND i.image_sha256=$4
          AND NOT i.provisional AND old.state='FAILED'
          AND (old.failure_code='superseded_by_redelivery' OR
            (old.failure_code='idempotency_conflict' AND proof.detail->>'previousFailureCode'=old.failure_code))
          AND octet_length(i.image_bytes) BETWEEN 1 AND 33554432
          AND (SELECT count(*) FROM rockdev.source_topo_inbox_lines x WHERE x.sequence=i.sequence AND x.outcome='IMPORTED')=5
          ${reviewed?'FOR SHARE OF old':''}`,
        [requested.inbox,scope.sourceId,scope.documentId,requested.sha256,requested.receiptKey,requested.priorImportId,requested.priorHolder])).rows[0];
      requireProof(row,'Exact inbox, retained failure or supersession evidence changed');
      const lines=z.array(line).length(5).parse(row.lines);
      requireProof(new Set(lines.map(l=>l.canonicalClimbId)).size===5&&lines.every(l=>l.sourceSubjectId===l.canonicalClimbId&&l.mediaOwnerId===scope.sectorId),
        'Canonical inbox no longer has five distinct sector lines');
      const basis=[];
      for(const entry of lines){
        const current=(await client.query<{revision:string}>(`SELECT c.record->>'revision' revision
          FROM rockdev.climbing_cache c WHERE c.id=$1 AND c.available AND c.record->>'stage'<>'ARCHIVED'
            AND c.record#>>'{climb,sectorId}'=$2 AND c.record->'sources' @> jsonb_build_array(jsonb_build_object('sourceId',$3::text))
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.record->'media') m WHERE m->>'sha256'=$4
              AND m->>'kind'='PHOTO' AND m->>'status'='READY' AND m#>>'{preparation,outputSha256}'=$4
              AND m#>>'{preparation,sourceDocumentId}'=$5 AND m#>>'{preparation,outcome}' IN ('CLEANED','ALREADY_CLEAN'))
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.record#>'{climb,drawings}') d
              WHERE d->>'photoSha256'=$4 AND d->'points'=$6::jsonb)
            AND (SELECT coalesce(jsonb_agg(DISTINCT d->'points' ORDER BY d->'points'),'[]') FROM jsonb_array_elements(c.record#>'{climb,drawings}') d
              WHERE d->>'photoSha256'=$4) = (SELECT coalesce(jsonb_agg(DISTINCT v ORDER BY v),'[]') FROM jsonb_array_elements($7::jsonb) v)
            ${reviewed?'FOR SHARE OF c':''}`,
          [entry.canonicalClimbId,scope.sectorId,scope.sourceId,requested.sha256,scope.documentId,JSON.stringify(entry.points),JSON.stringify(entry.strokes)])).rows[0];
        requireProof(current,'Current prepared photo, holder, source or verified geometry changed');
        basis.push([entry.canonicalClimbId,current.revision,createHash('sha256').update(JSON.stringify(entry.strokes)).digest('hex')]);
      }
      const replacement=derivedUuid(`rocksuite:source-view-holder-recovery-v1:${requested.priorImportId}:${scope.sectorId}`);
      const competitors=(await client.query<{id:string}>(`SELECT id FROM rockdev.source_topo_imports
        WHERE source_id=$1 AND image_sha256=$2 AND boulder_id=$3 LIMIT 2`,[scope.sourceId,requested.sha256,scope.sectorId])).rows;
      requireProof(!competitors.some(r=>r.id!==replacement),'An independent current sector import exists');
      photos.push({requested,row,lines,basis,replacement,exists:competitors.length!==0});
    }
    const evidence={scope,photos:photos.map(p=>({id:p.replacement,priorAudit:p.row.old_audit,priorFailure:p.row.old_failure,bytes:p.row.byte_size,basis:p.basis}))};
    const planSha256=createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
    if(reviewed){
      requireProof(reviewed===planSha256,'Recovery evidence changed after review');
      for(const {requested,row,lines,replacement,exists} of photos){
        if(exists){
          const retained=await client.query(`SELECT 1 FROM rockdev.audit_events a WHERE a.target_type='source_topo_import'
            AND a.target_id=$1 AND a.action='source_topo_import.holder_recovery' AND a.detail->>'planSha256'=$2
            AND a.detail->>'priorImportId'=$3
            AND (SELECT count(*) FROM rockdev.source_topo_import_lines l
              WHERE l.import_id=$1::text::uuid AND l.source_problem_id=ANY($4::uuid[]))=5 LIMIT 1`,
            [replacement,planSha256,requested.priorImportId,lines.map(l=>l.canonicalClimbId)]);
          requireProof(retained.rowCount===1,'Recovery identity already exists without matching audited line proof');
          continue;
        }
        await client.query(`INSERT INTO rockdev.source_topo_imports
          (id,boulder_id,source_id,source_page,citation,image_sha256,image_mime_type,image_width,image_height,image_bytes,upload_mutation_id,provisional)
          SELECT $2,$3,source_id::text,page,citation,image_sha256,'image/jpeg',width,height,image_bytes,$4,false
          FROM rockdev.source_topo_inbox WHERE sequence=$1`,
          [requested.inbox,replacement,scope.sectorId,derivedUuid(`rockdev:source-topo-upload:${replacement}`)]);
        for(const entry of lines){
          const operation=derivedUuid(`rockdev:source-topo-line:${replacement}:${entry.canonicalClimbId}`);
          const markup=sourceMarkup(requested.sha256,row.width,row.height,entry.points,entry.strokes);
          await client.query(`INSERT INTO rockdev.source_topo_import_lines
            (import_id,operation_id,batch_id,source_problem_id,source_label,markup) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
            [replacement,operation,derivedUuid(`rockdev:source-topo-batch:${operation}`),entry.canonicalClimbId,entry.label,JSON.stringify(markup)]);
        }
        await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
          VALUES('source-topo-holder-recovery','source_topo_import.holder_recovery','source_topo_import',$1,
            jsonb_build_object('planSha256',$2::text,'priorImportId',$3::text,'priorAuditId',$4::text,'lines',5))`,
          [replacement,planSha256,requested.priorImportId,row.old_audit]);
      }
    }
    await client.query('COMMIT');
    return {planSha256,imports:photos.map(p=>({id:p.replacement,alreadyPresent:p.exists,lines:p.lines.length})),applied:Boolean(reviewed)};
  }catch(error){
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  }
}

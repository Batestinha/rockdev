import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canOverlaySourcePhoto} from '@topomare/rockexplorer/climbing/topo-display';
import type {DatabasePool} from '../database.js';
import {sourceRecordingChanged} from './offline-markup-recording.js';

/** Older published photos keep their input and replay receipts. Check small
 * batches of settled photos and redeliver only when their applied ink differs. */
async function refreshSourceRecordings(pool:DatabasePool){
  const pending=(await pool.query<{sequence:string;asset_sha256:string}>(`SELECT h.sequence::text,h.asset_sha256
    FROM rockdev.canonical_topo_heads h JOIN rockdev.source_topo_inbox i ON i.sequence=h.sequence
    WHERE h.recording_version<2
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(i.lines) desired WHERE NOT EXISTS(
        SELECT 1 FROM rockdev.source_topo_inbox_lines done WHERE done.sequence=i.sequence
          AND done.source_subject_id=desired->>'sourceSubjectId'))
      AND NOT EXISTS(SELECT 1 FROM rockdev.source_topo_imports w WHERE w.image_sha256=h.asset_sha256 AND w.state='PENDING')
      AND NOT EXISTS(SELECT 1 FROM rockdev.source_topo_restyles w WHERE w.image_sha256=h.asset_sha256 AND w.state='PENDING')
    ORDER BY h.sequence LIMIT 8`)).rows;
  let issued=0;
  for(const head of pending){
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rocksuite:source-view:${head.asset_sha256}`]);
      const current=await client.query('SELECT 1 FROM rockdev.canonical_topo_heads WHERE sequence=$1 AND recording_version<2 FOR UPDATE',[head.sequence]);
      if(!current.rowCount){await client.query('ROLLBACK');continue;}
      const applied=await client.query<{markup:unknown;recording_sha256:string}>(`SELECT material.markup,c.recording_sha256
        FROM rockdev.source_topo_inbox i CROSS JOIN LATERAL jsonb_array_elements(i.lines) desired
        JOIN rockdev.topo_lines l ON l.canonical_problem_id=desired->>'canonicalClimbId'
        JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id
        JOIN rockdev.protected_photos p ON p.id=d.photo_id
        JOIN rockdev.photo_submissions s ON s.id=p.submission_id
        JOIN rockdev.media_blobs b ON b.id=p.blob_id
        JOIN rockdev.topo_line_contributions c ON c.line_id=l.id AND c.journal_operation_id=l.mutation_id
        JOIN LATERAL (SELECT m.markup FROM rockdev.source_topo_import_lines m WHERE m.operation_id=l.mutation_id
          UNION ALL SELECT m.markup FROM rockdev.source_topo_restyle_lines m WHERE m.operation_id=l.mutation_id) material ON true
        WHERE i.sequence=$1 AND b.sha256=i.image_sha256 AND s.boulder_id::text=desired->>'mediaOwnerId'
          AND s.archived_at IS NULL AND p.publication_state='ACTIVE' AND d.archived_at IS NULL
          AND l.state='ACTIVE' AND l.archived_at IS NULL AND c.source_import AND c.state='APPLIED'
          AND NOT EXISTS(SELECT 1 FROM rockdev.topo_lines sibling JOIN rockdev.topo_line_contributions human ON human.line_id=sibling.id
            WHERE sibling.drawing_document_id=d.id AND sibling.archived_at IS NULL AND NOT human.source_import)`,[head.sequence]);
      let sequence=head.sequence;
      if(applied.rows.some(line=>sourceRecordingChanged(line.markup,line.recording_sha256))){
        // The last accepted inbox already contains the verified JPEG. Keep all
        // previous receipts and send that same accepted source to the drawing owner.
        const next=await client.query<{sequence:string}>(`INSERT INTO rockdev.canonical_topo_receipts(key,climb_id,revision,asset_sha256)
          SELECT h.payload_key||':recording-v2:after:'||r.sequence,r.climb_id,r.revision,r.asset_sha256
          FROM rockdev.canonical_topo_receipts r JOIN rockdev.canonical_topo_heads h USING(sequence)
          WHERE r.sequence=$1 RETURNING sequence::text`,[sequence]);
        sequence=next.rows[0]!.sequence;
        await client.query(`INSERT INTO rockdev.source_topo_inbox
          (sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
          SELECT $2,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional
          FROM rockdev.source_topo_inbox WHERE sequence=$1`,[head.sequence,sequence]);
      }
      await client.query('UPDATE rockdev.canonical_topo_heads SET sequence=$2,recording_version=2 WHERE sequence=$1',[head.sequence,sequence]);
      await client.query('COMMIT');
      if(sequence!==head.sequence)issued++;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  return issued;
}

/** Consume the accepted owner record. This adapter transports already prepared
 * photographs and lines; it does not interpret, clean or reassemble a source. */
export async function receiveCanonicalTopo(pool:DatabasePool,origin:string,token:string){
  if(!(await pool.query(`SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
    AND refreshed_at>clock_timestamp()-interval '60 seconds'`)).rowCount)return 0;
  // Native photo replacement needs every accepted line on that photo. Sending
  // one climb made its siblings look unrelated and kept the printed original.
  const row=(await pool.query<{entries:{record:unknown;media:{id:string}}[];key:string;place_context:string;previous:string|null}>(`WITH prepared AS (SELECT c.id,c.updated_at,c.record,m.value media
    FROM rockdev.climbing_cache c CROSS JOIN LATERAL jsonb_array_elements(c.record->'media') m(value)
    WHERE c.available AND c.record->>'stage'<>'ARCHIVED' AND c.record->>'kind' IN ('PROBLEM','ROUTE','PITCH')
      AND m.value->>'kind'='PHOTO' AND m.value->>'status'='READY' AND m.value ? 'preparation'
      AND m.value#>>'{preparation,outcome}' IN('CLEANED','ALREADY_CLEAN')
      AND m.value#>>'{preparation,outputSha256}'=m.value->>'sha256'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.record#>'{climb,drawings}') d WHERE d->>'photoId'=m.value->>'id'
        AND d->>'photoSha256'=m.value->>'sha256')), photos AS (
      SELECT min(updated_at) updated_at,media->>'sha256' asset_sha256,
        coalesce(record#>>'{climb,regionId}',record#>>'{climb,areaId}',record#>>'{climb,sectorId}',record#>>'{climb,rockId}') place_context,
        jsonb_agg(jsonb_build_object('record',record,'media',media) ORDER BY id,media->>'id') entries,
        'canonical-photo-v3:'||md5(jsonb_agg(jsonb_build_object('id',id,'context',(record->'climb') - 'processing',
          'sources',record->'sources',
          'media',media,'drawings',record#>'{climb,drawings}') ORDER BY id,media->>'id')::text) key
      FROM prepared GROUP BY media->>'sha256',coalesce(record#>>'{climb,regionId}',record#>>'{climb,areaId}',record#>>'{climb,sectorId}',record#>>'{climb,rockId}'))
    SELECT photos.entries,photos.key,photos.place_context,head.sequence::text previous FROM photos
    LEFT JOIN rockdev.canonical_topo_heads head USING(asset_sha256,place_context)
    WHERE photos.place_context IS NOT NULL AND head.payload_key IS DISTINCT FROM photos.key
    ORDER BY updated_at,key LIMIT 1`)).rows[0];
  if(!row)return refreshSourceRecordings(pool);
  if(!Array.isArray(row.entries)||!row.entries.length||row.entries.length>500)throw Error('canonical_topo_group_bound');
  const entries=row.entries.map((entry:{record:unknown;media:{id:string}})=>{
    const record=ClimbingRecordSchema.parse(entry.record),media=record.media.find(m=>m.id===entry.media.id);
    const source=record.sources.find(s=>s.sourceId===media?.preparation?.sourceId&&s.subjectId);
    if(!source||!media?.preparation||media.preparation.outputSha256!==media.sha256)throw Error('canonical_topo_source_binding');
    if(!canOverlaySourcePhoto(media))throw Error('canonical_topo_clean_display_required');
    const drawings=record.climb?.drawings.filter(d=>d.photoId===media.id&&d.photoSha256===media.sha256)??[];
    if(!record.climb?.sectorId||!drawings.length)throw Error('canonical_topo_source_binding');
    return {record,media,source,drawings};
  });
  const {record,media,source}=entries[0]!;
  if(entries.some(entry=>entry.media.sha256!==media.sha256))
    throw Error('canonical_topo_group_binding');
  const mediaOwnerId=[record.climb!.rockId,record.climb!.sectorId,record.climb!.areaId,record.climb!.regionId]
    .find(id=>id&&entries.every(entry=>[entry.record.climb!.rockId,entry.record.climb!.sectorId,entry.record.climb!.areaId,entry.record.climb!.regionId].includes(id)));
  if(!mediaOwnerId)throw Error('canonical_topo_shared_context_pending');
  const grouped=new Map<string,typeof entries>();
  for(const entry of entries)grouped.set(entry.record.id,[...grouped.get(entry.record.id)??[],entry]);
  const lines=[...grouped].map(([id,items])=>({sourceSubjectId:id,canonicalClimbId:id,mediaOwnerId,
    label:(items[0]!.record.name||'Unnamed climb').slice(0,100),points:items[0]!.drawings[0]!.points,
    strokes:[...new Map(items.flatMap(entry=>entry.drawings).map(d=>[JSON.stringify(d.points),d.points])).values()]}));
  const response=await fetch(`${origin.replace(/\/$/u,'')}/v1/rockdev-projections/source-maps/${encodeURIComponent(media.assetId)}/${media.sha256}`,
    {headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw Error(`canonical_topo_asset_${response.status}`);
  const limit=32*1024**2,reader=response.body?.getReader(),parts:Uint8Array[]=[];let count=0;
  if(!reader)throw Error('canonical_topo_asset_empty');
  try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;
    if(count>limit)throw Error('canonical_topo_asset_bound');parts.push(next.value);}}
  finally{await reader.cancel();}
  const bytes=Buffer.concat(parts),sha=createHash('sha256').update(bytes).digest('hex');
  if(sha!==media.sha256||bytes.length!==media.byteSize)throw Error('canonical_topo_asset_mismatch');
  const info=await sharp(bytes,{limitInputPixels:80_000_000,failOn:'error'}).metadata();
  if(info.format!=='jpeg'||!info.width||!info.height)throw Error('canonical_topo_asset_format');
  const client=await pool.connect();
  try{await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rocksuite:source-view:${sha}`]);
    const current=(await client.query<{sequence:string}>(`SELECT sequence::text FROM rockdev.canonical_topo_heads
      WHERE asset_sha256=$1 AND place_context=$2`,[sha,row.place_context])).rows[0];
    if((current?.sequence??null)!==row.previous){await client.query('ROLLBACK');return 0;}
    const receiptKey=`${row.key}:after:${row.previous??'initial'}`;
    const receipt=(await client.query(`INSERT INTO rockdev.canonical_topo_receipts(key,climb_id,revision,asset_sha256)
      VALUES($1,$2,$3,$4) RETURNING sequence`,[receiptKey,record.id,record.revision,sha])).rows[0]!;
    if(receipt)await client.query(`INSERT INTO rockdev.source_topo_inbox
      (sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
      VALUES($1,$2,$3,$4,$5,$6,$10,$7,$8::jsonb,$9,false)`,
      [receipt.sequence,source.sourceId,media.preparation!.sourceDocumentId,sha,info.width,info.height,
        media.attribution||[...new Set([source.guide,source.title,source.edition].filter(Boolean))].join(' · ')||'Source document',
        JSON.stringify(lines),bytes,media.preparation!.sourcePages[0]]);
    await client.query(`INSERT INTO rockdev.canonical_topo_heads(asset_sha256,place_context,payload_key,sequence,recording_version)
      VALUES($1,$2,$3,$4,2) ON CONFLICT(asset_sha256,place_context) DO UPDATE
        SET payload_key=EXCLUDED.payload_key,sequence=EXCLUDED.sequence,recording_version=2`,[sha,row.place_context,row.key,receipt.sequence]);
    await client.query('COMMIT');return 1;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

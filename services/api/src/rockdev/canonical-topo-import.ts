import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canOverlaySourcePhoto} from '@topomare/rockexplorer/climbing/topo-display';
import type {DatabasePool} from '../database.js';

/** Consume the accepted owner record. This adapter transports already prepared
 * photographs and lines; it does not interpret, clean or reassemble a source. */
export async function receiveCanonicalTopo(pool:DatabasePool,origin:string,token:string){
  if(!(await pool.query(`SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
    AND refreshed_at>clock_timestamp()-interval '60 seconds'`)).rowCount)return 0;
  // Native photo replacement needs every accepted line on that photo. Sending
  // one climb made its siblings look unrelated and kept the printed original.
  const row=(await pool.query<{entries:{record:unknown;media:{id:string}}[];key:string}>(`WITH prepared AS (SELECT c.id,c.updated_at,c.record,m.value media
    FROM rockdev.climbing_cache c CROSS JOIN LATERAL jsonb_array_elements(c.record->'media') m(value)
    WHERE c.available AND c.record->>'stage'<>'ARCHIVED' AND c.record#>>'{climb,ownership}'='ROCK'
      AND m.value->>'kind'='PHOTO' AND m.value->>'status'='READY' AND m.value ? 'preparation'
      AND m.value#>>'{preparation,outcome}' IN('CLEANED','ALREADY_CLEAN')
      AND m.value#>>'{preparation,outputSha256}'=m.value->>'sha256'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.record#>'{climb,drawings}') d WHERE d->>'photoId'=m.value->>'id'
        AND d->>'photoSha256'=m.value->>'sha256')), photos AS (
      SELECT min(updated_at) updated_at,
        jsonb_agg(jsonb_build_object('record',record,'media',media) ORDER BY id,media->>'id') entries,
        'canonical-photo-v2:'||md5(jsonb_agg(jsonb_build_object('id',id,'rock',record#>'{climb,rockId}',
          'sources',record->'sources','label',coalesce(record->>'printedLabel',record->>'name'),
          'media',media,'drawings',record#>'{climb,drawings}') ORDER BY id,media->>'id')::text) key
      FROM prepared GROUP BY record#>>'{climb,rockId}',media#>>'{preparation,sourceId}',
        media#>>'{preparation,sourceDocumentId}',media->>'sha256')
    SELECT entries,key FROM photos WHERE NOT EXISTS(SELECT 1 FROM rockdev.canonical_topo_receipts r WHERE r.key=photos.key)
    ORDER BY updated_at,key LIMIT 1`)).rows[0];
  if(!row)return 0;
  if(!Array.isArray(row.entries)||!row.entries.length||row.entries.length>500)throw Error('canonical_topo_group_bound');
  const entries=row.entries.map((entry:{record:unknown;media:{id:string}})=>{
    const record=ClimbingRecordSchema.parse(entry.record),media=record.media.find(m=>m.id===entry.media.id);
    const source=record.sources.find(s=>s.sourceId===media?.preparation?.sourceId&&s.subjectId);
    if(!source||!media?.preparation||media.preparation.outputSha256!==media.sha256)throw Error('canonical_topo_source_binding');
    if(!canOverlaySourcePhoto(media))throw Error('canonical_topo_clean_display_required');
    const drawings=record.climb?.drawings.filter(d=>d.photoId===media.id&&d.photoSha256===media.sha256)??[];
    if(record.climb?.ownership!=='ROCK'||!record.climb.rockId||!drawings.length)throw Error('canonical_topo_source_binding');
    return {record,media,source,drawings};
  });
  const {record,media,source}=entries[0]!;
  if(entries.some(entry=>entry.record.climb!.rockId!==record.climb!.rockId||entry.source.sourceId!==source.sourceId||
    entry.media.sha256!==media.sha256||entry.media.preparation!.sourceDocumentId!==media.preparation!.sourceDocumentId))
    throw Error('canonical_topo_group_binding');
  const lines=entries.map(entry=>({sourceSubjectId:entry.source.subjectId,label:(entry.record.printedLabel||entry.record.name||'Unnamed climb').slice(0,100),
    points:entry.drawings[0]!.points,strokes:entry.drawings.map(d=>d.points)}));
  if(new Set(lines.map(line=>line.sourceSubjectId)).size!==lines.length)throw Error('canonical_topo_duplicate_subject');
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
    const receipt=(await client.query(`INSERT INTO rockdev.canonical_topo_receipts(key,climb_id,revision,asset_sha256)
      VALUES($1,$2,$3,$4) ON CONFLICT(key) DO NOTHING RETURNING sequence`,[row.key,record.id,record.revision,sha])).rows[0];
    if(receipt)await client.query(`INSERT INTO rockdev.source_topo_inbox
      (sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
      VALUES($1,$2,$3,$4,$5,$6,$10,$7,$8::jsonb,$9,false)`,
      [receipt.sequence,source.sourceId,media.preparation!.sourceDocumentId,sha,info.width,info.height,
        media.attribution||[...new Set([source.guide,source.title,source.edition].filter(Boolean))].join(' · ')||'Source document',
        JSON.stringify(lines),bytes,media.preparation!.sourcePages[0]]);
    await client.query('COMMIT');return receipt?1:0;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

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
  const row=(await pool.query(`SELECT c.record,m.value media,
      c.id||':'||(m.value->>'id')||':'||md5(m.value::text||(c.record#>'{climb,drawings}')::text) key
    FROM rockdev.climbing_cache c CROSS JOIN LATERAL jsonb_array_elements(c.record->'media') m(value)
    WHERE c.available AND c.record->>'stage'<>'ARCHIVED' AND c.record#>>'{climb,ownership}'='ROCK'
      AND m.value->>'kind'='PHOTO' AND m.value->>'status'='READY' AND m.value ? 'preparation'
      AND m.value#>>'{preparation,outcome}' IN('CLEANED','ALREADY_CLEAN')
      AND m.value#>>'{preparation,outputSha256}'=m.value->>'sha256'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.record#>'{climb,drawings}') d WHERE d->>'photoId'=m.value->>'id'
        AND d->>'photoSha256'=m.value->>'sha256')
      AND NOT EXISTS(SELECT 1 FROM rockdev.canonical_topo_receipts r WHERE r.key=
        c.id||':'||(m.value->>'id')||':'||md5(m.value::text||(c.record#>'{climb,drawings}')::text))
    ORDER BY c.updated_at,c.id,m.value->>'id' LIMIT 1`)).rows[0];
  if(!row)return 0;
  const record=ClimbingRecordSchema.parse(row.record),media=record.media.find(m=>m.id===row.media.id)!;
  const sources=record.sources.filter(s=>s.sourceId===media.preparation?.sourceId&&s.subjectId);
  const source=sources[0];
  if(!source||!media.preparation||media.preparation.outputSha256!==media.sha256)throw Error('canonical_topo_source_binding');
  if(!canOverlaySourcePhoto(media))throw Error('canonical_topo_clean_display_required');
  const drawings=record.climb!.drawings.filter(d=>d.photoId===media.id&&d.photoSha256===media.sha256);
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
  const lines=[{sourceSubjectId:source.subjectId,label:(record.printedLabel||record.name||'Unnamed climb').slice(0,100),
    points:drawings[0]!.points,strokes:drawings.map(d=>d.points)}];
  const client=await pool.connect();
  try{await client.query('BEGIN');
    const receipt=(await client.query(`INSERT INTO rockdev.canonical_topo_receipts(key,climb_id,revision,asset_sha256)
      VALUES($1,$2,$3,$4) ON CONFLICT(key) DO NOTHING RETURNING sequence`,[row.key,record.id,record.revision,sha])).rows[0];
    if(receipt)await client.query(`INSERT INTO rockdev.source_topo_inbox
      (sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
      VALUES($1,$2,$3,$4,$5,$6,$10,$7,$8::jsonb,$9,false)`,
      [receipt.sequence,source.sourceId,media.preparation.sourceDocumentId,sha,info.width,info.height,
        media.attribution||[...new Set([source.guide,source.title,source.edition].filter(Boolean))].join(' · ')||'Source document',
        JSON.stringify(lines),bytes,media.preparation.sourcePages[0]]);
    await client.query('COMMIT');return receipt?1:0;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}

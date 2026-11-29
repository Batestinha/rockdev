import {createHash,randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {ownerFixture} from './climbing-owner-fixture.js';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {receiveCanonicalTopo} from '../src/rockdev/canonical-topo-import.js';
import {offlineMarkupRecording} from '../src/rockdev/offline-markup-recording.js';

afterEach(()=>vi.restoreAllMocks());
async function fixture(kind:'PROBLEM'|'ROUTE'|'PITCH'='PROBLEM'){
  const bytes=await sharp({create:{width:12,height:9,channels:3,background:'#555'}}).jpeg().toBuffer();
  const sha=createHash('sha256').update(bytes).digest('hex'),sourceId=randomUUID(),documentId=randomUUID();
  const record=kind==='PROBLEM'?ownerFixture(randomUUID(),'Unnamed source problem',{kind,parentId:'physical-rock'}).record:
    ropedCreationRecord(randomUUID(),kind,'physical-rock','Source climb');
  const strokes=[[{x:.1,y:.8},{x:.4,y:.2}],[{x:.4,y:.2},{x:.6,y:.1}]];
  record.sources=[{sourceId:randomUUID(),subjectId:'other-source'},{sourceId,subjectId:'original-subject',title:'Cabo da Roca'}];
  record.climb={schemaVersion:1,ownership:'ROCK',rockId:'physical-rock',routeId:kind==='PITCH'?'associated-route':null,
    sectorId:'sector',areaId:'area',regionId:'region',omissions:[],drawings:strokes.map(points=>({photoId:'photo',photoSha256:sha,points}))};
  record.media=[{id:'photo',assetId:'prepared-asset',kind:'PHOTO',provider:'CATALOG',status:'READY',sha256:sha,
    revision:1,byteSize:bytes.length,mimeType:'image/jpeg',problemIds:[],preparation:{schemaVersion:1,owner:'ROCKINGEST',recipe:'topo-cleanup-v1',
      sourceId,sourceDocumentId:documentId,sourcePages:[3,4],originalSha256:'a'.repeat(64),outputSha256:sha,
      cleanupId:randomUUID(),verificationId:randomUUID(),outcome:'CLEANED',reason:'Verified synthetic preparation',lineMatchingSha256:'b'.repeat(64)}}];
  const state={key:'immutable-input-key',headKey:'',sequence:null as string|null};
  const writes:{sql:string;values:unknown[]}[]=[],client={release:vi.fn(),query:vi.fn(async(sql:string,values:unknown[]=[])=>{
    writes.push({sql,values});
    if(sql.includes('INSERT INTO rockdev.canonical_topo_receipts'))return {rows:[{sequence:String(Number(state.sequence)-1)}]};
    if(sql.includes('INSERT INTO rockdev.canonical_topo_heads')){state.headKey=String(values[2]);state.sequence=String(values[3]);}
    return {rows:sql.includes('SELECT sequence::text')&&state.sequence?[{sequence:state.sequence}]:[]};
  })};
  const entries=[{record,media:record.media[0]!}];
  const pool={query:vi.fn(async(sql:string)=>sql.includes('climbing_cache_state')?{rowCount:1,rows:[]}:
    {rows:state.key===state.headKey?[]:[{entries,key:state.key,place_context:'region',previous:state.sequence}]}),connect:vi.fn(async()=>client)};
  return {bytes,sha,sourceId,documentId,record,strokes,pool,writes,client,entries,state};
}
describe('prepared owner topo transport',()=>{
  it.each([false,true])('checks a previous brush receipt and requeues only changed ink (changed=%s)',async changed=>{
    const markup={schemaVersion:1,contract:'topomare.rockdev.offline-markup.v1',image:{sha256:'1'.repeat(64),width:100,height:100},
      strokes:[{colour:'YELLOW',widthFraction:.04,points:[{x:0,y:.5},{x:1,y:.5}]}]} as const;
    const sha=createHash('sha256').update(offlineMarkupRecording(markup,{dashed:true})).digest('hex');
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      if(sql.includes('FOR UPDATE'))return {rowCount:1};
      if(sql.includes('SELECT material.markup'))return {rows:[{markup,recording_sha256:changed?'a'.repeat(64):sha}]};
      if(sql.includes('RETURNING sequence::text'))return {rows:[{sequence:'-12'}]};
      return {rows:[]};
    })};
    const pool={query:vi.fn(async(sql:string)=>sql.includes('climbing_cache_state')?{rowCount:1}:
      {rows:sql.includes('WHERE h.recording_version<2')?[{sequence:'-7',asset_sha256:markup.image.sha256}]:[]}),
      connect:vi.fn(async()=>client)};
    const fetch=vi.spyOn(globalThis,'fetch');
    expect(await receiveCanonicalTopo(pool as never,'https://fixture.invalid','token')).toBe(changed?1:0);
    expect(fetch).not.toHaveBeenCalled();
    expect(client.query.mock.calls.some(([sql])=>sql.includes('INSERT INTO rockdev.source_topo_inbox'))).toBe(changed);
    expect(client.query).toHaveBeenCalledWith('UPDATE rockdev.canonical_topo_heads SET sequence=$2,recording_version=2 WHERE sequence=$1',['-7',changed?'-12':'-7']);
  });
  it('retains three receipts for an original, a correction and a return to the original geometry',async()=>{
    const f=await fixture();
    const download=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(f.bytes));
    for(const [key,count] of [['initial',1],['initial',0],['corrected',1],['initial',1]] as const){
      f.state.key=key;
      expect(await receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','token')).toBe(count);
    }
    expect(download).toHaveBeenCalledTimes(3);
    const keys=f.writes.filter(w=>w.sql.includes('INSERT INTO rockdev.canonical_topo_receipts')).map(w=>w.values[0]);
    expect(keys).toEqual(['initial:after:initial','corrected:after:-1','initial:after:-2']);
  });
  it('transports all accepted siblings together for native photo replacement',async()=>{
    const f=await fixture('ROUTE'),sibling=structuredClone(f.record);
    sibling.id=randomUUID();sibling.printedLabel='2';sibling.sources[1]!.subjectId='second-subject';
    sibling.climb!.drawings=[{...sibling.climb!.drawings[0]!,points:[{x:.2,y:.8},{x:.6,y:.1}]}];
    f.entries.push({record:sibling,media:sibling.media[0]!});
    const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(f.bytes));
    expect(await receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const insert=f.writes.find(q=>q.sql.includes('INSERT INTO rockdev.source_topo_inbox'))!;
    expect(JSON.parse(insert.values[7] as string)).toEqual([
      {sourceSubjectId:f.record.id,canonicalClimbId:f.record.id,mediaOwnerId:'physical-rock',label:f.record.name,points:f.strokes[0],strokes:f.strokes},
      {sourceSubjectId:sibling.id,canonicalClimbId:sibling.id,mediaOwnerId:'physical-rock',label:sibling.name,points:sibling.climb!.drawings[0]!.points,strokes:[sibling.climb!.drawings[0]!.points]},
    ]);
  });
  it('requires a common location for the same photograph',async()=>{
    const f=await fixture('ROUTE'),sibling=structuredClone(f.record);
    sibling.id=randomUUID();Object.assign(sibling.climb!,{rockId:'different-rock',sectorId:'other-sector',areaId:'other-area',regionId:'other-region'});sibling.sources[1]!.subjectId='second-subject';
    f.entries.push({record:sibling,media:sibling.media[0]!});
    const fetch=vi.spyOn(globalThis,'fetch');
    await expect(receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).rejects.toThrow('canonical_topo_shared_context_pending');
    expect(fetch).not.toHaveBeenCalled();expect(f.pool.connect).not.toHaveBeenCalled();
  });
  it('does not import preserved source ink as a clean native drawing background',async()=>{
    const f=await fixture();f.record.media[0]!.preparation!.outcome='ORIGINAL_PRESERVED';
    const fetch=vi.spyOn(globalThis,'fetch');
    await expect(receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).rejects.toThrow('canonical_topo_clean_display_required');
    expect(fetch).not.toHaveBeenCalled();expect(f.pool.connect).not.toHaveBeenCalled();
    expect(f.pool.query.mock.calls.some(([sql])=>sql.includes("IN('CLEANED','ALREADY_CLEAN')"))).toBe(true);
  });
  it.each(['PROBLEM','ROUTE','PITCH'] as const)('retains source identity, printed page and every stroke for %s',async(kind)=>{
    const f=await fixture(kind),fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(f.bytes));
    expect(await receiveCanonicalTopo(f.pool as never,'https://fixture.invalid/','test-token')).toBe(1);
    expect(fetch.mock.calls[0]![0]).toBe('https://fixture.invalid/v1/rockdev-projections/source-maps/prepared-asset/'+f.sha);
    const insert=f.writes.find(q=>q.sql.includes('INSERT INTO rockdev.source_topo_inbox'))!;
    expect(insert.values.slice(0,6)).toEqual(['-1',f.sourceId,f.documentId,f.sha,12,9]);
    expect(insert.values[9]).toBe(3);
    expect(insert.values[6]).toBe('Cabo da Roca');
    expect(JSON.parse(insert.values[7] as string)).toEqual([{sourceSubjectId:f.record.id,canonicalClimbId:f.record.id,mediaOwnerId:'physical-rock',label:f.record.name,
      points:f.strokes[0],strokes:f.strokes}]);
    expect(f.writes.at(-1)!.sql).toBe('COMMIT');
  });
  it('does not import bytes whose hash differs from the accepted preparation',async()=>{
    const f=await fixture();vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('wrong image'));
    await expect(receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).rejects.toThrow('canonical_topo_asset_mismatch');
    expect(f.pool.connect).not.toHaveBeenCalled();
  });
  it('waits for a fresh replica without fetching or writing',async()=>{
    const f=await fixture();f.pool.query.mockResolvedValue({rowCount:0,rows:[]});
    const fetch=vi.spyOn(globalThis,'fetch');
    expect(await receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).toBe(0);
    expect(fetch).not.toHaveBeenCalled();expect(f.pool.connect).not.toHaveBeenCalled();
  });
  it('requires the photo preparation source to occur on the climb',async()=>{
    const f=await fixture();f.record.media[0]!.preparation!.sourceId=randomUUID();
    const fetch=vi.spyOn(globalThis,'fetch');
    await expect(receiveCanonicalTopo(f.pool as never,'https://fixture.invalid','test-token')).rejects.toThrow('canonical_topo_source_binding');
    expect(fetch).not.toHaveBeenCalled();
  });
});

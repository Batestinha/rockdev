import {createHash,randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import pg from 'pg';
import {expect,it,vi} from 'vitest';
import type {DatabasePool} from '../src/database.js';
import {registerClimbingMediaProvider} from '../src/rockdev/climbing-media-provider.js';

const endpoint='/v1/providers/rockdb-explorer/climbing-native-evidence';
const fixtureToken='isolated-native-evidence-token';
const headers={authorization:`Bearer ${fixtureToken}`};
const id=()=>randomUUID();
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const same=(c:unknown)=>JSON.stringify(c);

function fixture(){
  const cut={climb:id(),revision:id(),png:'a'.repeat(64),background:'b'.repeat(64)};
  const line=id(),semanticLayer=id(),operation=id(),recording=Buffer.from('native command fixture');
  const markup={schemaVersion:1,contract:'topomare.rockdev.offline-markup.v1',
    image:{sha256:cut.background,width:120,height:90},
    strokes:[{colour:'YELLOW',widthFraction:.02,points:[{x:.2,y:.8},{x:.3,y:.1}]}]};
  const proof={activeLineIds:[line],activeLinePixelCounts:{[line]:34},
    background:{blobSha256:cut.background},exactPrefixVerified:true,activeLineMappingVerified:true,
    presentation:{schemaVersion:6,policy:'ROCKSUITE_TOPO_V2',palette:[],defaultColor:'#ff00e3',
      routes:[{lineId:line,number:1,labelColor:'#fdd835',labelDrawn:true,startPosition:[24,72]}]}};
  const row={...cut,line,semanticLayer,operation,recording:sha(recording),byteSize:recording.length,layerPixels:34,bytes:recording,markup,proof};
  const expected={...cut,line,semanticLayer,operation,recording:row.recording,layerPixels:34,bytes:recording.toString('base64'),markup};
  return {cut,row,expected};
}

function provider(pool:DatabasePool){
  const server=Fastify();
  registerClimbingMediaProvider({server,pool},async request=>{
    if(request.headers.authorization!==headers.authorization||request.headers.cookie)
      throw Object.assign(Error('provider_authentication_required'),{statusCode:401});
  });
  return server;
}

it('uses the media provider credential, read-only transaction and exact bounded batch',async()=>{
  const {cut,row,expected}=fixture();
  const query=vi.fn(async(sql:string)=>({rows:sql.startsWith('WITH cuts')?[row]:[]}));
  const release=vi.fn(),connect=vi.fn(async()=>({query,release}));
  const server=provider({connect} as unknown as DatabasePool);
  const payload={publications:[cut]};
  try{
    for(const authorization of [undefined,{authorization:'Bearer browser-session'},{...headers,cookie:'browser=fixture'}])
      expect((await server.inject({method:'POST',url:endpoint,payload,...(authorization?{headers:authorization}:{})})).statusCode).toBe(401);
    for(const invalid of [{publications:[]},{publications:Array(5).fill(cut)}, {publications:[cut,{...cut,png:'e'.repeat(64)}]},
      {publications:[{...cut,png:'short'}]}, {publications:[cut],unrestricted:true}])
      expect((await server.inject({method:'POST',url:endpoint,headers,payload:invalid})).statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
    const response=await server.inject({method:'POST',url:endpoint,headers,payload});
    expect(response.statusCode,response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.json()).toEqual({schemaVersion:1,recordings:[expected]});
    expect(query.mock.calls.map(([sql])=>sql.startsWith('WITH cuts')?'EVIDENCE':sql))
      .toEqual(['BEGIN READ ONLY','SET LOCAL statement_timeout=10000','EVIDENCE','COMMIT']);
    expect(release).toHaveBeenCalledOnce();
  }finally{await server.close();}
});

it('responds without bytes on missing, foreign, ambiguous or corrupt evidence',async()=>{
  const {cut,row}=fixture();
  let matches:unknown[]=[];
  const client={query:async(sql:string)=>({rows:sql.startsWith('WITH cuts')?matches:[]}),release:()=>undefined};
  const server=provider({connect:async()=>client} as unknown as DatabasePool);
  try{
    const checks:[unknown[],number,string][]=[
      [[],404,'native_evidence_unavailable'],
      [[{...row,climb:id()}],409,'ambiguous_native_evidence'],
      [[row,row],409,'ambiguous_native_evidence'],
      [[{...row,bytes:Buffer.alloc(row.byteSize)}],409,'invalid_native_evidence'],
      [[{...row,bytes:null}],409,'invalid_native_evidence'],
      [[{...row,layerPixels:0}],409,'invalid_native_evidence'],
      [[{...row,markup:{...row.markup,image:{...row.markup.image,sha256:'f'.repeat(64)}}}],409,'invalid_native_evidence'],
      [[{...row,proof:{...row.proof,activeLineIds:[id()]}}],409,'invalid_native_evidence']];
    for(const [rows,status,error] of checks){
      matches=rows;
      const response=await server.inject({method:'POST',url:endpoint,headers,payload:{publications:[cut]}});
      expect(response.statusCode,response.body).toBe(status);
      expect(response.json()).toEqual({error});
    }
  }finally{await server.close();}
});

const socket=process.env.ROCKDEV_NATIVE_EVIDENCE_TEST_SOCKET;
it.skipIf(!socket)('reads native source journals in an isolated database and refuses obsolete or unbound evidence',async()=>{
  if(!socket?.startsWith('/tmp/')||!/^\d{4,5}$/u.test(process.env.ROCKDEV_NATIVE_EVIDENCE_TEST_PORT??''))
    throw Error('A private test PostgreSQL socket and port are required');
  const pool=new pg.Pool({host:socket,port:Number(process.env.ROCKDEV_NATIVE_EVIDENCE_TEST_PORT),database:'rockdev_native_evidence'});
  const {cut,row,expected}=fixture(),photo=id(),drawing=id(),blob=id(),submission=id(),contribution=id(),batch=id(),actor=id();
  const presentation={source:'SOURCE_TOPO_IMPORT',operations:[{kind:'TOPO_MARKUP',operationId:row.operation,
    photo:{referenceKind:'PHOTO',photoId:photo},markup:row.markup}]};
  const server=provider(pool);
  const ask=(requested=cut)=>server.inject({method:'POST',url:endpoint,headers,payload:{publications:[requested]}});
  try{
    await pool.query(`CREATE SCHEMA rockdev;
      CREATE TABLE rockdev.drawing_revisions(id uuid,drawing_document_id uuid,verified boolean,rendered_png_sha256 text,
        verification_result jsonb,active_line_mapping jsonb,verified_at timestamptz);
      CREATE TABLE rockdev.drawing_documents(id uuid,photo_id uuid,archived_at timestamptz,state text);
      CREATE TABLE rockdev.protected_photos(id uuid,submission_id uuid,blob_id uuid,deleted_at timestamptz,publication_state text);
      CREATE TABLE rockdev.photo_submissions(id uuid,archived_at timestamptz);
      CREATE TABLE rockdev.media_blobs(id uuid,sha256 text,purged_at timestamptz);
      CREATE TABLE rockdev.topo_lines(id uuid,drawing_document_id uuid,canonical_problem_id text,semantic_layer_id uuid,
        mutation_id uuid,state text,archived_at timestamptz);
      CREATE TABLE rockdev.topo_line_contributions(id uuid,line_id uuid,journal_operation_id uuid,source_import boolean,
        state text,applied_at timestamptz,actor_user_id uuid,recording_sha256 text,source_reset_replay_of uuid);
      CREATE TABLE rockdev.offline_markup_recordings_v9(contribution_id uuid,operation_id uuid,line_id uuid,photo_id uuid,
        actor_user_id uuid,sha256 text,byte_size bigint,bytes bytea,batch_id uuid);
      CREATE TABLE rockdev.offline_sync_batches_v9(batch_id uuid,actor_user_id uuid,payload jsonb);
      CREATE TABLE rockdev.source_topo_import_lines(operation_id uuid,batch_id uuid,line_id uuid,contribution_id uuid,markup jsonb);
      CREATE TABLE rockdev.source_topo_restyle_lines(operation_id uuid,batch_id uuid,candidate_line_id uuid,contribution_id uuid,markup jsonb);
      CREATE TABLE rockdev.climbing_presented_photos(photo_id uuid);
      CREATE TABLE rockdev.presented_drawing_revisions(drawing_document_id uuid,revision_id uuid)`);
    await pool.query('INSERT INTO rockdev.drawing_revisions VALUES($1,$2,true,$3,$4,$5,now())',
      [cut.revision,drawing,cut.png,same(row.proof),same([{problemId:row.line,semanticLayerId:row.semanticLayer}])]);
    await pool.query("INSERT INTO rockdev.drawing_documents VALUES($1,$2,NULL,'ACTIVE')",[drawing,photo]);
    await pool.query("INSERT INTO rockdev.protected_photos VALUES($1,$2,$3,NULL,'ACTIVE')",[photo,submission,blob]);
    await pool.query('INSERT INTO rockdev.photo_submissions VALUES($1,NULL)',[submission]);
    await pool.query('INSERT INTO rockdev.media_blobs VALUES($1,$2,NULL)',[blob,cut.background]);
    await pool.query("INSERT INTO rockdev.topo_lines VALUES($1,$2,$3,$4,$5,'ACTIVE',NULL)",
      [row.line,drawing,cut.climb,row.semanticLayer,row.operation]);
    await pool.query("INSERT INTO rockdev.topo_line_contributions VALUES($1,$2,$3,true,'APPLIED',now()-interval '1 second',$4,$5,NULL)",
      [contribution,row.line,row.operation,actor,row.recording]);
    await pool.query('INSERT INTO rockdev.offline_markup_recordings_v9 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [contribution,row.operation,row.line,photo,actor,row.recording,row.byteSize,row.bytes,batch]);
    await pool.query('INSERT INTO rockdev.offline_sync_batches_v9 VALUES($1,$2,$3)',[batch,actor,same(presentation)]);
    const material=[row.operation,batch,row.line,contribution,same(row.markup)];
    await pool.query('INSERT INTO rockdev.source_topo_import_lines VALUES($1,$2,$3,$4,$5)',material);
    await pool.query('INSERT INTO rockdev.climbing_presented_photos VALUES($1)',[photo]);
    await pool.query('INSERT INTO rockdev.presented_drawing_revisions VALUES($1,$2)',[drawing,cut.revision]);

    const accepted=await ask();
    expect(accepted.statusCode,accepted.body).toBe(200);
    expect(accepted.json().recordings).toEqual([expected]);
    // The publication's applied contribution is the recovered attempt.
    // The exact native bytes and markup operation remain in the old journal.
    const recovery=id();
    await pool.query("UPDATE rockdev.topo_line_contributions SET state='REJECTED',applied_at=NULL WHERE id=$1",[contribution]);
    await pool.query(`INSERT INTO rockdev.topo_line_contributions
      VALUES($1,$2,$3,true,'APPLIED',now()-interval '1 second',$4,$5,$6)`,
      [recovery,row.line,row.operation,actor,row.recording,contribution]);
    await pool.query("UPDATE rockdev.source_topo_import_lines SET contribution_id=$1",[recovery]);
    expect((await ask()).json().recordings).toEqual([expected]);
    await pool.query("UPDATE rockdev.topo_line_contributions SET source_reset_replay_of=$2 WHERE id=$1",[recovery,id()]);
    expect((await ask()).statusCode).toBe(404);
    await pool.query("DELETE FROM rockdev.topo_line_contributions WHERE id=$1",[recovery]);
    await pool.query("UPDATE rockdev.topo_line_contributions SET state='APPLIED',applied_at=now()-interval '1 second' WHERE id=$1",[contribution]);
    await pool.query("UPDATE rockdev.source_topo_import_lines SET contribution_id=$1",[contribution]);
    for(const wrong of [{climb:id()},{revision:id()},{png:'c'.repeat(64)},{background:'d'.repeat(64)}])
      expect((await ask({...cut,...wrong})).statusCode).toBe(404);
    await pool.query('UPDATE rockdev.topo_line_contributions SET source_import=false');
    expect((await ask()).statusCode).toBe(404);
    await pool.query('UPDATE rockdev.topo_line_contributions SET source_import=true');
    await pool.query("UPDATE rockdev.source_topo_import_lines SET markup=jsonb_set(markup,'{strokes,0,colour}','\"RED\"')");
    expect((await ask()).statusCode).toBe(404);
    await pool.query('DELETE FROM rockdev.source_topo_import_lines');
    await pool.query('INSERT INTO rockdev.source_topo_restyle_lines VALUES($1,$2,$3,$4,$5)',material);
    expect((await ask()).json().recordings).toEqual([expected]);
    await pool.query('INSERT INTO rockdev.source_topo_import_lines VALUES($1,$2,$3,$4,$5)',material);
    expect((await ask()).statusCode).toBe(409);
    await pool.query('DELETE FROM rockdev.source_topo_import_lines');
    const otherLine=id(),otherLayer=id();
    await pool.query("INSERT INTO rockdev.topo_lines VALUES($1,$2,$3,$4,$5,'ACTIVE',NULL)",
      [otherLine,drawing,cut.climb,otherLayer,id()]);
    await pool.query('UPDATE rockdev.drawing_revisions SET active_line_mapping=active_line_mapping || $1::jsonb',
      [same([{problemId:otherLine,semanticLayerId:otherLayer}])]);
    expect((await ask()).statusCode).toBe(404);
    await pool.query('DELETE FROM rockdev.topo_lines WHERE id=$1',[otherLine]);
    await pool.query('UPDATE rockdev.presented_drawing_revisions SET revision_id=$1',[id()]);
    expect((await ask()).statusCode).toBe(404);
  }finally{
    await server.close();
    await pool.end();
  }
});

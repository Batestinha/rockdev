import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect,vi} from 'vitest';
import {GeographyProfileSchema} from '@topomare/rockdev-contracts';
import * as geography from '../src/rockdev/geography-profile.js';
import {DiscoveryMapIndex,locateMapAreas} from '../src/rockdev/discovery-map-index.js';
import pg, {type PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevBrowseV2Service} from '../src/rockdev/browse-v2-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {applyUseFeedback} from '../src/rockdev/discovery-use-feedback.js';
import {candidatePipelineSettings,importCandidateSnapshot,publishCandidateImport,updateCandidatePipeline} from '../src/rockdev/candidate-import-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function point(c:PoolClient,x:number,y:number){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),8)::jsonb g',[x,y])).rows[0].g;}
async function polygon(c:PoolClient,b:number[]){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326),8)::jsonb g',b)).rows[0].g;}
const sha=(n:number)=>n.toString(16).padStart(64,'0');

// Rockdev's own boulders are frozen since the climbing owner took over (production's last was created 11-04), and
// createBoulder can no longer make one without a photo: 02f9be60 made Early its default, and a Boulder becomes Early only
// with its first active photo. These fixtures store a photo-less boulder as production holds them (POTENTIAL_UNVISITED,
// a stored value only); the boulder trigger queues its place match as createBoulder's insert did.
async function legacyBoulder(c:PoolClient,actor:string,name:string,location:unknown){
  return {placeId:(await c.query<{id:string}>(`INSERT INTO rockdev.boulders(id,name,created_by,source_kind,place_epoch,location,position_source,
      aggregate_revision,geometry_revision,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
    VALUES(gen_random_uuid(),$1,$2,'DIRECT',2,ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Point,4326),'MANUAL',1,1,'DIRECT',
      'POTENTIAL_UNVISITED','BOULDER','AUTOMATIC') RETURNING id`,[name,actor,JSON.stringify(location)])).rows[0]!.id};
}

async function setup(c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0]){
  const actor=randomUUID(),discovery=new DiscoveryService(pool);
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-candidate-import-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
  const places=new RockdevPlaceService(pool,{currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never);
  await c.query('SET LOCAL ROLE rockdev_api');
  const cave=async(key:string,x:number,y:number)=>({scope:'DIRECT' as const,recordKey:key,location:await point(c,x,y),footprint:null,uncertaintyMetres:25,
    label:`Gruta ${key}`,recordUrl:`https://espeleopt.com/cave.php?id=${key}`,scoreAdjustment:0,details:{verification:'Verificada',developmentMetres:120}});
  const snapshot=(pipeline:'ESPELEO_PT'|'OSM_FEATURES',n:number,records:unknown[])=>({contract:'topomare.rockdev.candidate-import.v1',pipeline,
    sourceSha256:sha(n),sourceUrl:'https://example.test/source',fetchedAt:new Date().toISOString(),records});
  const enable=async(key:'ESPELEO_PT'|'OSM_FEATURES',enabled=true)=>{
    const current=(await candidatePipelineSettings(c)).pipelines.find(p=>p.key===key)!;
    return updateCandidatePipeline(pool,actor,{key,expectedRevision:current.revision,enabled});
  };
  const current=async()=>(await c.query<{id:string;object_id:string;pipeline:string;modalities:string[];payload:Record<string,unknown>;excluded:boolean}>(
    `SELECT e.id,e.object_id,e.payload->>'pipeline' pipeline,e.modalities,e.payload,e.excluded FROM rockdev.discovery_effective_candidate_read(NULL) e
     WHERE e.payload->>'pipeline'<>'LIDAR_SCANNER' ORDER BY e.payload#>>'{origin,label}'`)).rows;
  return {c,pool,actor,places,discovery,cave,snapshot,enable,current};
}

describe.skipIf(!file)('imported candidate pipelines',()=>{
  it('hides historical Spanish spillover and prevents new out-of-country OSM staging',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const profile=GeographyProfileSchema.parse(JSON.parse(await readFile(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
    const active=vi.spyOn(geography,'geographyProfile').mockReturnValue({...profile,imports:{...profile.imports!,countryCodes:[]}});
    try{
      const f=await setup(c,pool);await f.enable('OSM_FEATURES');await f.enable('ESPELEO_PT');
      const record=(recordKey:string,coordinates:[number,number])=>({scope:'DIRECT',recordKey,location:{type:'Point',coordinates},footprint:null,
        uncertaintyMetres:10,label:recordKey,recordUrl:null,scoreAdjustment:0,details:{}});
      const records=[record('node/pt',[-9.39,38.79]),record('node/es',[-8.15786292,41.966685])];
      expect(await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',91,records),f.actor)).toMatchObject({candidates:2,skipped:0});
      await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',93,[records[1]]),f.actor);
      active.mockReturnValue(profile);
      const bounds={west:-10,south:38,east:-6,north:43};
      const index=new DiscoveryMapIndex(pool,locateMapAreas,()=>100,async()=>{});
      expect((await index.summary({...bounds,zoom:5})).total).toBe(1);
      await vi.waitFor(async()=>expect((await index.summary({...bounds,zoom:5})).exact).toBe(true));
      const summary=await index.summary({...bounds,zoom:5});
      expect(summary.areas.every(a=>a.country==='country:PT')).toBe(true);
      const map=await f.discovery.map(bounds);expect(map.candidates).toHaveLength(1);
      expect(map.candidates[0]!.location.coordinates).toEqual(records[0]!.location.coordinates);
      const objectIds=(await c.query<{object_id:string}>('SELECT object_id FROM rockdev.discovery_candidates')).rows.map(r=>r.object_id);
      expect(await f.discovery.mapObjects(objectIds,false,false)).toHaveLength(1);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates')).rows[0].n).toBe(3);
      expect(await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',92,records),f.actor)).toMatchObject({candidates:1,skipped:1,skippedRecords:['node/es']});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates')).rows[0].n).toBe(4);
    }finally{active.mockRestore();}
  }));

  it('publishes immutable snapshots that are visible only while the pipeline is enabled',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const original=[await f.cave('101',30800,-24790),await f.cave('102',31800,-24790)];
    const first=await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',1,original),f.actor);
    expect(first).toMatchObject({created:true,resumed:false,candidates:2,newObjects:2,skipped:0});
    expect(await f.current()).toEqual([]);
    await f.enable('ESPELEO_PT');
    const rows=await f.current();
    expect(rows.map(r=>r.pipeline)).toEqual(['ESPELEO_PT','ESPELEO_PT']);
    expect(rows[0]!.modalities).toEqual(['EXTERNAL']);
    expect(rows[0]!.payload).toMatchObject({origin:{pipeline:'ESPELEO_PT',label:'Gruta 101',recordUrl:'https://espeleopt.com/cave.php?id=101'}});
    expect(rows[0]!.payload).not.toHaveProperty('scannerRevision');
    expect(rows[0]!.payload.exclusionReasons).not.toContain('BOULDER_HEIGHT_UNVERIFIED');
    // The same source bytes do not create a second snapshot.
    expect(await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',1,original),f.actor)).toMatchObject({created:false,resumed:false,candidates:2});
    // A later snapshot replaces the current set and keeps identity for records that stay in place.
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',2,[await f.cave('101',30810,-24790)]),f.actor);
    const replaced=await f.current();
    expect(replaced).toHaveLength(1);expect(replaced[0]!.object_id).toBe(rows[0]!.object_id);
    // Rows are immutable.
    await c.query('SAVEPOINT immutable');
    await expect(c.query("UPDATE rockdev.discovery_candidates SET score=0 WHERE pipeline='ESPELEO_PT'")).rejects.toThrow();
    await c.query('ROLLBACK TO SAVEPOINT immutable');
    await f.enable('ESPELEO_PT',false);
    expect(await f.current()).toEqual([]);
  }));
  // 11-21: nested in the map index's never-inlined function chain this read is planned without its argument, and the old
  // "p_object_ids IS NULL OR object_id=ANY(p_object_ids)" could not use an index there, so every 300-object refinement chunk
  // scanned the whole candidate table. The per-object reads (migration 420) must return exactly the national read's rows.
  it('reads imported evidence per object with the national read\'s rows, without the unindexable optional filter',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',1,[await f.cave('101',30800,-24790),await f.cave('102',31800,-24790),await f.cave('103',32800,-24790)]),f.actor);
    await f.enable('ESPELEO_PT');
    const national=(await c.query<{id:string;object_id:string}>('SELECT id,object_id FROM rockdev.discovery_import_evidence_read(NULL) ORDER BY id')).rows;
    expect(national).toHaveLength(3);
    const nested=async(ids:string[]|null)=>(await c.query<{id:string}>(
      'SELECT id FROM rockdev.discovery_current_evidence_read($1::uuid[]) WHERE pipeline<>$2 ORDER BY id',[ids,'LIDAR_SCANNER'])).rows.map(r=>r.id);
    expect(await nested(null)).toEqual(national.map(r=>r.id));
    expect(await nested(national.slice(0,2).map(r=>r.object_id))).toEqual(national.slice(0,2).map(r=>r.id));
    expect(await nested([national[2]!.object_id])).toEqual([national[2]!.id]);
    expect(await nested([])).toEqual([]);
    const source=(await c.query<{src:string}>("SELECT prosrc src FROM pg_proc WHERE oid='rockdev.discovery_import_evidence_read(uuid[])'::regprocedure")).rows[0]!.src;
    expect(source).not.toMatch(/p_object_ids IS NULL OR c\.object_id=ANY\(p_object_ids\)/u);
  }));

  it('merges co-located leads from different pipelines into one physical object',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('ESPELEO_PT');await f.enable('OSM_FEATURES');
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',3,[await f.cave('201',30800,-24790)]),f.actor);
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',4,[{...await f.cave('node/9',30808,-24790),label:'Gruta (OSM)',
      recordUrl:'https://www.openstreetmap.org/node/9',uncertaintyMetres:10,details:{natural:'cave_entrance'}}]),f.actor);
    const objects=(await c.query("SELECT DISTINCT object_id FROM rockdev.discovery_candidates WHERE pipeline<>'LIDAR_SCANNER'")).rows;
    expect(objects).toHaveLength(1);
    const fused=await f.current();
    expect(fused).toHaveLength(1);
    expect(fused[0]!.payload.importPipelines).toEqual(['ESPELEO_PT','OSM_FEATURES']);
  }));

  it('browses all enabled sources with matching tree/flat pages and stable sorting',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('ESPELEO_PT');await f.enable('OSM_FEATURES');
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',21,[await f.cave('a',30800,-24790),await f.cave('b',31800,-24790)]),f.actor);
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',22,[{...await f.cave('node/11',32800,-24790),recordUrl:'https://www.openstreetmap.org/node/11'},
      {scope:'AREA',recordKey:'way/12',areaType:'EXPOSED_BEDROCK',location:await point(c,33800,-24790),footprint:await polygon(c,[33790,-24800,33810,-24780]),label:'Bare rock',recordUrl:'https://www.openstreetmap.org/way/12',scoreAdjustment:0,details:{natural:'bare_rock'}}]),f.actor);
    const browse=new RockdevBrowseV2Service(pool);
    for(const sort of ['PATH_ASC','GRADE_ASC','LAST_EDIT_DESC'] as const){
      const expected=await browse.page({records:'ALL',sort,limit:100,q:'Potential',characteristicFilters:[]});
      expect(expected.nodes).toHaveLength(4);
      for(const mode of ['TREE','FLAT'] as const){
        let cursor:string|undefined;const seen:string[]=[];
        do{const page=await browse.page({records:'CANDIDATES',mode,sort,limit:1,q:'Potential',characteristicFilters:[],...(cursor?{cursor}:{})});
          seen.push(...page.nodes.map(n=>n.nodeId));cursor=page.nextCursor??undefined;
        }while(cursor);
        expect(seen).toEqual(expected.nodes.map(n=>n.nodeId));
      }
    }
    expect((await browse.page({records:'CANDIDATES',q:'exposed',characteristicFilters:[]})).nodes.map(n=>n.name)).toEqual(['Potential exposed bedrock']);
    await f.enable('ESPELEO_PT',false);
    expect((await browse.page({records:'CANDIDATES',characteristicFilters:[]})).nodes).toHaveLength(2);
  }));

  it('stores bare-rock areas with their type and never as boulders',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('OSM_FEATURES');
    const footprint=await polygon(c,[30700,-24900,30760,-24840]);
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',5,[{scope:'AREA',recordKey:'way/7',areaType:'EXPOSED_BEDROCK',
      location:await point(c,30730,-24870),footprint,label:'Bare rock',recordUrl:'https://www.openstreetmap.org/way/7',scoreAdjustment:0,details:{natural:'bare_rock'}}]),f.actor);
    const [area]=await f.current();
    expect(area!.payload).toMatchObject({areaType:'EXPOSED_BEDROCK'});
    expect((await c.query("SELECT kind,rockdev.discovery_area_type(kind,payload) type FROM rockdev.discovery_candidates WHERE source_record_key='way/7'")).rows)
      .toEqual([{kind:'SCOUTING_AREA',type:'EXPOSED_BEDROCK'}]);
  }));

  it('publishes an OpenStreetMap cliff stretch as a cliff opportunity outlined around its line',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('OSM_FEATURES');
    const [a,b]=[await point(c,30700,-24900),await point(c,30700,-24700)];
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',6,[{scope:'CLIFF',recordKey:'way/8#0',location:await point(c,30700,-24800),
      line:{type:'LineString',coordinates:[a.coordinates,b.coordinates]},label:'Falésia',recordUrl:'https://www.openstreetmap.org/way/8',scoreAdjustment:0,details:{natural:'cliff'}}]),f.actor);
    const rows=(await c.query(`SELECT kind,GeometryType(footprint) shape,round(ST_Area(footprint::geography)) area,
      ST_DWithin(location::geography,ST_GeomFromGeoJSON($1)::geography,1) on_line FROM rockdev.discovery_candidates WHERE source_record_key='way/8#0'`,
      [JSON.stringify({type:'LineString',coordinates:[a.coordinates,b.coordinates]})])).rows;
    // A 200 m stretch widened 10 m on each side: about 4,300 m² with its rounded ends.
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({kind:'POTENTIAL_CLIFF',shape:'POLYGON',on_line:true});
    expect(Number(rows[0]!.area)).toBeGreaterThan(3_900);expect(Number(rows[0]!.area)).toBeLessThan(4_500);
    expect((await f.current())[0]!.payload).toMatchObject({origin:{pipeline:'OSM_FEATURES',label:'Falésia'}});
  }));
  it('skips geometry that is invalid or too large and keeps the other records',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const huge=await polygon(c,[0,0,5000,5000]);
    const result=await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',6,[
      {scope:'AREA',recordKey:'way/8',areaType:'EXPOSED_BEDROCK',location:await point(c,2500,2500),footprint:huge,
        label:'Too big',recordUrl:null,scoreAdjustment:0,details:{}},
      await f.cave('node/8',30800,-24790),
    ]),f.actor);
    expect(result).toMatchObject({created:true,candidates:1,skipped:1,skippedRecords:['way/8']});
    expect((await c.query('SELECT source_record_key FROM rockdev.discovery_candidates WHERE import_snapshot_id=$1',[result.snapshotId])).rows)
      .toEqual([{source_record_key:'node/8'}]);
  }));

  it('never takes the place lock while staging, activating, or queueing covered places',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    // Advisory locks survive the fixture's savepoint commits, so any place
    // lock taken during staging, activation, or a requeue batch is still held
    // when a second session tries it afterwards.
    const placeLockFree=async()=>{
      const other=new pg.Client({connectionString:(await readFile(file!,'utf8')).trim()});
      await other.connect();
      try {
        await other.query('BEGIN');
        return (await other.query<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0)) ok")).rows[0]!.ok;
      } finally { await other.query('ROLLBACK').catch(()=>undefined); await other.end(); }
    };
    const first=await f.cave('501',30800,-24790),second=await f.cave('502',31800,-24790);
    let duringStaging:boolean|undefined,duringQueue:boolean|undefined;
    const result=await importCandidateSnapshot(pool,{contract:'topomare.rockdev.candidate-import.v1',pipeline:'ESPELEO_PT',sourceSha256:sha(9),
      sourceUrl:'https://example.test/source',fetchedAt:new Date().toISOString(),recordCount:2},(async function*(){
      yield first; duringStaging=await placeLockFree(); yield second;
    })(),f.actor,{batchSize:1,onQueued:async()=>{duringQueue=await placeLockFree();}});
    expect(duringStaging).toBe(true);
    expect(duringQueue).toBe(true);
    expect(await placeLockFree()).toBe(true);
    expect(result).toMatchObject({created:true,candidates:2});
  }));

  it('requeues covered places on activation and again when the pipeline is saved',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const covered=await legacyBoulder(c,f.actor,'Covered boulder',await point(c,30800,-24790));
    const outside=await legacyBoulder(c,f.actor,'Outside boulder',await point(c,40000,-24790));
    await c.query("UPDATE rockdev.discovery_place_match_queue SET state='MATCHED' WHERE boulder_id=ANY($1::uuid[])",[[covered.placeId,outside.placeId]]);
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',8,[await f.cave('801',30800,-24790)]),f.actor);
    const state=async(id:string)=>(await c.query<{state:string}>('SELECT state FROM rockdev.discovery_place_match_queue WHERE boulder_id=$1',[id])).rows[0]!.state;
    expect(await state(covered.placeId)).toBe('QUEUED');
    expect(await state(outside.placeId)).toBe('MATCHED');
    await c.query("UPDATE rockdev.discovery_place_match_queue SET state='MATCHED' WHERE boulder_id=$1",[covered.placeId]);
    await f.enable('ESPELEO_PT');
    expect(await state(covered.placeId)).toBe('QUEUED');
    expect(await state(outside.placeId)).toBe('MATCHED');
  }));

  it('resumes an interrupted import without duplicating staged records',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const records=[await f.cave('901',30800,-24790),await f.cave('902',31800,-24790)];
    const source={contract:'topomare.rockdev.candidate-import.v1',pipeline:'ESPELEO_PT' as const,sourceSha256:sha(10),
      sourceUrl:'https://example.test/source',fetchedAt:new Date().toISOString(),recordCount:2};
    await expect(importCandidateSnapshot(pool,source,(async function*(){yield records[0]; throw Error('interrupted');})(),f.actor,{batchSize:1}))
      .rejects.toThrow('interrupted');
    const resumed=await importCandidateSnapshot(pool,source,records,f.actor,{batchSize:1});
    expect(resumed).toMatchObject({created:false,resumed:true,candidates:2,newObjects:1,skipped:0});
    expect((await c.query<{n:number}>('SELECT count(*)::int n FROM rockdev.candidate_import_snapshots WHERE pipeline=$1',['ESPELEO_PT'])).rows[0]!.n).toBe(1);
    expect((await c.query("SELECT source_record_key FROM rockdev.discovery_candidates WHERE pipeline='ESPELEO_PT' ORDER BY source_record_key")).rows)
      .toEqual([{source_record_key:'901'},{source_record_key:'902'}]);
  }));

  it('does not turn decisions about imported-only leads into scanner training labels',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('ESPELEO_PT');
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',7,[await f.cave('301',30800,-24790)]),f.actor);
    const [lead]=await f.current();
    await f.places.reviewDiscoveryCandidate(f.actor,lead!.id,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'BUSTED',name:'Not a climbing cave'});
    await applyUseFeedback(c,f.discovery.learning);
    expect((await c.query('SELECT state FROM rockdev.discovery_use_feedback WHERE object_id=$1',[lead!.object_id])).rows.map(r=>r.state)).toEqual(['UNUSABLE']);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_point_examples WHERE object_id=$1',[lead!.object_id])).rows[0].n).toBe(0);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_point_proposal_examples WHERE object_id=$1',[lead!.object_id])).rows[0].n).toBe(0);
    expect((await c.query('SELECT rockdev.discovery_object_label_policy($1) p',[lead!.object_id])).rows[0].p).toBe('NONE');
  }));
});

describe.skipIf(!file)('search-area find feedback',()=>{
  async function area(f:Awaited<ReturnType<typeof setup>>,c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0]){
    await f.enable('OSM_FEATURES');
    // A 100 m square with a 20 m hole in its centre.
    const footprint=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Difference(ST_MakeEnvelope(30700,-24900,30800,-24800,3763),
      ST_MakeEnvelope(30740,-24860,30760,-24840,3763)),4326),8)::jsonb g`)).rows[0].g;
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',11,[{scope:'AREA',recordKey:'way/11',areaType:'EXPOSED_BEDROCK',
      location:await point(c,30710,-24890),footprint,label:'Bare rock',recordUrl:null,scoreAdjustment:0,details:{}}]),f.actor);
    const [row]=await f.current();
    return {id:row!.id,object:row!.object_id};
  }
  const score=async(c:PoolClient,id:string)=>(await c.query<{score:number}>('SELECT score FROM rockdev.discovery_effective_candidate_read(NULL) WHERE id=$1',[id])).rows[0]!.score;
  const boulder=async(f:Awaited<ReturnType<typeof setup>>,c:PoolClient,x:number,y:number)=>legacyBoulder(c,f.actor,'Found boulder',await point(c,x,y));

  it('adds the configured increment for each boulder found inside the polygon, excluding holes and outside points, up to the cap',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool),a=await area(f,c,pool),baseline=await score(c,a.id);
    await boulder(f,c,30750,-24850);   // inside the hole
    await boulder(f,c,30900,-24850);   // outside
    expect(await score(c,a.id)).toBeCloseTo(baseline,6);
    await boulder(f,c,30720,-24880);
    expect(await score(c,a.id)).toBeCloseTo(baseline+.04,6);
    expect(await f.discovery.candidate(a.id)).toMatchObject({areaType:'EXPOSED_BEDROCK',areaFeedback:{geometryBasis:'FOOTPRINT',boulderCount:1}});
    for(const x of [30705,30710,30715,30725,30730,30735])await boulder(f,c,x,-24810);
    expect(await score(c,a.id)).toBeCloseTo(Math.min(1,baseline+.2),6);
    expect((await f.discovery.candidate(a.id))?.areaFeedback).toMatchObject({boulderCount:7,scoreContribution:.2});
  }));

  it('does not count busted boulders',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool),a=await area(f,c,pool),baseline=await score(c,a.id);
    const found=await boulder(f,c,30720,-24880);
    expect(await score(c,a.id)).toBeCloseTo(baseline+.04,6);
    await c.query('RESET ROLE');
    await c.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[found.placeId]);
    expect(await score(c,a.id)).toBeCloseTo(baseline,6);
  }));
});

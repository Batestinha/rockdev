import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {applyUseFeedback,discoveryFeedbackPolicy,discoveryFeedbackSettings,updateDiscoveryFeedbackSettings,admitRockfallArea} from '../src/rockdev/discovery-use-feedback.js';
import {retainDiscoverySource} from './retained-discovery-fixture.js';
import {recordPhysicalPosition,recordPhysicalStage} from '../src/rockdev/physical-place-stage.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function point(c:PoolClient,x:number,y:number){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326))::jsonb g',[x,y])).rows[0].g;}
async function polygon(c:PoolClient,b:number[]){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',b)).rows[0].g;}
async function fixture(run:(f:Awaited<ReturnType<typeof setup>>)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'rockdev-use-feedback-'));vi.stubEnv('ROCKDEV_DISCOVERY_DATA_ROOT',root);
  try{await discoveryDatabaseFixture(file!,async(c,pool)=>run(await setup(c,pool,root)));}finally{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
}
async function setup(c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0],root:string){
  const actor=randomUUID(),discovery=new DiscoveryService(pool);
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-use-feedback-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
  const places=new RockdevPlaceService(pool,{currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never);
  await c.query('SET LOCAL ROLE rockdev_api');
  // Learning fixtures have a retained photograph and an assessed position.
  // Unmeasured potential leads remain ineligible (area-learning tests).
  const establish=async(id:string)=>{
    const mutation=randomUUID();
    if((await c.query('SELECT standalone_lifecycle FROM rockdev.boulders WHERE id=$1',[id])).rows[0].standalone_lifecycle!=='BUSTED'){
      const upload=randomUUID(),submission=randomUUID(),blob=randomUUID(),sha=discoveryDigest(blob);
      await c.query('RESET ROLE');
      await c.query('INSERT INTO rockdev.climbing_media_bindings(id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
      await c.query(`INSERT INTO rockdev.media_blobs(id,object_key,sha256,byte_size,mime_type,width,height,verified_at)
        VALUES($1,$2,$3,100,'image/jpeg',10,10,clock_timestamp())`,[blob,`sha256/${sha.slice(0,2)}/${sha}`,sha]);
      await c.query(`INSERT INTO rockdev.photo_upload_intents(id,boulder_id,uploader_user_id,original_file_name,staged_object_key,
        expected_sha256,expected_byte_size,expected_mime_type,expected_width,expected_height,captured_at,expires_at,mutation_id,request_sha256)
        VALUES($1,$2,$3,'fixture.jpg',$4,$5,100,'image/jpeg',10,10,clock_timestamp(),clock_timestamp()+interval '1 hour',$6,$5)`,
        [upload,id,actor,`staged/rockdev/${upload}`,sha,randomUUID()]);
      await c.query(`INSERT INTO rockdev.photo_submissions(id,boulder_id,uploader_user_id,captured_at,source_kind,submitted_sha256,upload_intent_id)
        VALUES($1,$2,$3,clock_timestamp(),'DIRECT',$4,$5)`,[submission,id,actor,sha,upload]);
      await c.query(`INSERT INTO rockdev.protected_photos(submission_id,blob_id,uploader_user_id,canonical_pixel_sha256,pixel_decoder_sha256)
        VALUES($1,$2,$3,$4,$4)`,[submission,blob,actor,sha]);
      await c.query('SET LOCAL ROLE rockdev_api');
    }
    await c.query("UPDATE rockdev.boulders SET standalone_lifecycle=(CASE WHEN standalone_lifecycle='BUSTED' THEN 'BUSTED' ELSE 'DEVELOPMENT_ADVANCED' END)::rockdev.place_lifecycle,geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    await recordPhysicalPosition(c,actor,id,mutation,2);
    await recordPhysicalStage(c,pool,actor,id,mutation);
  };
  const bust=async(id:string)=>{
    await c.query('RESET ROLE');
    await c.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Fixture correction' WHERE boulder_id=$1 AND archived_at IS NULL",[id,actor]);
    await c.query('SET LOCAL ROLE rockdev_api');
    const current=(await places.detail(actor,id))!.place;
    return places.transition(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:current.aggregateRevision,lifecycle:'BUSTED'});
  };
  const create=async(x:number,y=-24787,featureKind='BOULDER')=>{
    const place=(await places.createBoulder(actor,{mutationId:randomUUID(),name:'Use feedback fixture',parentPlaceId:null,
      expectedParentAggregateRevision:null,featureKind,location:await point(c,x,y),positionSource:'MANUAL'})).place;
    await establish(place.placeId);
    return (await places.detail(actor,place.placeId))!.place;
  };
  const source=async(modality:'LIDAR'|'VISUAL'='LIDAR',bounds=[30784,-24896,30912,-24768])=>{
    const sourceId=randomUUID(),sourceBounds=[Math.floor(bounds[0]!/512)*512,Math.floor(bounds[1]!/512)*512,Math.ceil(bounds[2]!/512)*512,Math.ceil(bounds[3]!/512)*512],sha=discoveryDigest(sourceId);
    const result=await retainDiscoverySource(c,{sourceId,sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,
      analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:sha,byteSize:1,metricBounds:sourceBounds}]},
      modality,await polygon(c,sourceBounds));
    const bytes=Buffer.from(sourceId),rasterSha=createHash('sha256').update(bytes).digest('hex'),key=`discovery/artifacts/sha256/${rasterSha.slice(0,2)}/${rasterSha}`;
    await mkdir(join(root,'discovery/artifacts/sha256',rasterSha.slice(0,2)),{recursive:true});await writeFile(join(root,key),bytes);
    const sceneId=randomUUID(),empty={fullyReviewed:false,reviewedRegions:[],annotations:[]};
    await discovery.learning.registerScene({scene:{sceneId,areaId:'assigned',spatialGroup:'assigned',partition:'TRAIN',modality,sourceId,
      sourceSha256:result.sourceManifestSha256,annotationSha256:discoveryDigest(empty),raster:{key,sha256:rasterSha,byteSize:bytes.length,mediaType:'image/tiff'},
      window:{column:0,row:0,width:(bounds[2]!-bounds[0]!)*2,height:(bounds[3]!-bounds[1]!)*2},...empty},
      nativeCrs:'EPSG:3763',transform:[.5,0,bounds[0],0,-.5,bounds[3]],bounds:await polygon(c,bounds)});
    const job=(await c.query("SELECT id FROM rockdev.discovery_jobs WHERE payload->'terrain'->'source'->>'sourceId'=$1 OR payload->'imagery'->'source'->>'sourceId'=$1 ORDER BY id LIMIT 1",[sourceId])).rows[0].id;
    return {sceneId,sourceId,sourceSha:result.sourceManifestSha256,job};
  };
  const candidate=async(s:Awaited<ReturnType<typeof source>>,x:number,y=-24787,kind='BOULDER',score=.8,
    heightMetres=kind==='CLIFF_TO_APRON'?21:3)=>{
    const id=randomUUID(),object=randomUUID(),location=await point(c,x,y),footprint=await polygon(c,[x-1.5,y-1.5,x+1.5,y+1.5]);
    await c.query('INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,$2,ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4))',[object,kind,JSON.stringify(location),JSON.stringify(footprint)]);
    await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
      VALUES($1::uuid,$2,$3,$1::text,$4,'LIDAR','GEOMETRY',$5,$6,ST_GeomFromGeoJSON($7),ST_GeomFromGeoJSON($8),$9,$10,false)`,
      [id,object,s.job,kind,s.sourceId,s.sourceSha,JSON.stringify(location),JSON.stringify(footprint),score,JSON.stringify({score,metrics:{heightMetres},base:null,geology:{},geologicalGate:{decision:'NO_VETO'},exclusionReasons:[]})]);
    return {id,object,location};
  };
  const apply=()=>applyUseFeedback(c,discovery.learning);
  const state=async()=> (await c.query('SELECT state FROM rockdev.discovery_use_feedback ORDER BY updated_at')).rows.map(r=>r.state);
  return {c,pool,actor,places,discovery,source,candidate,create,establish,bust,apply,state};
}
describe.skipIf(!file)('learning from ordinary use',()=>{
  it('waits for source evidence, then records partial positives and later corrections once for LiDAR while rejecting retired imagery writes',async()=>fixture(async f=>{
    const p=await f.create(30803);await f.apply();expect(await f.state()).toEqual(['WAITING_SOURCE']);
    await expect(f.source('VISUAL')).rejects.toMatchObject({code:'scanner_retired'});
    const lidar=await f.source();await f.apply();expect(await f.state()).toEqual(['APPLIED']);
    for(const s of [lidar])expect((await f.discovery.learning.scene(s.sceneId))!.scene).toMatchObject({fullyReviewed:false,
      annotations:[{presence:true,kind:'BOULDER',geometry:'POINT',origin:'PLACE_FEEDBACK',revision:2}]});
    await f.apply();expect((await f.discovery.learning.scene(lidar.sceneId))!.revision).toBe(1);
    await f.bust(p.placeId);
    await f.apply();for(const s of [lidar])expect((await f.discovery.learning.scene(s.sceneId))!.scene.annotations).toMatchObject([{presence:false,revision:3}]);
    expect((await f.c.query('SELECT count(*)::int n FROM rockdev.discovery_scene_annotations')).rows[0].n).toBe(2);
  }));
  it('associates one containing candidate once, keeps distinct blocks, and makes the manual distance configurable',async()=>fixture(async f=>{
    const s=await f.source(),detected=await f.candidate(s,30803);
    const same=await f.create(30803),ambiguous=await f.create(30807),missed=await f.create(30813);
    expect((await f.c.query('SELECT object_id FROM rockdev.discovery_place_matches WHERE boulder_id=$1',[same.placeId])).rows[0].object_id).toBe(detected.object);
    await f.apply();expect(await f.state()).toEqual(expect.arrayContaining(['APPLIED','NEAR_CANDIDATE','APPLIED']));
    let annotations=(await f.discovery.learning.scene(s.sceneId))!.scene.annotations;
    expect(annotations).toHaveLength(2);expect(new Set(annotations.map(a=>a.objectId)).size).toBe(2);
    const settings=await discoveryFeedbackSettings(f.c);
    expect(settings.policy.manualMatchDistanceMetres).toBe(5);
    await updateDiscoveryFeedbackSettings(f.pool,f.actor,{expectedRevision:settings.revision,policy:{...settings.policy,manualMatchDistanceMetres:2}});
    await f.apply();annotations=(await f.discovery.learning.scene(s.sceneId))!.scene.annotations;expect(annotations).toHaveLength(3);
    expect(ambiguous.placeId).not.toBe(missed.placeId);
    await expect(updateDiscoveryFeedbackSettings(f.pool,f.actor,{expectedRevision:settings.revision,policy:settings.policy})).rejects.toThrow(/changed/);
  }));
  it('learns accepted and busted candidates through ordinary place review, and keeps a later correction on the same object',async()=>fixture(async f=>{
    const s=await f.source(),a=await f.candidate(s,30803),b=await f.candidate(s,30823);
    for(const [candidate,lifecycle] of [[a,'POTENTIAL_UNVISITED'],[b,'BUSTED']] as const){
      await f.places.reviewDiscoveryCandidate(f.actor,candidate.id,{requestId:randomUUID(),expectedObservationRevision:0,name:'Reviewed candidate',lifecycle});
      const place=(await f.c.query('SELECT place_id FROM rockdev.discovery_place_reviews WHERE object_id=$1',[candidate.object])).rows[0].place_id;
      await f.establish(place);
    }
    await f.apply();const scene=(await f.discovery.learning.scene(s.sceneId))!;
    expect(scene.scene.annotations.map(a=>a.presence).sort()).toEqual([false,true]);
    const accepted=(await f.c.query('SELECT place_id FROM rockdev.discovery_place_reviews WHERE object_id=$1',[a.object])).rows[0].place_id;
    await f.bust(accepted);
    await f.apply();
    const corrected=(await f.discovery.learning.scene(s.sceneId))!;
    expect(corrected.revision).toBe(scene.revision+1);
    expect(corrected.scene.annotations).toHaveLength(2);
    expect(corrected.scene.annotations.map(annotation=>annotation.presence)).toEqual([false,false]);
  }));
  it('handles simultaneous corrections without leaving each other stale',async()=>fixture(async f=>{
    const a=await f.create(30803),b=await f.create(30823),s=await f.source();await f.apply();
    for(const p of [a,b])await f.bust(p.placeId);
    await f.apply();const annotations=(await f.discovery.learning.scene(s.sceneId))!.scene.annotations;
    expect(annotations).toHaveLength(2);expect(annotations.every(a=>!a.presence&&a.revision===3)).toBe(true);
  }));
  it('reserves ordinary feedback in a held-out geographic area for evaluation',async()=>fixture(async f=>{
    let group=0;while(parseInt(discoveryDigest(`EPSG:3763:${group}:-5`).slice(0,8),16)%100<85)group++;
    const x=group*5000+100,bounds=[x,-24900,x+128,-24772];
    await f.create(x+20,-24800);const source=await f.source('LIDAR',bounds);await f.apply();
    expect((await f.discovery.learning.scene(source.sceneId))!.scene).toMatchObject({partition:'TEST',fullyReviewed:false,annotations:[{geometry:'POINT',origin:'PLACE_FEEDBACK',presence:true}]});
    expect((await f.discovery.learning.status()).find(r=>r.modality==='LIDAR')!.positives).toBe(0);
  }));
  it('bounds national candidate reads without recomputing rockfall spacing',async()=>fixture(async f=>{
    const source=await f.source(),seed=await f.candidate(source,30803,-24787,'CLIFF_TO_APRON');
    await f.c.query(`WITH locations AS (
      SELECT md5('rockfall-scale-'||i)::uuid id,ST_Transform(ST_SetSRID(ST_Point(50000+(i%100)*20,50000+floor(i/100)*20),3763),4326) location
      FROM generate_series(1,4000) i
    ), objects AS (
      INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
      SELECT id,'CLIFF_TO_APRON',location,ST_Buffer(location::geography,1.5)::geometry FROM locations RETURNING *
    ) INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
      SELECT o.id,o.id,c.job_id,o.id::text,c.kind,c.modality,c.engine,c.source_id,c.source_sha256,o.location,o.footprint,c.score,c.payload,false
      FROM objects o CROSS JOIN rockdev.discovery_candidates c WHERE c.id=$1`,[seed.id]);
    await f.c.query('RESET ROLE');await f.c.query('ANALYZE rockdev.discovery_objects');await f.c.query('ANALYZE rockdev.discovery_candidates');await f.c.query('SET LOCAL ROLE rockdev_api');
    await f.c.query("SET LOCAL statement_timeout='5s'");
    const result=(await f.c.query('SELECT count(*)::int total,count(*) FILTER(WHERE NOT excluded)::int visible FROM rockdev.discovery_effective_candidates')).rows[0];
    expect(result).toEqual({total:4001,visible:4001});
  }),15000);
  it('allows a rescan to replace old search evidence while retaining spacing within the new scan',async()=>fixture(async f=>{
    const source=await f.source(),old=await f.candidate(source,30803,-24787,'CLIFF_TO_APRON');
    const job=randomUUID(),key=discoveryDigest(job);
    await f.c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,state)
      SELECT $1,$2,kind,payload,$2,territory,priority,'RUNNING' FROM rockdev.discovery_jobs WHERE id=$3`,[job,key,source.job]);
    const policy=await discoveryFeedbackPolicy(f.c);
    expect(await admitRockfallArea(f.c,old.location,job,policy)).toBe(true);
    await f.candidate({...source,job},30803,-24787,'CLIFF_TO_APRON');
    expect(await admitRockfallArea(f.c,await point(f.c,30823,-24787),job,policy)).toBe(false);
    expect(await admitRockfallArea(f.c,old.location,randomUUID(),policy)).toBe(false);
  }));
  it('keeps rockfall searches 50 m away from direct detector candidates',async()=>fixture(async f=>{
    const source=await f.source();await f.candidate(source,30803);
    const policy=await discoveryFeedbackPolicy(f.c);
    expect(policy.rockfallDirectExclusionMetres).toBe(50);
    expect(await admitRockfallArea(f.c,await point(f.c,30843,-24787),randomUUID(),policy)).toBe(false);
    expect(await admitRockfallArea(f.c,await point(f.c,30854,-24787),randomUUID(),policy)).toBe(true);
  }));
  it('prunes stored rockfall proposals by the generation rules and counts later physical boulder finds only',async()=>fixture(async f=>{
    await f.create(30802);const s=await f.source(),a=await f.candidate(s,30803,-24787,'CLIFF_TO_APRON',.8),near=await f.candidate(s,30823,-24787,'CLIFF_TO_APRON',.7);
    const far=await f.candidate(s,30903,-24787,'CLIFF_TO_APRON');await f.candidate(s,30913);
    const tooShort=await f.candidate(s,31103,-24787,'CLIFF_TO_APRON',.9,20);
    const policy=await discoveryFeedbackPolicy(f.c);
    expect(await admitRockfallArea(f.c,await point(f.c,30813,-24787),randomUUID(),policy)).toBe(false);
    expect(await admitRockfallArea(f.c,await point(f.c,31103,-24787),randomUUID(),policy)).toBe(true);
    await f.c.query('RESET ROLE');
    await f.c.query(await readFile(new URL('../../../db/migrations/152_generate_rockfall_candidates_once.sql',import.meta.url),'utf8'));
    await f.c.query('SET LOCAL ROLE rockdev_api');
    const rows=(await f.c.query('SELECT object_id,excluded,exclusion_reasons FROM rockdev.discovery_effective_candidate_read($1)',[[a.object,near.object,far.object,tooShort.object]])).rows;
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({object_id:a.object,excluded:false,exclusion_reasons:[]});
    expect((await f.c.query('SELECT id FROM rockdev.discovery_candidates WHERE id=ANY($1::uuid[])',[[near.id,far.id,tooShort.id]])).rowCount).toBe(0);
    const boulder=await f.create(30810);await f.create(30815,-24787,'BOULDER');await f.create(31100);
    const read=async()=>(await f.c.query('SELECT rockdev.discovery_rockfall_feedback($1) feedback',[a.object])).rows[0].feedback;
    expect(await read()).toEqual({radiusMetres:50,boulderCount:2,scoreContribution:.08});
    await f.bust(boulder.placeId);
    expect(await read()).toEqual({radiusMetres:50,boulderCount:1,scoreContribution:.04});
    const search=await f.places.reviewDiscoveryCandidate(f.actor,a.id,{requestId:randomUUID(),expectedObservationRevision:0,name:'Search here',lifecycle:'POTENTIAL_UNVISITED'});
    expect(search.place.kind).toBe('SEARCH_AREA');
    expect((await f.c.query('SELECT 1 FROM rockdev.discovery_use_feedback WHERE object_id=$1',[a.object])).rowCount).toBe(0);
  }));
});

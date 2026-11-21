import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {configureDiscoverySource,requestDiscoveryImport,commandDiscoveryImport,toggleDiscoverySource,discoverySources} from '../src/rockdev/discovery-source-service.js';
import {runDiscoveryImport} from '../src/rockdev/discovery-import-worker.js';
import {useActiveGeographyProfile} from '../src/rockdev/geography-profile.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const document=(name='Imported point')=>({type:'FeatureCollection',features:[
  {type:'Feature',id:'point-1',properties:{name},geometry:{type:'Point',coordinates:[-9.08,38.44]}},
  {type:'Feature',id:'area-1',properties:{name:'Imported area with a hole'},geometry:{type:'Polygon',coordinates:[
    [[-9.085,38.44],[-9.084,38.44],[-9.084,38.441],[-9.085,38.441],[-9.085,38.44]],
    [[-9.0846,38.4404],[-9.0846,38.4406],[-9.0844,38.4406],[-9.0844,38.4404],[-9.0846,38.4404]],
  ]}},
]});
describe.skipIf(!file)('managed discovery sources against isolated PostGIS',()=>{
  it('reports detector and importer capabilities with zero candidates, following empty import configuration changes',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-capabilities-test-'));
    console.info(JSON.stringify({owner:'discovery-source-capabilities-test',root,removalCondition:'test finally'}));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates')).rows[0].n).toBe(0);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.current_scanner_detector_activations')).rows[0].n).toBe(0);
      await c.query("UPDATE rockdev.candidate_pipelines SET enabled=true WHERE key IN ('OSM_FEATURES','ESPELEO_PT')");
      await c.query('SET LOCAL ROLE rockdev_api');
      const classes=async(key:string)=>(await discoverySources(c)).sources.find(s=>s.key===key)?.candidateClasses;
      // LiDAR cannot find bare rock (user, 2026-11-12); it finds cliffs, and OpenStreetMap maps both bedrock and cliffs.
      expect(await classes('LIDAR_SCANNER')).toEqual(['MACHINE_BOULDER','COMPLEX_CLUSTER','ROCKFALL_RECEIVING','MACHINE_CLIFF']);
      expect(await classes('OSM_FEATURES')).toEqual(['MACHINE_BOULDER','EXPOSED_BEDROCK','MACHINE_CLIFF']);
      expect(await classes('ESPELEO_PT')).toEqual(['MACHINE_BOULDER']);
      const {key}=await configureDiscoverySource(pool,actor,{requestId:randomUUID(),expectedRevision:0,label:'Empty survey',attribution:'Fixture',referenceUrl:null});
      expect(await classes(key)).toEqual(['MACHINE_BOULDER','UNCLASSIFIED']);
      const run=async(jobId:string)=>{
        await c.query('SET LOCAL ROLE rockdev_operator');
        await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),jobId,signal:new AbortController().signal});
        await c.query('SET LOCAL ROLE rockdev_api');
      };
      for(const areaType of ['COMPLEX_CLUSTER','EXPOSED_BEDROCK']){
        const {id}=await requestDiscoveryImport(pool,actor,key,{requestId:randomUUID(),expectedRevision:1,fileName:'empty.geojson',
          document:{type:'FeatureCollection',features:[]},mapping:{areaType}});
        await run(id);
        await commandDiscoveryImport(pool,actor,id,'activate',{requestId:randomUUID(),expectedRevision:1});await run(id);
        expect(await classes(key)).toEqual(['MACHINE_BOULDER',areaType]);
        expect((await discoverySources(c)).sources.find(s=>s.key===key)?.activeSnapshot?.records).toBe(0);
      }
      const toggle=await toggleDiscoverySource(pool,actor,key,{requestId:randomUUID(),expectedRevision:1,enabled:false});await run(toggle.id);
      expect(await classes(key)).toEqual([]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates')).rows[0].n).toBe(0);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
  it('stages, previews, explicitly activates, updates and disables a custom source without losing reviewed evidence',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-test-'));
    console.info(JSON.stringify({owner:'discovery-sources-test',root,removalCondition:'test finally'}));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();
      await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-source-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await c.query('SET LOCAL ROLE rockdev_api');
      const configuration={requestId:randomUUID(),expectedRevision:0,label:'Field survey',attribution:'Survey contributors',referenceUrl:null};
      const source=await configureDiscoverySource(pool,actor,configuration);
      expect(await configureDiscoverySource(pool,actor,configuration)).toEqual(source);
      const input={requestId:randomUUID(),expectedRevision:1,fileName:'survey.geojson',document:document(),mapping:{}};
      const first=await requestDiscoveryImport(pool,actor,source.key,input);
      expect(await requestDiscoveryImport(pool,actor,source.key,input)).toEqual(first);
      const run=async()=>{await c.query('SET LOCAL ROLE rockdev_operator');
        await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),signal:new AbortController().signal});await c.query('SET LOCAL ROLE rockdev_api');};
      const job=async(id:string)=>(await c.query('SELECT * FROM rockdev.discovery_import_jobs WHERE id=$1',[id])).rows[0];
      await run();expect(await job(first.id)).toMatchObject({state:'PREVIEW',failure:null,preview:{added:2,changed:0,invalid:0}});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.candidate_import_activations WHERE pipeline=$1',[source.key])).rows[0].n).toBe(0);
      const staged=(await c.query('SELECT id,object_id,kind FROM rockdev.discovery_candidates WHERE pipeline=$1 ORDER BY kind',[source.key])).rows;
      expect(await new DiscoveryService(pool).candidate(staged[0]!.id)).toBeUndefined();
      expect((await discoverySources(c)).sources.find(s=>s.key===source.key)?.candidateClasses).toEqual(['MACHINE_BOULDER','UNCLASSIFIED']);
      const activate={requestId:randomUUID(),expectedRevision:1};
      await commandDiscoveryImport(pool,actor,first.id,'activate',activate);
      expect((await job(first.id)).state).toBe('ACTIVATING');await run();
      expect(await job(first.id)).toMatchObject({state:'ACTIVE',failure:null});
      const area=await new DiscoveryService(pool).candidate(staged[1]!.id);
      expect(area).toMatchObject({areaType:'UNCLASSIFIED',pipeline:source.key});
      expect(area!.footprint.coordinates).toHaveLength(2);
      expect((await c.query('SELECT ST_Contains(footprint,location) inside FROM rockdev.discovery_candidates WHERE id=$1',[staged[1]!.id])).rows[0].inside).toBe(true);
      const places=new RockdevPlaceService(pool,{currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never);
      // Any human review retains the evidence. Busted: an Early boulder needs its first active photo (the boulder rule), and
      // this legacy review path stores no photo.
      await places.reviewDiscoveryCandidate(actor,staged[0]!.id,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'BUSTED',name:'Reviewed point'});
      const second=await requestDiscoveryImport(pool,actor,source.key,{...input,requestId:randomUUID(),document:document('Updated point')});
      await run();expect(await job(second.id)).toMatchObject({state:'PREVIEW',preview:{added:0,changed:1,unchanged:1,removed:0}});
      await commandDiscoveryImport(pool,actor,second.id,'activate',{requestId:randomUUID(),expectedRevision:1});await run();
      expect((await c.query('SELECT DISTINCT object_id FROM rockdev.discovery_candidates WHERE pipeline=$1',[source.key])).rows).toHaveLength(2);
      expect((await discoverySources(c)).sources.find(s=>s.key===source.key)?.candidateClasses?.sort()).toEqual(['MACHINE_BOULDER','UNCLASSIFIED']);
      await toggleDiscoverySource(pool,actor,source.key,{requestId:randomUUID(),expectedRevision:1,enabled:false});await run();
      expect((await c.query('SELECT * FROM rockdev.discovery_import_evidence_read($1)',[[staged[0]!.object_id]])).rows.length).toBeGreaterThan(0);
      expect((await c.query('SELECT * FROM rockdev.discovery_import_evidence_read($1)',[[staged[1]!.object_id]])).rows).toHaveLength(0);
      expect((await discoverySources(c)).sources.find(s=>s.key===source.key)).toMatchObject({enabled:false,revision:2,candidateClasses:[]});
      expect(await readdir(join(root,'candidate-imports'))).toEqual([]);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
  it('reports malformed records and refuses activation while preserving the current snapshot',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-invalid-test-'));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();await c.query('SET LOCAL ROLE rockdev_api');
      const {key}=await configureDiscoverySource(pool,actor,{requestId:randomUUID(),expectedRevision:0,label:'Invalid sample',attribution:'Fixture',referenceUrl:null});
      const doc=document();doc.features.push({...doc.features[0]!});
      const {id}=await requestDiscoveryImport(pool,actor,key,{requestId:randomUUID(),expectedRevision:1,fileName:'invalid.geojson',document:doc,mapping:{}});
      await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),signal:new AbortController().signal});
      expect((await c.query('SELECT state,preview FROM rockdev.discovery_import_jobs WHERE id=$1',[id])).rows[0])
        .toMatchObject({state:'PREVIEW',preview:{invalid:1}});
      await expect(commandDiscoveryImport(pool,actor,id,'activate',{requestId:randomUUID(),expectedRevision:1})).rejects.toMatchObject({code:'discovery_import_preview'});
      expect((await c.query('SELECT * FROM rockdev.candidate_import_activations WHERE pipeline=$1',[key])).rows).toEqual([]);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
  it('retries a provider failure, requires activation, and rejects an obsolete preview',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-retry-test-'));
    console.info(JSON.stringify({owner:'discovery-sources-test',root,removalCondition:'test finally'}));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();await c.query('SET LOCAL ROLE rockdev_api');
      const source=(await discoverySources(c)).sources.find(s=>s.key==='ESPELEO_PT')!;
      let revision=source.revision;
      const run=async(jobId:string,fetcher:typeof fetch)=>{
        await c.query('SET LOCAL ROLE rockdev_operator');
        await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),jobId,fetch:fetcher,signal:new AbortController().signal});
        await c.query('SET LOCAL ROLE rockdev_api');
      };
      const provider=(name:string)=>async()=>new Response(`<kml><Document><Placemark><name>${name}</name><type>cave</type><id_ref>11</id_ref>
        <Point><coordinates>-8.8,39.5,0</coordinates></Point></Placemark></Document></kml>`);
      if(!source.enabled){const toggle=await toggleDiscoverySource(pool,actor,source.key,{requestId:randomUUID(),expectedRevision:revision,enabled:true});
        revision++;await run(toggle.id,provider('unused'));}
      const input={requestId:randomUUID(),expectedRevision:revision};
      const first=await requestDiscoveryImport(pool,actor,source.key,input);
      await expect(requestDiscoveryImport(pool,actor,source.key,{...input,expectedRevision:revision+1}))
        .rejects.toMatchObject({code:'discovery_source_conflict'});
      await run(first.id,async()=>new Response('Unavailable',{status:503}));
      expect((await c.query('SELECT state,failure FROM rockdev.discovery_import_jobs WHERE id=$1',[first.id])).rows[0])
        .toMatchObject({state:'FAILED',failure:'Source returned HTTP 503.'});
      await commandDiscoveryImport(pool,actor,first.id,'retry',{requestId:randomUUID(),expectedRevision:revision});
      await run(first.id,provider('First cave'));
      expect((await c.query('SELECT state FROM rockdev.discovery_import_jobs WHERE id=$1',[first.id])).rows[0].state).toBe('PREVIEW');
      expect((await c.query('SELECT 1 FROM rockdev.candidate_import_activations WHERE pipeline=$1',[source.key])).rows).toEqual([]);
      const second=await requestDiscoveryImport(pool,actor,source.key,{requestId:randomUUID(),expectedRevision:revision});
      await run(second.id,provider('Updated cave'));
      const activate={requestId:randomUUID(),expectedRevision:revision};
      await commandDiscoveryImport(pool,actor,second.id,'activate',activate);
      expect(await commandDiscoveryImport(pool,actor,second.id,'activate',activate)).toEqual(second);
      await run(second.id,provider('unused'));
      await expect(commandDiscoveryImport(pool,actor,first.id,'activate',{requestId:randomUUID(),expectedRevision:revision}))
        .rejects.toMatchObject({code:'discovery_import_stale'});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.candidate_import_activations WHERE pipeline=$1',[source.key])).rows[0].n).toBe(1);
      expect(await readdir(join(root,'candidate-imports'))).toEqual([]);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
  it('downloads the OSM extract that the active geography profile names, read from the database as the import process does',async()=>{
    // 11-12: job 093bda00 failed "OSM import source is not configured" because only the API process loaded the profile.
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-geography-test-'));
    console.info(JSON.stringify({owner:'discovery-sources-test',root,removalCondition:'test finally'}));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),osmUrl='https://osm.invalid/rockdev-import-process-test.osm.pbf';
      const shipped=JSON.parse(await readFile(resolve('../../ops/geography/portugal.json'),'utf8'));
      const body={...shipped,revision:'import-process-test',imports:{...shipped.imports,osmUrl}};
      await c.query('INSERT INTO rockdev.geography_profiles(id,revision,sha256,body) VALUES($1,$2,$3,$4)',[body.id,body.revision,'0'.repeat(64),JSON.stringify(body)]);
      await c.query(`INSERT INTO rockdev.geography_active_profile(singleton,profile_id,revision) VALUES(true,$1,$2)
        ON CONFLICT(singleton) DO UPDATE SET profile_id=excluded.profile_id,revision=excluded.revision`,[body.id,body.revision]);
      // What scripts/dataset-refresh.ts does before it runs the import.
      expect((await useActiveGeographyProfile(pool))?.imports?.osmUrl).toBe(osmUrl);
      await c.query("UPDATE rockdev.candidate_pipelines SET enabled=true WHERE key='OSM_FEATURES'");
      await c.query('SET LOCAL ROLE rockdev_api');
      const source=(await discoverySources(c)).sources.find(s=>s.key==='OSM_FEATURES')!;
      const job=await requestDiscoveryImport(pool,actor,source.key,{requestId:randomUUID(),expectedRevision:source.revision});
      const requested:string[]=[];
      await c.query('SET LOCAL ROLE rockdev_operator');
      await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),jobId:job.id,signal:new AbortController().signal,
        fetch:async url=>{requested.push(String(url));return new Response('Unavailable',{status:503});}});
      await c.query('SET LOCAL ROLE rockdev_api');
      expect(requested).toEqual([osmUrl+'.md5']);
      expect((await c.query('SELECT state,failure FROM rockdev.discovery_import_jobs WHERE id=$1',[job.id])).rows[0])
        .toMatchObject({state:'FAILED',failure:'OSM checksum unavailable.'});
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
  it('follows the extract alias to its dated file within the same origin, and refuses a redirect anywhere else',async()=>{
    // 11-13: Geofabrik's portugal-latest.osm.pbf is a 307 to portugal-261111.osm.pbf; job 093bda00 failed "fetch failed".
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-redirect-test-'));
    console.info(JSON.stringify({owner:'discovery-sources-test',root,removalCondition:'test finally'}));
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),latest='https://download.osm.invalid/europe/test-latest.osm.pbf',dated='https://download.osm.invalid/europe/test-261111.osm.pbf';
      const shipped=JSON.parse(await readFile(resolve('../../ops/geography/portugal.json'),'utf8'));
      const body={...shipped,revision:'redirect-test',imports:{...shipped.imports,osmUrl:latest}};
      await c.query('INSERT INTO rockdev.geography_profiles(id,revision,sha256,body) VALUES($1,$2,$3,$4)',[body.id,body.revision,'0'.repeat(64),JSON.stringify(body)]);
      await c.query(`INSERT INTO rockdev.geography_active_profile(singleton,profile_id,revision) VALUES(true,$1,$2)
        ON CONFLICT(singleton) DO UPDATE SET profile_id=excluded.profile_id,revision=excluded.revision`,[body.id,body.revision]);
      await useActiveGeographyProfile(pool);
      await c.query("UPDATE rockdev.candidate_pipelines SET enabled=true WHERE key='OSM_FEATURES'");
      const bytes=Buffer.from('not really a pbf'),md5=createHash('md5').update(bytes).digest('hex');
      const attempt=async(target:string)=>{
        await c.query('SET LOCAL ROLE rockdev_api');
        const source=(await discoverySources(c)).sources.find(s=>s.key==='OSM_FEATURES')!;
        const job=await requestDiscoveryImport(pool,actor,source.key,{requestId:randomUUID(),expectedRevision:source.revision});
        const requested:string[]=[];
        await c.query('SET LOCAL ROLE rockdev_operator');
        // The extractor is not installed here; reaching it proves the download and its checksum passed.
        await runDiscoveryImport(pool,{root,scripts:resolve('../../scripts'),jobId:job.id,signal:new AbortController().signal,python:'/bin/false',
          fetch:async(url,init)=>{const href=String(url);requested.push(href);expect(init?.redirect).toBe('manual');
            if(href===latest+'.md5')return new Response(`${md5}  test-latest.osm.pbf\n`);
            if(href===latest)return new Response(null,{status:307,headers:{location:target}});
            if(href===dated)return new Response(bytes);
            return new Response('Not found',{status:404});}});
        await c.query('SET LOCAL ROLE rockdev_api');
        const row=(await c.query('SELECT state,failure FROM rockdev.discovery_import_jobs WHERE id=$1',[job.id])).rows[0];
        return {row,requested};
      };
      const followed=await attempt('/europe/test-261111.osm.pbf');
      expect(followed.requested).toEqual([latest+'.md5',latest,dated]);
      expect(followed.row).toMatchObject({state:'FAILED',failure:'OSM extraction failed.'});
      const elsewhere=await attempt('https://elsewhere.invalid/test.osm.pbf');
      expect(elsewhere.requested).toEqual([latest+'.md5',latest]);
      expect(elsewhere.row).toMatchObject({state:'FAILED',failure:'Source redirected to another origin.'});
    });}finally{await rm(root,{recursive:true,force:true});}
  },60_000);
});

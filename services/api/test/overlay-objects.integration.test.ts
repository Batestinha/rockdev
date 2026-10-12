import {createHash,randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {canonicalJson,ICNF_OVERLAY_SOURCES,type OverlayObjectRef} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {installIcnfOverlays} from '../src/rockdev/overlay-registry.js';
import {overlayCatalog,searchOverlayFeatures,identifyOverlayObjects,resolveOverlayObject,previewOverlayObjects,overlayTile,
  geologyComponents} from '../src/rockdev/overlay-service.js';
import {claimScanningSourceRefresh,commandScanningSelection,completeScanningSourceRefresh,configureScanningSource,
  failScanningSourceRefresh,listScanningSelections,requestScanningSourceRefresh} from '../src/rockdev/scanning-selection-service.js';
import {scanningSourceSink} from '../src/rockdev/scanning-source-staging.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,receipt={kind:'FILE',name:'fixture.geojson',byteSize:1000,sha256:'a'.repeat(64)};
type Db=Parameters<Parameters<typeof discoveryDatabaseFixture>[1]>[0];
type Pool=Parameters<Parameters<typeof discoveryDatabaseFixture>[1]>[1];
async function fixture(c:Db,pool:Pool){
  const actor=randomUUID(),boundary=randomUUID(),sourceId=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,3072,2048,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(boundary),actor]);
  await configureScanningSource(pool,actor,{requestId:randomUUID(),expectedRevision:0,id:sourceId,key:'fixture.areas',label:'Fixture areas',
    adapter:{key:'geojson-http',kind:'STRUCTURED_FILE',config:{url:'https://example.org/areas'}},refreshDays:30,enabled:true});
  await c.query(`INSERT INTO rockdev.overlay_sources(source_id,definition,manifest_version,publication_allowed) VALUES($1,$2,1,true)`,
    [sourceId,JSON.stringify({...ICNF_OVERLAY_SOURCES[0],key:'fixture.areas',title:'Fixture areas'})]);
  const geometry=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Collect(ST_Difference(ST_MakeEnvelope(10,10,1526,1526,3763),
    ST_MakeEnvelope(510,510,1026,1026,3763)),ST_MakeEnvelope(2100,10,2200,100,3763)),4326))::jsonb g`)).rows[0].g;
  const features=[{id:'arrabida',name:'Parque Natural da Arrábida',geometry,properties:{tipo:'ZEC',classifica:'Parque Natural'}},
    {id:'point',name:'PEAP point',geometry:{type:'Point',coordinates:[-8.133108333333334,39.66825833333333]},properties:{}}];
  const refresh=async(items=features)=>{
    const snapshotId=randomUUID();await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId,expectedRevision:1,reason:'ON_DEMAND'});
    await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'fixture',acquiredAt:new Date().toISOString(),
      sha256:'a'.repeat(64),features:items,acquisition:receipt});return snapshotId;
  };
  const snapshotId=await refresh(),ref:OverlayObjectRef={kind:'SOURCE',sourceId,snapshotId,featureId:'arrabida'};
  return {actor,sourceId,snapshotId,ref,geometry,features,refresh};
}
describe.skipIf(!file)('versioned map objects and whole-cell selections',()=>{
  it('installs the manifest explicitly, idempotently, with ZIF disabled and no scan work',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query('SET LOCAL ROLE rockdev_api');
      expect((await overlayCatalog(c)).layers).toEqual([]);
      const previousSnapshots=(await c.query('SELECT count(*)::int n FROM rockdev.scanning_source_snapshots')).rows[0].n;
      const actor=randomUUID();await installIcnfOverlays(pool,actor);await installIcnfOverlays(pool,actor);
      const catalog=await overlayCatalog(c);expect(catalog.layers).toHaveLength(18);
      expect(catalog.layers.find(l=>l.key==='icnf.zif')).toMatchObject({status:'RIGHTS_REVIEW',snapshotId:null,tiles:null});
      expect(catalog.layers.filter(l=>l.key!=='icnf.zif').every(l=>l.status==='PENDING'&&l.snapshotId===null&&l.tiles===null)).toBe(true);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_selections')).rows[0].n).toBe(0);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_source_snapshots')).rows[0].n).toBe(previousSnapshots);
      expect(catalog.layers.some(l=>/pdm|eem/i.test(l.key))).toBe(false);
      const layer=catalog.layers.find(l=>l.key==='icnf.rnap')!;
      await expect(configureScanningSource(pool,actor,{requestId:randomUUID(),id:layer.id,expectedRevision:1,key:layer.key,label:'RNAP',
        adapter:{key:'geojson-http',kind:'STRUCTURED_FILE',config:{url:'https://example.org/unrelated'}}})).rejects.toMatchObject({code:'overlay_source_configuration'});
    });
  });
  it('searches accents, identifies overlaps, previews holes and disconnected pieces, deduplicates cells and pins provenance',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool);await c.query('SET LOCAL ROLE rockdev_api');
      const search=await searchOverlayFeatures(c,{q:'arrabida'});expect(search.items).toHaveLength(1);expect(search.items[0]!.designation).toBe('ZEC');
      expect((await searchOverlayFeatures(c,{q:'parque natural da arrabida'})).items).toHaveLength(1);
      const point=(await c.query('SELECT ST_X(g) x,ST_Y(g) y FROM(SELECT ST_Transform(ST_SetSRID(ST_MakePoint(100,100),3763),4326) g) p')).rows[0];
      const hits=await identifyOverlayObjects(c,{coordinate:[point.x,point.y],layers:[{sourceId:f.sourceId,snapshotId:f.snapshotId}]});
      expect(hits.items.map(i=>i.ref)).toContainEqual(f.ref);
      const id=randomUUID();let result=await commandScanningSelection(pool,f.actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:'Objects'});
      result=await commandScanningSelection(pool,f.actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId:id,expectedRevision:1,cells:[{x:0,y:0}]});
      const preview=await previewOverlayObjects(c,{objects:[f.ref],selectionId:id,expectedRevision:result.selection.revision});
      expect(preview).toMatchObject({cellCount:9,newCellCount:8,outsideMainland:false,truncated:false});
      expect(preview.cells.some(cell=>cell.x===1&&cell.y===1)).toBe(false);
      expect(preview.cells.some(cell=>cell.x===4&&cell.y===0)).toBe(true);
      const command={action:'ADD_OBJECTS',requestId:randomUUID(),selectionId:id,expectedRevision:result.selection.revision,objects:[f.ref]};
      result=await commandScanningSelection(pool,f.actor,command);expect(result.selection).toMatchObject({cellCount:9,state:'DRAFT',sourceCount:1,featureCount:1});
      expect(await commandScanningSelection(pool,f.actor,command)).toEqual(result);
      await expect(commandScanningSelection(pool,f.actor,{...command,requestId:randomUUID()})).rejects.toMatchObject({code:'scanning_selection_revision_conflict'});
      expect((await c.query('SELECT reference,geometry_sha256 FROM rockdev.scanning_selection_objects WHERE selection_id=$1',[id])).rows)
        .toEqual([{reference:f.ref,geometry_sha256:preview.objects[0]!.geometrySha256}]);
      await f.refresh([{...f.features[0]!,name:'Updated boundary'}]);
      expect((await listScanningSelections(c,{})).items.find(s=>s.id===id)!.cellCount).toBe(9);
      expect((await resolveOverlayObject(c,f.ref)).detail.name).toBe('Parque Natural da Arrábida');
      const tile=await overlayTile(c,{sourceId:f.sourceId,snapshotId:f.snapshotId,z:0,x:0,y:0});expect(tile.length).toBeGreaterThan(0);
    });
  });
  it('rejects points for scanning and restricts every public geometry path when rights are held',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),point={...f.ref,featureId:'point'};
      expect((await resolveOverlayObject(c,point)).detail).toMatchObject({selectable:false,geometry:null});
      await expect(previewOverlayObjects(c,{objects:[point]})).rejects.toMatchObject({code:'overlay_object_not_polygon'});
      await c.query('UPDATE rockdev.overlay_sources SET publication_allowed=false WHERE source_id=$1',[f.sourceId]);
      expect((await searchOverlayFeatures(c,{})).items).toHaveLength(0);
      expect((await overlayCatalog(c)).layers[0]).toMatchObject({status:'RIGHTS_REVIEW',snapshotId:null,tiles:null});
      await expect(resolveOverlayObject(c,f.ref)).rejects.toMatchObject({code:'overlay_object_unavailable'});
      await expect(overlayTile(c,{sourceId:f.sourceId,snapshotId:f.snapshotId,z:0,x:0,y:0})).rejects.toMatchObject({code:'overlay_object_unavailable'});
    });
  });
  it('derives geological components within a mapped feature, keeping holes and stable identities',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),parts=await geologyComponents(c,f.geometry);
      expect(parts).toHaveLength(2);expect(await geologyComponents(c,f.geometry)).toEqual(parts);
      const results=await c.query(`SELECT ST_Covers(ST_GeomFromEWKB($1),ST_Transform(ST_SetSRID(ST_MakePoint(768,768),3763),4326)) covers,
        ST_NumInteriorRings(ST_GeomFromEWKB($1)) holes`,[parts.find(p=>p.geometry.length===Math.max(...parts.map(p=>p.geometry.length)))!.geometry]);
      expect(results.rows[0]).toEqual({covers:false,holes:1});
      const adjacent=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Collect(ST_MakeEnvelope(0,0,512,512,3763),
        ST_MakeEnvelope(512,0,1024,512,3763)),4326))::jsonb g`)).rows[0].g;
      expect(await geologyComponents(c,adjacent)).toHaveLength(1);
    });
  });
  it('publishes staged batches only after count and digest validation and retains the active snapshot on failure',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool);await c.query('SET LOCAL ROLE rockdev_api');
      const next=randomUUID();await requestScanningSourceRefresh(pool,f.actor,{requestId:next,sourceId:f.sourceId,expectedRevision:1,reason:'ON_DEMAND'});
      const claim=(await claimScanningSourceRefresh(pool,['geojson-http']))!,sink=scanningSourceSink(pool,claim);
      await sink([f.features[0]!]);await sink([f.features[1]!]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_source_features WHERE snapshot_id=$1',[next])).rows[0].n).toBe(0);
      const normalizedSha256=createHash('sha256').update(f.features.map(v=>canonicalJson(v)+'\n').join('')).digest('hex');
      const complete={requestId:randomUUID(),snapshotId:next,claimToken:claim.claimToken,acquiredAt:new Date().toISOString(),sha256:'b'.repeat(64),
        features:[],staged:{featureCount:2,normalizedSha256},acquisition:receipt};
      await expect(completeScanningSourceRefresh(pool,f.actor,{...complete,staged:{featureCount:3,normalizedSha256}})).rejects.toMatchObject({code:'scanning_source_staging_incomplete'});
      expect((await overlayCatalog(c)).layers[0]!.snapshotId).toBe(f.snapshotId);
      await completeScanningSourceRefresh(pool,f.actor,complete);
      expect((await overlayCatalog(c)).layers[0]!.snapshotId).toBe(next);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1',[next])).rows[0].n).toBe(0);
      const failed=randomUUID();await requestScanningSourceRefresh(pool,f.actor,{requestId:failed,sourceId:f.sourceId,expectedRevision:1,reason:'ON_DEMAND'});
      await failScanningSourceRefresh(pool,f.actor,{requestId:randomUUID(),snapshotId:failed,failure:'Interrupted download'});
      expect((await overlayCatalog(c)).layers[0]).toMatchObject({status:'STALE',snapshotId:next,failure:'Interrupted download'});
    });
  });
});

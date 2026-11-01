import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {PoolClient} from 'pg';
import sharp from 'sharp';
import {GeographicSearchSnapshotSchema,RockdevMapCatalogV3Schema,nationalPackTiles,canonicalJson,type NationalMapPackPlan} from '@topomare/rockdev-contracts';
import {NationalTileService,planNationalMapPack} from '@topomare/rockdev-map-delivery';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {emptyMapLayers,emptyScanCoverage,rasterMapLayers} from '../../../scripts/tests/map-layer-fixture.js';
import {NationalMapPackWorker} from './national-worker.js';
const {trailRoutingGraph:retired,...catalog}=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(
  await readFile(new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
void retired;
const geography=GeographicSearchSnapshotSchema.parse({snapshotId:'staging-only-fixture',sourceUrl:'https://fixture.invalid/portugal.osm.pbf',
  sourceSha256:'a'.repeat(64),snapshotAt:'2026-09-13T20:21:20.000Z',license:'ODbL-1.0',attribution:'Fixture',territories:['MAINLAND','MADEIRA','AZORES']});
const roots:string[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const client={query:vi.fn(async()=>({rows:[],rowCount:0}))} as unknown as PoolClient;
function plan(maximumZoom=16){
  const request={schemaVersion:11 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
    bounds:{west:-8.65,south:41.1,east:-8.55,north:41.2},maximumZoom,sourceIds:['ortofotos','portugal-vector'],layerIds:['lneg-geological-sheets'],
    savedSectorIds:[],mapRevision:'7',presentation:{basemap:'PLAIN' as const,imageryPolicy:'resolution-first-v1' as const,localPublicationRevision:'7'}};
  return planNationalMapPack(catalog,request,randomUUID(),'2026-10-09T19:00:00.000Z',geography,
    {...emptyMapLayers,revision:'7',layers:rasterMapLayers.layers.filter(layer=>layer.kind==='GEOLOGY').map(layer=>({...layer,offlineAllowed:true}))},emptyScanCoverage,
    {revision:'7',releaseId:randomUUID(),manifestSha256:'b'.repeat(64),contextSha256:'c'.repeat(64),contextBytes:500,assets:[]},undefined,
    {policy:'resolution-first-v1',localPublicationRevision:'7',publications:[]});
}
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'rockdev-v11-staging-'));roots.push(root);
  const pixels=await sharp({create:{width:256,height:256,channels:4,background:'#648530'}}).png().toBuffer();
  const sources=[{sourceId:'dgt-ortofotos-2025',sourceVersion:'2025-rgb',origin:'CATALOG' as const}];
  const worker=()=>new NationalMapPackWorker({dataRoot:root,archiveRoot:root,diskReserveFraction:0,databaseUrl:'postgresql://unused',pollMilliseconds:5000,pmtilesExecutable:'/unused/no-command-needed'}) as unknown as {
    buildFile(client:PoolClient,plan:NationalMapPackPlan,index:number,output:string):Promise<boolean>};
  return {root,pixels,sources,worker};
}
describe('v11 native SQLite imagery checkpoint recovery',()=>{
  it('resumes only missing tiles with their frozen revision after an interrupted quantum',async()=>{
    const {root,pixels,sources,worker}=await fixture(),work=plan(),index=work.files.findIndex(file=>file.kind==='ORTHOPHOTO_MOSAIC');
    const calls:string[]=[],delivery=vi.spyOn(NationalTileService.prototype,'browserTile').mockImplementation(async(_id,_version,z,x,y,revision)=>{
      expect(revision).toBe('7');calls.push([z,x,y].join('/'));return {bytes:pixels,complete:true,resolvedSources:sources};
    });
    const output=join(root,`v11-${work.packId}-${index}.part`),staging=join(root,`v11-${work.packId}-tiles.part`);
    expect(await worker().buildFile(client,work,index,output)).toBe(false);expect(calls).toHaveLength(64);
    let allowance=3;
    delivery.mockImplementation(async(_id,_version,z,x,y,revision)=>{
      expect(revision).toBe('7');if(allowance--===0)throw Error('fixture interrupted provider');calls.push([z,x,y].join('/'));
      return {bytes:pixels,complete:true,resolvedSources:sources};
    });
    await expect(worker().buildFile(client,work,index,output)).rejects.toThrow('interrupted provider');
    const db=new DatabaseSync(staging,{readOnly:true});try{
      expect(db.prepare('SELECT count(*) n FROM tiles').get()?.n).toBe(67);
      expect(db.prepare('SELECT count(*) n FROM imagery_provenance p JOIN tiles t USING(z,x,y)').get()?.n).toBe(67);
    }finally{db.close();}
    delivery.mockImplementation(async(_id,_version,z,x,y)=>{calls.push([z,x,y].join('/'));return {bytes:pixels,complete:true,resolvedSources:sources};});
    expect(await worker().buildFile(client,work,index,output)).toBe(false);
    expect(calls).toHaveLength(131);expect(new Set(calls).size).toBe(131);
    const changed=structuredClone(work);changed.imagery!.localPublicationRevision='8';
    await expect(worker().buildFile(client,changed,index,output)).rejects.toThrow('Staged plan differs');
  });
  it('never checkpoints incomplete provider output and rejects tiles missing atomic provenance',async()=>{
    const {root,pixels,sources,worker}=await fixture(),work=plan(),index=work.files.findIndex(file=>file.kind==='ORTHOPHOTO_MOSAIC');
    const output=join(root,`v11-${work.packId}-${index}.part`),staging=join(root,`v11-${work.packId}-tiles.part`);
    const delivery=vi.spyOn(NationalTileService.prototype,'browserTile').mockResolvedValue({bytes:pixels,complete:false,resolvedSources:sources});
    await expect(worker().buildFile(client,work,index,output)).rejects.toThrow();
    const first=new DatabaseSync(staging,{readOnly:true});try{expect(first.prepare('SELECT count(*) n FROM tiles').get()?.n).toBe(0);}finally{first.close();}
    delivery.mockResolvedValue({bytes:pixels,complete:true,resolvedSources:sources});await worker().buildFile(client,work,index,output);
    const db=new DatabaseSync(staging);try{db.exec('DELETE FROM imagery_provenance WHERE rowid=(SELECT min(rowid) FROM imagery_provenance)');}finally{db.close();}
    const before=delivery.mock.calls.length;
    await expect(worker().buildFile(client,work,index,output)).rejects.toThrow('atomically recorded provenance');
    expect(delivery.mock.calls).toHaveLength(before);
  });
  it('regenerates a bounded proof after restart, retains its source staging, and detects byte corruption',async()=>{
    const {root,pixels,sources,worker}=await fixture(),work=plan(8),index=work.files.findIndex(file=>file.kind==='IMAGERY_PROVENANCE');
    const mosaic=work.files.find(file=>file.kind==='ORTHOPHOTO_MOSAIC')!,staging=join(root,`v11-${work.packId}-tiles.part`);
    const db=new DatabaseSync(staging),coordinates=nationalPackTiles(work.request.bounds,mosaic.minimumZoom!,mosaic.maximumZoom!);
    try{db.exec('CREATE TABLE tiles(z INTEGER,x INTEGER,y INTEGER,sha256 TEXT,data BLOB,PRIMARY KEY(z,x,y));CREATE TABLE imagery_provenance(z INTEGER,x INTEGER,y INTEGER,sources TEXT,PRIMARY KEY(z,x,y))');
      for(const [z,x,y] of coordinates){db.prepare('INSERT INTO tiles VALUES(?,?,?,?,?)').run(z,x,y,createHash('sha256').update(pixels).digest('hex'),pixels);
        db.prepare('INSERT INTO imagery_provenance VALUES(?,?,?,?)').run(z,x,y,canonicalJson(sources));}
    }finally{db.close();}
    const first=join(root,`v11-${work.packId}-${index}.part`),second=join(root,`v11-${work.packId}-${index+1}.part`);
    expect(await worker().buildFile(client,work,index,first)).toBe(true);
    expect(await worker().buildFile(client,work,index,second)).toBe(true);
    expect(await readFile(first)).toEqual(await readFile(second));expect((await stat(staging)).size).toBeGreaterThan(0);
    const proof=JSON.parse(await readFile(first,'utf8'));expect(proof.tiles).toHaveLength(coordinates.length);expect(proof.tiles[0].sources).toEqual(sources);
    const corrupted=new DatabaseSync(staging);try{corrupted.prepare('UPDATE tiles SET data=? WHERE rowid=(SELECT min(rowid) FROM tiles)').run(Buffer.from('corrupt'));}finally{corrupted.close();}
    await expect(worker().buildFile(client,work,index,join(root,`v11-${work.packId}-${index+2}.part`))).rejects.toThrow('staging digest changed');
  });
});

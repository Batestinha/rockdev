import {GEOLOGY_VECTOR_TILE_SQL,geologicalUnitColor} from '@topomare/rockdev-map-delivery';
import {publishedTileBounds} from '@topomare/rockdev-map-delivery';
import {GeologyDataReleaseSchema,RockTypeTileCoordinateSchema,type GeologyDataRelease,type LnegBoundsSchema,type RockTypeTileV1} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryDigest,discoveryFail,discoveryTransaction} from './discovery-support.js';
import {GeologySnapshot} from './geology-snapshot.js';
import type {LnegScale} from './lneg-ogc-coverage.js';
import {MemoryBoundedCache} from './memory-bounded-cache.js';

type Release={revision:string;packet:GeologyDataRelease};
export class PublishedGeologyService {
  private readonly snapshots=new Map<string,{snapshot:GeologySnapshot;readers:number}>();
  private readonly opening=new Map<string,Promise<GeologySnapshot>>();
  private readonly tileCache=new MemoryBoundedCache<RockTypeTileV1>(8*1024**2,128);
  private readonly pendingTiles=new Map<string,Promise<RockTypeTileV1>>();
  private readonly vectorCache=new MemoryBoundedCache<Buffer>(64*1024**2,512,30*60_000);
  private readonly pendingVectors=new Map<string,Promise<Buffer>>();
  private vectorActive=0;
  private readonly vectorWaiting:Array<()=>void>=[];
  private activeTiles=0;
  private readonly tileWaiting:Array<()=>void>=[];
  private pointActive=false;
  private readonly pointWaiting:Array<()=>void>=[];
  constructor(private readonly db:Pick<DatabasePool,'query'>,private readonly store=new DiscoveryArtifactStore()){}
  close(){for(const entry of this.snapshots.values())entry.snapshot.close();this.snapshots.clear();}
  async current(revision?:string):Promise<Release|null>{
    const result=revision?await this.db.query<{revision:string;manifest:unknown}>(
      'SELECT revision::text,manifest FROM rockdev.geology_data_releases WHERE revision=$1',[revision]):
      await this.db.query<{revision:string;manifest:unknown}>(`SELECT r.revision::text,r.manifest FROM rockdev.geology_data_activations a
        JOIN rockdev.geology_data_releases r ON r.id=a.release_id ORDER BY a.sequence DESC LIMIT 1`);
    const row=result.rows[0];return row?{revision:row.revision,packet:GeologyDataReleaseSchema.parse(row.manifest)}:null;
  }
  async read<T>(work:(snapshot:GeologySnapshot,release:Release)=>Promise<T>,revision?:string):Promise<T>{
    const release=await this.current(revision);
    if(!release)discoveryFail('geology_data_unavailable','A complete geology data release is required');
    const key=release.packet.artifact.sha256;
    let entry=this.snapshots.get(key);
    if(!entry){
      let pending=this.opening.get(key);
      if(!pending){pending=this.store.path(release.packet.artifact).then(path=>new GeologySnapshot(path));this.opening.set(key,pending);}
      try{const snapshot=await pending;entry=this.snapshots.get(key);
        if(!entry){entry={snapshot,readers:0};this.snapshots.set(key,entry);}
      }finally{this.opening.delete(key);}
    }
    entry.readers++;
    try{return await work(entry.snapshot,release);}finally{
      entry.readers--;
      for(const [old,value] of this.snapshots)if(this.snapshots.size>2&&old!==key&&!value.readers){value.snapshot.close();this.snapshots.delete(old);}
    }
  }
  async tile(raw:unknown,revision?:string){
    const coordinate=RockTypeTileCoordinateSchema.parse(raw),key=`${revision??'current'}:${coordinate.z}/${coordinate.x}/${coordinate.y}`;
    const prior=this.pendingTiles.get(key);if(prior)return prior;
    if(this.pendingTiles.size>=128)discoveryFail('geology_queue_full','Geology reads are busy; retry shortly');
    const work=(async()=>{
      if(this.activeTiles>=4)await new Promise<void>(resolve=>this.tileWaiting.push(resolve));else this.activeTiles++;
      try{return await this.read(async(snapshot,release)=>{
        const bound=`${release.packet.artifact.sha256}:${coordinate.z}/${coordinate.x}/${coordinate.y}`,hit=this.tileCache.get(bound);
        if(hit)return hit;
        const packet=await snapshot.tile(coordinate);
        this.tileCache.set(bound,packet,Buffer.byteLength(JSON.stringify(packet))*4);return packet;
      },revision);}finally{const next=this.tileWaiting.shift();if(next)next();else this.activeTiles--;}
    })();
    this.pendingTiles.set(key,work);
    try{return await work;}finally{this.pendingTiles.delete(key);}
  }
  async vectorTile(raw:unknown,revision?:string):Promise<Buffer>{
    const coordinate=RockTypeTileCoordinateSchema.parse(raw),{z,x,y}=coordinate;
    // Resolve "current" once, so an activation cannot mix revisions in a tile.
    const release=await this.current(revision);
    if(!release)discoveryFail('geology_data_unavailable','A complete geology data release is required');
    const key=`${release.packet.artifact.sha256}:${z}/${x}/${y}`,hit=this.vectorCache.get(key);if(hit)return hit;
    const pending=this.pendingVectors.get(key);if(pending)return pending;
    if(this.pendingVectors.size>=32)discoveryFail('geology_queue_full','Geology reads are busy; retry shortly');
    const work=(async()=>{
      if(this.vectorActive>=2)await new Promise<void>(resolve=>this.vectorWaiting.push(resolve));else this.vectorActive++;
      try{return await this.read(async snapshot=>{
        const [west,south,east,north]=publishedTileBounds(z,x,y),features=[];let bytes=0;
        // Display generalization is explicit by zoom; point inspection always
        // uses the finest source. Coarser coverage fills genuine source gaps.
        // One change of source only, at z12: the 1:1M and 1:200k maps disagree on about a fifth of the land.
        const minimumScale=z>=12?50000:200000;
        for(const scale of [1000000,200000,50000] as const){
          if(scale<minimumScale)continue;
          const coverage=await snapshot.forBounds({west,south,east,north},scale);
          for(const feature of coverage.features){
            const record={geometry:feature.geometry,...feature.unit,unitId:feature.unit.collectionId+':'+feature.unit.featureId,color:geologicalUnitColor(feature.unit)};
            bytes+=Buffer.byteLength(JSON.stringify(record));
            if(bytes>32*1024**2||features.length>=16000)discoveryFail('geology_vector_budget','Geology tile exceeds its source bound');
            features.push(record);
          }
        }
        if(!features.length){const empty=Buffer.alloc(0);this.vectorCache.set(key,empty,64);return empty;}
        const result=(await this.db.query<{bytes:Buffer}>(GEOLOGY_VECTOR_TILE_SQL,[JSON.stringify(features),z,x,y])).rows[0]!.bytes;
        if(result.length>4*1024**2)discoveryFail('geology_vector_budget','Geology tile exceeds its display bound');
        this.vectorCache.set(key,result,result.length+128);return result;
      },release.revision);}finally{const next=this.vectorWaiting.shift();if(next)next();else this.vectorActive--;}
    })();
    this.pendingVectors.set(key,work);try{return await work;}finally{this.pendingVectors.delete(key);}
  }
  async forPoint(coordinate:[number,number],revision?:string){
    if(this.pointWaiting.length>=128)discoveryFail('geology_queue_full','Geology reads are busy; retry shortly');
    if(this.pointActive)await new Promise<void>(resolve=>this.pointWaiting.push(resolve));else this.pointActive=true;
    try{return await this.read(async snapshot=>{
      const point=await snapshot.forPoint(coordinate);
      // Context responses need unit metadata. Do not retain full polygons in
      // every result while a multi-point request waits for its remaining reads.
      return {...point,features:point.features.map(({unit})=>({unit}))};
    },revision);}finally{const next=this.pointWaiting.shift();if(next)next();else this.pointActive=false;}
  }
  forBounds(bounds:z.infer<typeof LnegBoundsSchema>,scale:LnegScale){return this.read(snapshot=>snapshot.forBounds(bounds,scale));}
  outline(collectionId:string,featureId:string,revision?:string){return this.read(async snapshot=>snapshot.outline(collectionId,featureId),revision);}
}

export async function importGeologyDataRelease(pool:DatabasePool,raw:unknown,store=new DiscoveryArtifactStore()){
  const packet=GeologyDataReleaseSchema.parse(raw),{id,manifestSha256,...content}=packet;
  if(discoveryDigest(content)!==manifestSha256)throw Error('Geology release manifest checksum changed');
  await store.verify(packet.sourceEvidence);
  const path=await store.verify(packet.artifact),snapshot=new GeologySnapshot(path);
  try{snapshot.verify(packet);}finally{snapshot.close();}
  return discoveryTransaction(pool,async db=>{
    const prior=(await db.query<{revision:string;manifest_sha256:string}>(
      'SELECT revision::text,manifest_sha256 FROM rockdev.geology_data_releases WHERE id=$1',[id])).rows[0];
    if(prior){if(prior.manifest_sha256!==manifestSha256)throw Error('Geology release identity changed');return {id,revision:prior.revision,replayed:true};}
    const row=(await db.query<{revision:string}>(`INSERT INTO rockdev.geology_data_releases(id,manifest_sha256,manifest)
      VALUES($1,$2,$3) RETURNING revision::text`,[id,manifestSha256,JSON.stringify(packet)])).rows[0]!;
    return {id,revision:row.revision,replayed:false};
  });
}
export async function activateGeologyDataRelease(pool:DatabasePool,id:string,expectedPrevious?:string){
  return discoveryTransaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtext('rockdev-geology-data-activation'))");
    const release=(await db.query<{revision:string}>('SELECT revision::text FROM rockdev.geology_data_releases WHERE id=$1',[id])).rows[0];
    if(!release)throw Error('Geology release has not been retained');
    const current=(await db.query<{release_id:string}>('SELECT release_id FROM rockdev.geology_data_activations ORDER BY sequence DESC LIMIT 1')).rows[0];
    if(expectedPrevious!==undefined&&current?.release_id!==expectedPrevious&&current?.release_id!==id)throw Error('Active geology changed; reprepare the publication');
    if(current?.release_id!==id)await db.query('INSERT INTO rockdev.geology_data_activations(release_id) VALUES($1)',[id]);
    return {id,revision:release.revision};
  });
}

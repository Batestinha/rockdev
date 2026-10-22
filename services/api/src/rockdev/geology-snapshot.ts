import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {z} from 'zod';
import {geologyContains,LnegBoundsSchema,LnegUnitSchema,RockdevGeoJsonAreaSchema,
  RockTypeTileCoordinateSchema,RockTypeTileV1Schema,ROCK_TYPE_TAXONOMY_VERSION,
  type GeologyDataRelease,type RockTypeTileV1} from '@topomare/rockdev-contracts';
import {coverageBytes,type Coverage,type CoverageFeature,type LnegScale} from './lneg-ogc-coverage.js';
import {MemoryBoundedCache} from './memory-bounded-cache.js';

const Feature=z.object({unit:LnegUnitSchema,geometry:RockdevGeoJsonAreaSchema,
  bounds:z.tuple([z.number(),z.number(),z.number(),z.number()])}).strict();
const emptyPixels=Buffer.alloc(65536*4);for(let offset=3;offset<emptyPixels.length;offset+=4)emptyPixels[offset]=255;
const emptyIndex=sharp(emptyPixels,
  {raw:{width:256,height:256,channels:4}}).png().toBuffer().then(bytes=>bytes.toString('base64'));
export function geologyTileRange(bounds:readonly number[],z:number){
  const n=2**z,x=(lon:number)=>Math.max(0,Math.min(n-1,Math.floor((lon+180)/360*n))),
    y=(lat:number)=>Math.max(0,Math.min(n-1,Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n)));
  return {west:x(bounds[0]!),east:x(bounds[2]!),north:y(bounds[3]!),south:y(bounds[1]!)};
}
export class GeologySnapshot {
  readonly db:DatabaseSync;
  readonly observedAt:string;
  readonly bounds:number[];
  private readonly units=new MemoryBoundedCache<CoverageFeature>(32*1024**2,1024);
  constructor(path:string){
    this.db=new DatabaseSync(path,{readOnly:true});
    this.db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096; PRAGMA busy_timeout=5000');
    if(this.metadata('source_complete')!==true)throw Error('Geology source acquisition is incomplete');
    this.observedAt=z.string().datetime({offset:true}).parse(this.metadata('observed_at'));
    this.bounds=z.array(z.number()).length(4).parse(this.metadata('bounds'));
  }
  close(){this.db.close();}
  metadata(key:string):unknown {
    const row=this.db.prepare('SELECT value FROM metadata WHERE key=?').get(key);
    if(!row)throw Error(`Geology build metadata ${key} is missing`);
    return JSON.parse(String(row.value));
  }
  private decode(row:Record<string,unknown>):CoverageFeature {
    const key=String(row.id),hit=this.units.get(key);if(hit)return hit;
    const bytes=gunzipSync(row.packet as Uint8Array,{maxOutputLength:8*1024**2});
    const value=Feature.parse(JSON.parse(bytes.toString('utf8')));
    this.units.set(key,value,coverageBytes({observedAt:this.observedAt,features:[value]}));return value;
  }
  async forBounds(raw:unknown,scale:LnegScale):Promise<Coverage>{
    const b=LnegBoundsSchema.parse(raw);
    const rows=this.db.prepare(`SELECT u.id,u.packet FROM unit_bounds b JOIN units u ON u.id=b.id
      WHERE b.west<=? AND b.east>=? AND b.south<=? AND b.north>=? AND u.scale=?
      ORDER BY u.collection_id,u.feature_id LIMIT 16001`).all(b.east,b.west,b.north,b.south,scale);
    if(rows.length>16000)throw Error('Choose a smaller geology extent');
    let bytes=0;const features=rows.map(row=>{
      bytes+=(row.packet as Uint8Array).byteLength;
      if(bytes>32*1024**2)throw Error('Geology extent exceeds its compressed source bound');
      return this.decode(row);
    }).filter(f=>f.bounds[0]<=b.east&&f.bounds[2]>=b.west&&f.bounds[1]<=b.north&&f.bounds[3]>=b.south);
    return {observedAt:this.observedAt,features};
  }
  async forPoint(coordinate:[number,number]){
    const [lon,lat]=coordinate;
    for(const scale of [50000,200000,1000000] as const){
      const source=await this.forBounds({west:lon-0.0000001,east:lon+0.0000001,south:lat-0.0000001,north:lat+0.0000001},scale);
      const hits=source.features.filter(f=>geologyContains(coordinate,f.geometry));
      if(hits.length)return {observedAt:this.observedAt,scale,features:hits.slice(0,8)};
    }
    return {observedAt:this.observedAt,scale:null,features:[]};
  }
  outline(collectionId:string,featureId:string){
    const row=this.db.prepare('SELECT id,packet FROM units WHERE collection_id=? AND feature_id=?').get(collectionId,featureId);
    if(!row)throw Error('Retained geological unit is unavailable');
    const feature=this.decode(row);return {geometry:feature.geometry,name:feature.unit.name};
  }
  async tile(raw:unknown):Promise<RockTypeTileV1>{
    const {z,x,y}=RockTypeTileCoordinateSchema.parse(raw);
    const covered=z<=11?this.db.prepare('SELECT 1 FROM source_coverage WHERE x>=? AND x<? AND y>=? AND y<? LIMIT 1')
      .get(x*2**(11-z),(x+1)*2**(11-z),y*2**(11-z),(y+1)*2**(11-z)):
      this.db.prepare('SELECT 1 FROM source_coverage WHERE x=? AND y=?').get(Math.floor(x/2**(z-11)),Math.floor(y/2**(z-11)));
    if(!covered)return {
      schemaVersion:1,contract:'topomare.rockdev.rock-type-tile.v1',taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,
      z,x,y,observedAt:this.observedAt,sourceDigest:createHash('sha256').update('[]').digest('hex'),indexPng:await emptyIndex,dictionary:[]};
    const row=this.db.prepare('SELECT packet FROM tiles WHERE z=? AND x=? AND y=?').get(z,x,y);
    if(!row?.packet)throw Error('Geology data release is missing a required tile');
    const packet=RockTypeTileV1Schema.parse(JSON.parse(gunzipSync(row.packet as Uint8Array,{maxOutputLength:2*1024**2}).toString('utf8')));
    if(packet.z!==z||packet.x!==x||packet.y!==y||packet.observedAt!==this.observedAt)
      throw Error('Geology tile binding changed');
    return packet;
  }
  verify(release:GeologyDataRelease){
    if(this.metadata('id')!==release.id||this.metadata('source_digest')!==release.sourceDigest||
      this.observedAt!==release.observedAt||this.metadata('taxonomy_version')!==release.taxonomyVersion||
      this.metadata('compiler_sha256')!==release.compilerSha256||
      JSON.stringify(this.bounds)!==JSON.stringify(release.bounds))throw Error('Geology dataset identity changed');
    if(this.db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')throw Error('Geology dataset is corrupt');
    const units=this.db.prepare('SELECT collection_id,scale,count(*) count FROM units GROUP BY collection_id,scale').all();
    if(units.length!==3||release.collections.some(c=>!units.some(row=>row.collection_id===c.collectionId&&row.scale===c.scale&&row.count===c.unitCount)))
      throw Error('Geology source inventory is incomplete');
    if(this.db.prepare('SELECT count(*) count FROM unit_bounds').get()?.count!==release.unitCount||
      this.db.prepare(`SELECT count(*) count FROM units u LEFT JOIN unit_bounds b ON b.id=u.id
        WHERE b.id IS NULL OR b.west>u.west OR b.east<u.east OR b.south>u.south OR b.north<u.north`).get()?.count!==0||
      this.db.prepare('SELECT count(*) count FROM tiles WHERE packet IS NULL').get()?.count!==0)
      throw Error('Geology spatial index or tile build is incomplete');
    const cells=this.db.prepare('SELECT x,y FROM source_coverage ORDER BY x,y').all();
    if(cells.length!==release.coverageCellCount||createHash('sha256').update(JSON.stringify(cells.map(row=>[row.x,row.y]))).digest('hex')!==release.coverageDigest)
      throw Error('Geology source coverage proof changed');
    let total=0;
    for(let z=8;z<=15;z++){
      const factor=2**Math.abs(11-z),expected=z<=11?
        new Set(cells.map(row=>`${Math.floor(Number(row.x)/factor)}/${Math.floor(Number(row.y)/factor)}`)).size:cells.length*factor**2;
      const row=this.db.prepare('SELECT count(*) count FROM tiles WHERE z=?').get(z);
      const stray=z<=11?this.db.prepare(`SELECT 1 FROM tiles t WHERE t.z=? AND NOT EXISTS
        (SELECT 1 FROM source_coverage c WHERE c.x>=t.x*? AND c.x<(t.x+1)*? AND c.y>=t.y*? AND c.y<(t.y+1)*?) LIMIT 1`)
        .get(z,factor,factor,factor,factor):this.db.prepare(`SELECT 1 FROM tiles t WHERE t.z=? AND NOT EXISTS
        (SELECT 1 FROM source_coverage c WHERE c.x=CAST(t.x/? AS INTEGER) AND c.y=CAST(t.y/? AS INTEGER)) LIMIT 1`).get(z,factor,factor);
      if(row?.count!==expected||stray)
        throw Error('Geology tile coverage is incomplete');
      total+=expected;
    }
    if(total!==release.tileCount||this.db.prepare('SELECT count(*) count FROM tiles').get()?.count!==total)
      throw Error('Geology tile inventory changed');
  }
}

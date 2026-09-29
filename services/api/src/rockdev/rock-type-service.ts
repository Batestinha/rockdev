import {buildRockTypeIndex,rockTypeIndexPixels,RockTypeTileCoordinateSchema,RockTypeTileV1Schema,
  ROCK_TYPE_TAXONOMY_VERSION,type RockTypeTileV1} from '@topomare/rockdev-contracts';
import sharp from 'sharp';
import {lnegCoverage,coverageBytes,type Coverage,type CoverageFeature} from './lneg-ogc-coverage.js';
import {discoveryDigest} from './discovery-support.js';
import {MemoryBoundedCache} from './memory-bounded-cache.js';

export class RockTypeService {
  private cache=new MemoryBoundedCache<RockTypeTileV1>(8*1024**2,128);
  private pending=new Map<string,Promise<RockTypeTileV1>>();
  private active=0;
  private waiting:Array<()=>void>=[];
  private sourceWindows=new MemoryBoundedCache<Coverage[]>(16*1024**2,32);
  private sourcePending=new Map<string,Promise<Coverage[]>>();
  private sourceActive=false;
  private sourceWaiting:Array<()=>void>=[];
  private featureDigests=new WeakMap<CoverageFeature,string>();
  constructor(private coverage:Pick<typeof lnegCoverage,'forBounds'>=lnegCoverage){}
  async tile(raw:unknown):Promise<RockTypeTileV1>{
    const {z,x,y}=RockTypeTileCoordinateSchema.parse(raw),key=`${z}/${x}/${y}`,hit=this.cache.get(key);
    if(hit)return hit;
    const prior=this.pending.get(key);if(prior)return prior;
    if(this.pending.size>=128)throw Error('Rock-type tile queue is full');
    const work=this.render(z,x,y).then(packet=>{
      this.cache.set(key,packet,Buffer.byteLength(JSON.stringify(packet))*4);
      return packet;
    });
    this.pending.set(key,work);
    try{return await work;}finally{this.pending.delete(key);}
  }
  private async render(z:number,x:number,y:number){
    if(this.active>=4)await new Promise<void>(resolve=>this.waiting.push(resolve));else this.active++;
    try{
      const n=2**z,lat=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
      const bounds={west:x/n*360-180,east:(x+1)/n*360-180,north:lat(y),south:lat(y+1)};
      // Adjacent display tiles share a source window. Sending the same full
      // polygons through dozens of separate OGC requests overwhelms the provider.
      const sources=await this.sourceWindow(z,x,y);
      const features=sources.flatMap(source=>source.features).filter(feature=>
        feature.bounds[0]<=bounds.east&&feature.bounds[2]>=bounds.west&&
        feature.bounds[1]<=bounds.north&&feature.bounds[3]>=bounds.south);
      const sourceDigest=discoveryDigest(features.map(feature=>{
        let sha256=this.featureDigests.get(feature);
        if(!sha256){sha256=discoveryDigest(feature);this.featureDigests.set(feature,sha256);}
        return {unit:feature.unit,sha256};
      }));
      const {indices,dictionary}=buildRockTypeIndex(z,x,y,features);
      const indexPng=(await sharp(rockTypeIndexPixels(indices),{raw:{width:256,height:256,channels:4}}).png().toBuffer()).toString('base64');
      const packet=RockTypeTileV1Schema.parse({schemaVersion:1,contract:'topomare.rockdev.rock-type-tile.v1',
        taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,z,x,y,observedAt:sources.map(s=>s.observedAt).sort().at(-1),sourceDigest,indexPng,dictionary});
      if(Buffer.byteLength(JSON.stringify(packet))>2*1024**2)throw Error('Rock-type tile exceeds its response bound');
      return packet;
    }finally{const next=this.waiting.shift();if(next)next();else this.active--;}
  }
  private async sourceWindow(z:number,x:number,y:number):Promise<Coverage[]>{
    const sourceZoom=Math.min(z,11),factor=2**(z-sourceZoom),sx=Math.floor(x/factor),sy=Math.floor(y/factor);
    const key=`${sourceZoom}/${sx}/${sy}`,cached=this.sourceWindows.get(key);
    if(cached)return cached;
    const prior=this.sourcePending.get(key);if(prior)return prior;
    const value=(async()=>{
      if(this.sourceActive)await new Promise<void>(resolve=>this.sourceWaiting.push(resolve));else this.sourceActive=true;
      try{
        const n=2**sourceZoom,lat=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
        const bounds={west:sx/n*360-180,east:(sx+1)/n*360-180,north:lat(sy),south:lat(sy+1)};
        // A failed finer query is not evidence of absent coverage. All scales
        // must complete; at most one three-scale source window opens at once.
        const results=await Promise.allSettled(([50000,200000,1000000] as const).map(scale=>this.coverage.forBounds(bounds,scale)));
        return results.map(result=>{if(result.status==='rejected')throw result.reason;return result.value;});
      }finally{const next=this.sourceWaiting.shift();if(next)next();else this.sourceActive=false;}
    })().then(sources=>{
      this.sourceWindows.set(key,sources,sources.reduce((sum,source)=>sum+coverageBytes(source),0));return sources;
    });
    this.sourcePending.set(key,value);
    try{return await value;}finally{this.sourcePending.delete(key);}
  }
}

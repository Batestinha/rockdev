import {buildRockTypeIndex,rockTypeIndexPixels,RockTypeTileCoordinateSchema,RockTypeTileV1Schema,
  ROCK_TYPE_TAXONOMY_VERSION,type RockTypeTileV1} from '@topomare/rockdev-contracts';
import sharp from 'sharp';
import {lnegCoverage} from './lneg-ogc-coverage.js';
import {discoveryDigest} from './discovery-support.js';

export class RockTypeService {
  private cache=new Map<string,{until:number;packet:RockTypeTileV1}>();
  private pending=new Map<string,Promise<RockTypeTileV1>>();
  private active=0;
  private waiting:Array<()=>void>=[];
  constructor(private coverage:Pick<typeof lnegCoverage,'forBounds'>=lnegCoverage){}
  async tile(raw:unknown):Promise<RockTypeTileV1>{
    const {z,x,y}=RockTypeTileCoordinateSchema.parse(raw),key=`${z}/${x}/${y}`,hit=this.cache.get(key);
    if(hit&&hit.until>Date.now())return hit.packet;
    const prior=this.pending.get(key);if(prior)return prior;
    if(this.pending.size>=128)throw Error('Rock-type tile queue is full');
    const work=this.render(z,x,y).then(packet=>{
      this.cache.set(key,{until:Date.now()+300000,packet});
      while(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);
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
      // A failed finer query is not evidence of absent coverage. All scales must complete.
      const sources=await Promise.all(([50000,200000,1000000] as const).map(scale=>this.coverage.forBounds(bounds,scale)));
      const features=sources.flatMap(source=>source.features),sourceDigest=discoveryDigest(features);
      const {indices,dictionary}=buildRockTypeIndex(z,x,y,features);
      const indexPng=(await sharp(rockTypeIndexPixels(indices),{raw:{width:256,height:256,channels:4}}).png().toBuffer()).toString('base64');
      const packet=RockTypeTileV1Schema.parse({schemaVersion:1,contract:'topomare.rockdev.rock-type-tile.v1',
        taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,z,x,y,observedAt:sources.map(s=>s.observedAt).sort().at(-1),sourceDigest,indexPng,dictionary});
      if(Buffer.byteLength(JSON.stringify(packet))>2*1024**2)throw Error('Rock-type tile exceeds its response bound');
      return packet;
    }finally{const next=this.waiting.shift();if(next)next();else this.active--;}
  }
}

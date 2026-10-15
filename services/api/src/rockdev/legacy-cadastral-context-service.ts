import {z} from 'zod';
import {CoordinateContextRequestSchema,CadastralContextSchema,RockdevGeoJsonAreaSchema,geologyContains,type CadastralContext} from '@topomare/rockdev-contracts';
import {readPublicSource,type SourceRead} from './scanning-source-adapters.js';
import {MemoryBoundedCache} from './memory-bounded-cache.js';
const sourceUrl='https://ogcapi.dgterritorio.gov.pt/collections/cadastro',viewerUrl='https://snic.dgterritorio.gov.pt/visualizadorCadastro';
const Page=z.object({type:z.literal('FeatureCollection'),features:z.array(z.object({type:z.literal('Feature'),
  id:z.union([z.string().max(500),z.number().int().safe()]),properties:z.record(z.unknown()),geometry:RockdevGeoJsonAreaSchema})).max(100),
  numberMatched:z.number().int().nonnegative().optional(),numberReturned:z.number().int().nonnegative().optional(),
  links:z.array(z.object({rel:z.string(),href:z.string()})).optional()});
export class LegacyCadastralContextService {
  private cache=new MemoryBoundedCache<CadastralContext>(4*1024**2,256,24*60*60_000);
  constructor(private read:SourceRead=readPublicSource){}
  async context(raw:unknown,signal:AbortSignal){
    const {coordinate}=CoordinateContextRequestSchema.parse(raw),key=JSON.stringify(coordinate),cached=this.cache.get(key);if(cached)return cached;
    const observedAt=new Date().toISOString();
    try{
      const [x,y]=coordinate,url=new URL(sourceUrl+'/items');
      url.search=new URLSearchParams({f:'json',bbox:[Math.max(-180,x-1e-7),Math.max(-90,y-1e-7),Math.min(180,x+1e-7),Math.min(90,y+1e-7)].join(','),limit:'100'}).toString();
      const doc=await this.read(url,AbortSignal.any([signal,AbortSignal.timeout(8000)]));
      if(doc.byteSize>2*1024**2)throw Error('Parcel response exceeds its display bound');
      const page=Page.parse(doc.value);
      if(page.links?.some(l=>l.rel==='next')||page.numberMatched!==undefined&&page.numberMatched>page.features.length||
        page.numberReturned!==undefined&&page.numberReturned!==page.features.length||page.features.length===100)throw Error('Parcel response is incomplete');
      const parcels=page.features.filter(f=>geologyContains(coordinate,f.geometry)).map(f=>({reference:String(f.id),properties:f.properties}));
      const result=CadastralContextSchema.parse({schemaVersion:1,status:parcels.length?'READY':'NO_MATCH',observedAt,sourceUrl,viewerUrl,message:null,parcels});
      this.cache.set(key,result,JSON.stringify(result).length*2);return result;
    }catch(error){signal.throwIfAborted();return CadastralContextSchema.parse({schemaVersion:1,status:'UNAVAILABLE',observedAt,sourceUrl,viewerUrl,
      message:'DGT parcel lookup is temporarily unavailable or incomplete. Retry or open SNIC.',parcels:[]});}
  }
}

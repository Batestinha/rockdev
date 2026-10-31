import {Readable} from 'node:stream';
import {GeographyClient} from '@topomare/geography-client';
import {DiscoveryArtifactSchema,RockdevMapAppearanceV1Schema,RockdevMapCatalogV6Schema,RockdevNationalMapCatalogSchema,type RockdevNationalMapCatalog} from '@topomare/rockdev-contracts';
import type {FastifyReply,FastifyRequest} from 'fastify';
import type {MapLayerService} from './map-layer-service.js';
import type {NavigationService} from './navigation-service.js';
import type {RockdevMapAppearanceService} from './map-appearance-service.js';
import type {NationalTileService,ImageryTileDiagnostics} from './national-tile-service.js';

export function sharedAppearance(client:GeographyClient):Pick<RockdevMapAppearanceService,'read'|'update'>{return {
  read:async()=>RockdevMapAppearanceV1Schema.parse(await client.rpc('appearance.read')),
  update:async(actor,input)=>RockdevMapAppearanceV1Schema.parse(await client.rpc('appearance.update',[actor,input])),
};}
export function sharedNavigation(client:GeographyClient):Pick<NavigationService,'route'>{return {route:input=>client.json<Awaited<ReturnType<NavigationService['route']>>>('/v1/tools/route',input)};}
export type SharedMapLayers=Pick<MapLayerService,'catalog'|'tile'|'inspect'>;
export async function forwardGeography(client:GeographyClient,path:string,request:FastifyRequest,reply:FastifyReply){
  const response=await client.response(path,request.method==='POST'?request.body:undefined);
  for(const name of ['content-type','cache-control','x-content-sha256','x-rockdev-imagery','x-rockdev-imagery-diagnostics','x-rockdev-map-detail','retry-after','content-length']){const value=response.headers.get(name);if(value)reply.header(name,value);}
  return reply.code(response.status).send(await client.bytes(response,32*1024**2));
}
export function sharedNationalTiles(client:GeographyClient):Pick<NationalTileService,'browserTile'>{return {browserTile:async(sourceId,revision,z,x,y,localRevision)=>{
  const {bytes,headers}=await client.binary('national.tile',[sourceId,revision,z,x,y,localRevision]);
  const diagnostics=headers.get('x-rockdev-imagery-diagnostics');return {bytes,complete:headers.get('x-rockdev-imagery')!=='partial',...(diagnostics?{diagnostics:JSON.parse(diagnostics) as ImageryTileDiagnostics}:{})};
}};}
export function sharedLayers(client:GeographyClient){
  const binary=async(operation:string,args:unknown[])=>(await client.binary(operation,args)).bytes;
  return {
    catalog:(raw:unknown)=>client.rpc<Awaited<ReturnType<MapLayerService['catalog']>>>('layers.catalog',[raw]),
    tile:(id:string,revision:string,z:number,x:number,y:number,values=false,sourceSha?:string)=>binary('layers.tile',[id,revision,z,x,y,values,sourceSha]),
    inspect:(id:string,revision:string,coordinates:[number,number][],sourceSha?:string)=>client.rpc<Awaited<ReturnType<MapLayerService['inspect']>>>('layers.inspect',[id,revision,coordinates,sourceSha]),
    geology:{close(){},tile:(raw:unknown,revision?:string)=>client.rpc<Awaited<ReturnType<MapLayerService['geology']['tile']>>>('geology.tile',[raw,revision]),vectorTile:(raw:unknown,revision?:string)=>binary('geology.vectorTile',[raw,revision])},
    lneg:{context:(raw:unknown,revision?:string)=>client.rpc<Awaited<ReturnType<MapLayerService['lneg']['context']>>>('lneg.context',[raw,revision]),
      legends:(raw:unknown)=>client.rpc<Awaited<ReturnType<MapLayerService['lneg']['legends']>>>('lneg.legends',[raw]),
      map:(id:string,revision:string)=>client.rpc<Awaited<ReturnType<MapLayerService['lneg']['map']>>>('lneg.map',[id,revision]),
      outline:(collection:string,feature:string,revision?:string)=>client.rpc<Awaited<ReturnType<MapLayerService['lneg']['outline']>>>('lneg.outline',[collection,feature,revision]),
      artifact:async(id:string,revision:string,digest:string)=>{const response=await client.response('/v1/rpc/lneg.artifact',{args:[id,revision,digest]});if(!response.body)throw Error('geography_artifact_unavailable');
        const artifact=DiscoveryArtifactSchema.parse({key:`discovery/artifacts/sha256/${digest.slice(0,2)}/${digest}`,sha256:digest,byteSize:Number(response.headers.get('content-length')),mediaType:response.headers.get('content-type')?.split(';')[0]});
        return {artifact,stream:Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)};
      },
    },
  };
}
export function proxyArchiveCatalog(raw:unknown,origin:string):RockdevNationalMapCatalog{
  const catalog=RockdevNationalMapCatalogSchema.parse(raw);
  return RockdevNationalMapCatalogSchema.parse({...catalog,sources:catalog.sources.map(source=>'archiveUrl' in source?{...source,archiveUrl:new URL('/api/v1/rockdev/geography/archives/'+new URL(source.archiveUrl).pathname.split('/').at(-1),origin).href}:source)});
}

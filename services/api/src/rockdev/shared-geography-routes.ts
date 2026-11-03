import type {GeographyClient} from '@topomare/geography-client';
import type {FastifyRequest,FastifyReply} from 'fastify';
// Parcel tile URLs carry their download, so their bytes never change.
const CADASTRAL_OVERLAY_ID='ce5114c6-25ab-535f-a232-9685e0ceacf3';
/** Called only after the existing Rockdev route's Platform authorization. */
export function geographyRoute(client:GeographyClient,path:string,request:FastifyRequest,reply:FastifyReply,actor:string):Promise<unknown>|undefined{
  const json=(operation:string,args:unknown[]=[])=>{reply.header('cache-control','private, no-store');return client.rpc(operation,args);};
  const tile=async(operation:string,args:unknown[],cacheControl='private, no-store')=>{const result=await client.binary(operation,args);const detail=result.headers.get('x-rockdev-map-detail');if(detail)reply.header('x-rockdev-map-detail',detail);return reply.header('cache-control',cacheControl).type('application/vnd.mapbox-vector-tile').send(result.bytes);};
  switch(path){
    case '/v1/rockdev/icnf-overlay':return json('icnf.catalog');
    case '/v1/rockdev/icnf-overlay/identify':return json('icnf.identify',[request.body]);
    case '/v1/rockdev/icnf-overlay/:releaseId/tiles/:z/:x/:y.mvt':return tile('icnf.tile',[request.params]);
    case '/v1/rockdev/land-context':return json('land.context',[request.body]);
    case '/v1/rockdev/cadastral-context':return json('cadastre.context',[request.body]);
    case '/v1/rockdev/land-datasets':return json('land.status',[1]);
    case '/v2/rockdev/land-datasets':return json('land.status',[2]);
    case '/v1/rockdev/land-datasets/refresh':return json('land.refresh',[request.body,actor,1]);
    case '/v2/rockdev/land-datasets/refresh':return json('land.refresh',[request.body,actor,2]);
    case '/v2/rockdev/overlays':return json('overlays.displayCatalog');
    case '/v2/rockdev/overlays/:sourceId/:releaseId/tiles/:z/:x/:y.mvt':return tile('overlays.displayTile',[request.params,request.query],(request.params as {sourceId?:string}).sourceId===CADASTRAL_OVERLAY_ID?'private, max-age=86400':undefined);
    case '/v1/rockdev/overlays':return json('overlays.catalog');
    case '/v1/rockdev/overlays/features':return json('overlays.features',[request.query]);
    case '/v1/rockdev/overlays/identify':return json('overlays.identify',[request.body]);
    case '/v1/rockdev/overlays/object':return json('overlays.object',[request.body]);
    case '/v1/rockdev/overlays/:sourceId/:snapshotId/tiles/:z/:x/:y.mvt':return tile('overlays.tile',[request.params]);
    default:return undefined;
  }
}

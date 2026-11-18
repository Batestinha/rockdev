import {GeographyClient} from '@topomare/geography-client';
import {forwardGeography} from './shared-geography.js';
import {registerExplorerToolProvider} from './explorer-tool-provider.js';
import {RockdevMapAppearanceService} from './map-appearance-service.js';
import type {NavigationService} from './navigation-service.js';
import {geologyVectorPng} from '@topomare/rockdev-map-delivery';
import {createHash,timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {PMTiles} from 'pmtiles';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {RockdevNationalMapCatalog} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {NationalTileError,imageryDiagnosticsHeader,type NationalTileService} from './national-tile-service.js';
import type {MapLayerService} from './map-layer-service.js';
import type {RockdevMediaGateway} from './photo-service.js';
import {overlayDisplayCatalog,overlayDisplayTile,overlayDisplayTileCache} from './overlay-display-service.js';
import {budgetOverlayRead} from './map-read-budget.js';
import {registerClimbingMediaProvider} from './climbing-media-provider.js';
import type {PathNetworkService} from './path-network-service.js';
const Hash=z.string().regex(/^[a-f0-9]{64}$/u);
const Key=z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u);
const tileParams=z.object({id:Key,revision:Key,z:z.coerce.number().int().min(0).max(22),x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict();
export function registerExplorerProvider(input:{server:FastifyInstance;pool:DatabasePool;token:string;catalog?:RockdevNationalMapCatalog;
  pathNetwork?:Pick<PathNetworkService,'approachTrails'>;
  sharedGeography?:GeographyClient;archiveRoot?:string;tiles?:Pick<NationalTileService,'browserTile'>;layers:MapLayerService;media?:RockdevMediaGateway;navigation?:Pick<NavigationService,'route'>}){
  const base='/v1/providers/rockdb-explorer',archives=new Map<string,PMTiles>();
  const authenticate=async(request:FastifyRequest)=>{
    const actual=Buffer.from(request.headers.authorization??''),expected=Buffer.from(`Bearer ${input.token}`);
    if(request.headers.cookie||actual.length!==expected.length||!timingSafeEqual(actual,expected))throw Object.assign(new Error('provider_authentication_required'),{statusCode:401});
  };
  const opts={onRequest:authenticate,preHandler:async(request:FastifyRequest,reply:FastifyReply)=>{if(input.sharedGeography&&!request.url.slice(base.length).startsWith('/media/'))return forwardGeography(input.sharedGeography,'/v1'+request.url.slice(base.length),request,reply);}};
  registerClimbingMediaProvider(input,authenticate);
  input.server.post(base+'/approach-trails',{onRequest:authenticate,bodyLimit:32768},async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    if(!input.pathNetwork)return reply.code(503).send({error:'authored_trails_unavailable'});
    return input.pathNetwork.approachTrails(request.body);
  });
  const appearance=new RockdevMapAppearanceService(input.pool);
  input.server.get(base+'/map-appearance',opts,async(_request,reply)=>
    reply.header('cache-control','private, no-store').send(await appearance.read()));
  const overlayCache=overlayDisplayTileCache(input.pool);
  const readOverlay=<T>(read:(client:import('pg').PoolClient)=>Promise<T>)=>budgetOverlayRead(input.pool,async()=>{
    const client=await input.pool.connect();try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=10000');
      const value=await read(client);await client.query('COMMIT');return value;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  },AbortSignal.timeout(15000));
  registerExplorerToolProvider({...input,authenticate});
  const allowed=()=>input.catalog?.sources.filter(s=>s.rights.viewAllowed&&('archiveUrl' in s||s.sourceId==='ortofotos'))??[];
  const archiveFor=(source:Extract<NonNullable<typeof input.catalog>['sources'][number],{archiveUrl:string;archiveByteSize:number;archiveSha256:string}>)=>{
    if(!input.archiveRoot)throw Error('map_archive_unavailable');
    const file=basename(new URL(source.archiveUrl).pathname);if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.pmtiles$/u.test(file))throw new Error('invalid_map_archive');
    let archive=archives.get(source.archiveSha256);
    if(!archive){const path=join(input.archiveRoot,file),size=source.archiveByteSize,sha=source.archiveSha256;
      archive=new PMTiles({getKey:()=>sha,getBytes:async(offset,length)=>{
        if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>8*1024*1024||offset+length>size)throw new Error('invalid_map_range');
        const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const stat=await h.stat();if(!stat.isFile()||stat.size!==size)throw new Error('map_archive_size_mismatch');
          const data=Buffer.alloc(length);if((await h.read(data,0,length,offset)).bytesRead!==length)throw new Error('short_map_read');return {data:data.buffer};}finally{await h.close();}
      }});archives.set(sha,archive);}
    return archive;
  };
  input.server.get(base+'/manifest',opts,async(_request,reply)=>{
    if(!input.catalog)return reply.code(503).send({error:'map_provider_unavailable'});
    const geology=await input.layers.lneg.layer();
    const overlays=await readOverlay(overlayDisplayCatalog);
    return reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.maps-2d-provider.v1',
      revision:input.catalog.catalogVersion,sources:[...await Promise.all(allowed().map(async s=>{
        let labelMetadata;
        if(s.kind.startsWith('VECTOR')&&'archiveUrl' in s&&'archiveSha256' in s&&'archiveByteSize' in s){
          const raw=await archiveFor(s).getMetadata() as {name?:string;description?:string;vector_layers?:{id:string}[]};
          let policy=0;try{policy=Number(JSON.parse(raw.description??'{}').labelPolicyVersion??0);}catch{}
          labelMetadata={name:(raw.name??'').slice(0,200),description:JSON.stringify({labelPolicyVersion:Number.isFinite(policy)?policy:0}),
            vector_layers:(raw.vector_layers??[]).filter(l=>l.id==='label_points'||l.id==='label_lines').map(l=>({id:l.id}))};
        }
        return {id:s.sourceId,title:s.title,...(labelMetadata?{labelMetadata}:{}),
        revision:'archiveSha256' in s?s.archiveSha256:s.sourceVersion,
        kind:s.kind==='RASTER_DEM_PMTILES'?'dem':s.kind.startsWith('VECTOR')?'vector':'raster',role:s.role,
        minzoom:s.minimumZoom,maxzoom:s.maximumZoom,tileSize:'tileSize' in s?s.tileSize:256,
        encoding:'encoding' in s?s.encoding:undefined,
        resolutionClass:'resolutionClass' in s?s.resolutionClass:undefined,nativeResolutionMetres:'nativeResolutionMetres' in s?s.nativeResolutionMetres:undefined,terrainPurpose:'terrainPurpose' in s?s.terrainPurpose:undefined,sourceLayer:'sourceLayer' in s?s.sourceLayer:undefined,
        vectorSchema:'vectorSchema' in s?s.vectorSchema:undefined,outdoorContract:'outdoorContract' in s?s.outdoorContract:undefined,
        labelSchema:'labelSchema' in s?s.labelSchema:undefined,attribution:s.attribution.text,coverage:s.coverage,offlineAllowed:s.rights.offlineAllowed,rights:s.rights};})),
        ...(geology.availability==='READY'?[{id:'lneg-geological-sheets',title:geology.title,revision:'vector-'+geology.revision,
          kind:'raster',role:'GEOLOGY_OVERLAY',minzoom:geology.minimumZoom,maxzoom:geology.maximumZoom,tileSize:256,
          attribution:geology.provider?.attribution??'© LNEG',coverage:geology.footprint,offlineAllowed:geology.offlineAllowed}]:[]),
        ...overlays.layers.filter(l=>l.tiles&&l.snapshotId&&l.displayReleaseId&&l.featureCount>0&&['READY','STALE'].includes(l.status)).map(l=>({
          id:l.id,title:l.title,revision:l.displayReleaseId,kind:'vector',role:'THEMATIC_OVERLAY',minzoom:0,maxzoom:18,tileSize:256,sourceLayer:'objects',
          attribution:l.attribution,coverage:null,offlineAllowed:false,
          overlay:{key:l.key,color:l.color,status:l.status,snapshotId:l.snapshotId,featureCount:l.featureCount,sourceUrl:l.sourceUrl,metadataUrl:l.metadataUrl,license:l.license,acquiredAt:l.acquiredAt,sourceDate:l.sourceDate},
        }))]});
  });
  input.server.get(base+'/tiles/:id/:revision/:z/:x/:y',opts,async(request,reply)=>{
    const p=tileParams.parse(request.params);if(p.x>=2**p.z||p.y>=2**p.z)return reply.code(400).send({error:'invalid_tile'});
    let bytes:Buffer|undefined,type='image/png',complete=true;
    if(z.string().uuid().safeParse(p.id).success&&z.string().uuid().safeParse(p.revision).success){
      const tile=await readOverlay(db=>overlayDisplayTile(db,{sourceId:p.id,releaseId:p.revision,z:p.z,x:p.x,y:p.y},{budget:500000},true,overlayCache));
      bytes=tile.bytes;type='application/x-protobuf';reply.header('x-rockdev-map-detail',String(tile.detail));
    }else if(p.id==='lneg-geological-sheets'){
      // vector- is drawn here for saved areas; mvt- leaves colours and rock filters to the map.
      const match=/^(vector|mvt2?)-([0-9]{1,18})$/u.exec(p.revision);
      if(!match)return reply.code(404).send({error:'map_revision_unavailable'});
      const unitTile=await input.layers.geology.vectorTile({z:p.z,x:p.x,y:p.y},match[2]!);
      if(match[1]!=='vector'){bytes=unitTile;type='application/x-protobuf';}else bytes=await geologyVectorPng(unitTile);
    }
    else{const source=allowed().find(s=>s.sourceId===p.id&&('archiveSha256' in s?s.archiveSha256:s.sourceVersion)===p.revision);
      if(!source)return reply.code(404).send({error:'map_revision_unavailable'});
      if(p.z<source.minimumZoom||p.z>source.maximumZoom)return reply.code(204).send();
      if('archiveUrl' in source&&'archiveByteSize' in source&&'archiveSha256' in source){
        if(!input.archiveRoot)return reply.code(503).send({error:'map_archive_unavailable'});
        const archive=archiveFor(source);
        const tile=await archive.getZxy(p.z,p.x,p.y);if(tile)bytes=Buffer.from(tile.data);
        if(source.kind.startsWith('VECTOR'))type='application/x-protobuf';
      }else if(source.sourceId==='ortofotos'&&input.tiles){
        try{const tile=await input.tiles.browserTile(source.sourceId,source.sourceVersion,p.z,p.x,p.y);
          complete=tile.complete;bytes=tile.bytes;
          if(tile.diagnostics)reply.header('x-rockdev-imagery-diagnostics',imageryDiagnosticsHeader(tile.diagnostics));
          if(!complete)reply.header('retry-after','60');
        }catch(error){if(error instanceof NationalTileError)return reply.code(error.status).header('cache-control','private, no-store').header('retry-after','60').send({error:error.code});throw error;}
      }
    }
    if(!bytes)return reply.code(204).send();
    return reply.type(type).header('x-rockdev-imagery',complete?'complete':'partial').header('cache-control',complete?'private, max-age=86400':'private, no-store').header('x-content-sha256',createHash('sha256').update(bytes).digest('hex')).send(bytes);
  });
  const navigationDatasets=()=>input.catalog&&'navigationDatasets' in input.catalog?input.catalog.navigationDatasets:[];
  input.server.get(base+'/navigation',opts,async(_request,reply)=>reply.header('cache-control','private, no-store').send(navigationDatasets()));
  let navigationReads=0;
  input.server.get(base+'/navigation/:sha/:index',opts,async(request,reply)=>{
    const {sha,index}=z.object({sha:Hash,index:z.coerce.number().int().min(0).max(8191)}).strict().parse(request.params);
    const dataset=navigationDatasets().find(d=>d.bundle.sha256===sha),asset=dataset?.assets[index];
    if(!dataset||!asset||!input.archiveRoot)return reply.code(404).send({error:'navigation_asset_unavailable'});
    if(navigationReads>=2)return reply.code(429).header('retry-after','1').send({error:'navigation_busy'});
    navigationReads++;
    try{
      const file=join(input.archiveRoot,'navigation-'+sha+'.nav'),handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
      try{
        const stat=await handle.stat();if(!stat.isFile()||stat.size!==dataset.bundle.byteSize)throw Error('navigation_bundle_size_mismatch');
        const offset=dataset.assets.slice(0,index).reduce((n,a)=>n+a.byteSize,0),bytes=Buffer.alloc(asset.byteSize);
        if((await handle.read(bytes,0,bytes.length,offset)).bytesRead!==bytes.length||createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw Error('navigation_asset_integrity');
        return reply.header('cache-control','private, no-store').header('x-content-sha256',asset.sha256).type('application/octet-stream').send(bytes);
      }finally{await handle.close();}
    }finally{navigationReads--;}
  });
  input.server.get(base+'/media/:sha256',opts,async(request,reply)=>{
    const sha=Hash.parse((request.params as {sha256:string}).sha256);
    // Proof is an immutable automatic snapshot, never a human approval stamp.
    const proof=(await input.pool.query(`SELECT media FROM rockdev.catalog_projection_snapshots s,
      LATERAL jsonb_array_elements(s.payload->'nodes') node,LATERAL jsonb_array_elements(node->'media') media
      WHERE media->>'sha256'=$1 AND media->>'status'='READY' ORDER BY s.revision DESC LIMIT 1`,[sha])).rows[0]?.media;
    if(!proof||!input.media)return reply.code(404).send({error:'projection_media_unavailable'});
    const row=proof.kind==='PHOTO'?(await input.pool.query(`SELECT p.id photo_id,b.object_key,b.sha256,b.byte_size,b.mime_type FROM rockdev.protected_photos p
      JOIN rockdev.media_blobs b ON b.id=p.blob_id WHERE p.id=$1 AND b.sha256=$2 AND p.deleted_at IS NULL AND b.purged_at IS NULL`,[proof.id,sha])).rows[0]:
      (await input.pool.query(`SELECT d.photo_id,r.id revision_id,r.rendered_object_key object_key,r.rendered_png_sha256 sha256,r.rendered_png_byte_size byte_size,'image/png' mime_type
        FROM rockdev.drawing_revisions r JOIN rockdev.drawing_documents d ON d.id=r.drawing_document_id
        JOIN rockdev.protected_photos p ON p.id=d.photo_id WHERE r.id=$1 AND r.rendered_png_sha256=$2 AND r.verified AND p.deleted_at IS NULL`,[proof.revisionId,sha])).rows[0];
    if(!row||Number(row.byte_size)!==proof.byteSize)return reply.code(404).send({error:'projection_media_unavailable'});
    const auth=row.revision_id&&input.media.authorizeComposite?await input.media.authorizeComposite({photoId:row.photo_id,revisionId:row.revision_id,objectKey:row.object_key,sha256:sha}):
      await input.media.authorizeRead({photoId:row.photo_id,objectKey:row.object_key,sha256:sha});
    const response=await fetch(auth.url,{redirect:'error',signal:AbortSignal.timeout(60000)});
    if(!response.ok||!response.body)throw new Error('projection_media_read_failed');
    const reader=response.body.getReader(),parts:Buffer[]=[];let length=0;
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.byteLength;if(length>proof.byteSize)throw new Error('projection_media_size_mismatch');parts.push(Buffer.from(chunk.value));}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const bytes=Buffer.concat(parts);if(length!==proof.byteSize||createHash('sha256').update(bytes).digest('hex')!==sha)throw new Error('projection_media_hash_mismatch');
    return reply.type(row.mime_type).header('content-length',length).header('x-content-sha256',sha).header('cache-control','no-store').send(bytes);
  });
}

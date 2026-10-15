/** Assemble an explicit import release. Sources without a successful receipt retain their prior snapshot. */
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {canonicalJson,AuthorityRouteSnapshotSchema,AuthorityRouteSourceSchema,Sha256Schema,
  RockdevMapCatalogV6Schema,RockdevGeospatialDeploymentV7Schema} from '@topomare/rockdev-contracts';
import {RockdevGeospatialDeploymentManifestSchema} from './publish-geospatial-map-data.js';
import {reviseOrthophotoMosaicSources} from './lib/orthophoto-mosaic-binding.js';
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const artifact=z.object({fileName:z.string().regex(/^authority-routes-[a-f0-9]{64}\.(pmtiles|zip)$/u),sha256:Sha256Schema,byteSize:z.number().int().positive().max(256*1024**2)}).strict();
export const AuthorityRouteImportReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.authority-route-import.v1'),
  snapshot:AuthorityRouteSnapshotSchema,archive:artifact,evidence:artifact,
  bounds:z.object({west:z.number().min(-31.7),south:z.number().min(29),east:z.number().max(-5.8),north:z.number().max(42.5)}).strict(),
  attribution:z.string().min(1).max(1000),licenseUrl:z.string().url(),implementationSha256:Sha256Schema,featureDropping:z.literal(false),
}).strict().refine(r=>r.archive.fileName===`authority-routes-${r.archive.sha256}.pmtiles`&&r.evidence.fileName===`authority-routes-${r.evidence.sha256}.zip`&&
  r.evidence.sha256===r.snapshot.evidence.sha256&&r.evidence.byteSize===r.snapshot.evidence.byteSize&&r.bounds.west<r.bounds.east&&r.bounds.south<r.bounds.north);
export function prepareAuthorityRouteDeployment(input:{previous:unknown;receipts:unknown[];generatedAt:string;deploymentId:string}){
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous),receipts=input.receipts.map(r=>AuthorityRouteImportReceiptSchema.parse(r));
  if(!receipts.length||new Set(receipts.map(r=>r.snapshot.sourceKey)).size!==receipts.length)throw Error('Require one successful receipt per replaced authority');
  const origin=previous.publicMapOrigin,replacing=new Set(receipts.flatMap(r=>['authority-routes-'+r.snapshot.sourceKey,'authority-routes-'+r.snapshot.sourceKey+':evidence']));
  const sources=receipts.map(r=>{const {west:w,south:s,east:e,north:n}=r.bounds;
    if(r.snapshot.evidence.url!==origin+'/maps/'+r.evidence.fileName)throw Error('Retained evidence origin differs');
    return AuthorityRouteSourceSchema.parse({sourceId:'authority-routes-'+r.snapshot.sourceKey,sourceVersion:'authority-'+r.archive.sha256.slice(0,32),
      title:r.snapshot.authority+' · official walking routes',kind:'VECTOR_PMTILES',role:'AUTHORITY_ROUTES',vectorSchema:'ROCKDEV_AUTHORITY_ROUTES_V1',sourceLayer:'authority_routes',
      coverage:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]},minimumZoom:0,maximumZoom:14,defaultPriority:70,
      archiveUrl:origin+'/maps/'+r.archive.fileName,archiveSha256:r.archive.sha256,archiveByteSize:r.archive.byteSize,authorityRouteSnapshot:r.snapshot,
      attribution:{text:r.attribution,url:r.snapshot.evidenceUrl},rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,
        licenseUrl:r.licenseUrl,reviewedAt:r.snapshot.checkedAt,basisSha256:r.snapshot.snapshotSha256,useRestrictions:[]}});
  });
  const artifacts=receipts.flatMap(r=>[r.archive,r.evidence].map((a,i)=>({artifactId:'authority-routes:'+a.sha256,sourceId:'authority-routes-'+r.snapshot.sourceKey+(i?':evidence':''),
    ...a,acquisitionUrl:origin+'/acquisition/'+a.fileName})));
  const catalogVersion='authority-'+sha(canonicalJson({previous:previous.catalog.catalogVersion,receipts})).slice(0,32);
  const catalog=RockdevMapCatalogV6Schema.parse({...previous.catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',catalogVersion,
    generatedAt:input.generatedAt,trailRoutingGraph:undefined,navigationEnabled:'navigationEnabled' in previous.catalog&&previous.catalog.navigationEnabled,
    navigationDatasets:'navigationDatasets' in previous.catalog?previous.catalog.navigationDatasets:[],
    sources:[...reviseOrthophotoMosaicSources(previous.catalog,catalogVersion).filter(s=>!replacing.has(s.sourceId)),...sources]});
  return RockdevGeospatialDeploymentV7Schema.parse({...previous,schemaVersion:7,contract:'topomare.rockdev.geospatial-deployment.v7',
    deploymentId:input.deploymentId,generatedAt:input.generatedAt,previousCatalogVersion:previous.catalog.catalogVersion,
    previousManifestSha256:sha(canonicalJson(previous)),catalog,
    artifacts:[...previous.artifacts.filter(a=>!replacing.has(a.sourceId)),...artifacts],
    retiredArtifacts:[...('retiredArtifacts' in previous?previous.retiredArtifacts:[]),...previous.artifacts.filter(a=>replacing.has(a.sourceId))],
    changedArtifactIds:artifacts.map(a=>a.artifactId),changedCatalogIds:[...replacing,...catalog.sources.filter(s=>s.kind==='XYZ_RASTER'&&'mosaic' in s&&s.mosaic).map(s=>s.sourceId)],
    nationalDerivations:[...previous.nationalDerivations,...receipts.map(r=>({kind:'AUTHORITY_ROUTES',receipt:r,receiptSha256:sha(canonicalJson(r)),
      outputs:[r.archive,r.evidence].map(a=>({artifactId:'authority-routes:'+a.sha256,sha256:a.sha256}))}))]});
}
async function bounded(path:string,max:number){
  if(resolve(path)!==path)throw Error('Absolute normalized paths required');const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await h.stat();if(!before.isFile()||before.size<1||before.size>max)throw Error('Unbounded import input');const bytes=await h.readFile(),after=await h.stat();
    if(before.size!==bytes.length||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Import input changed');return bytes;
  }finally{await h.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [previousPath,output,...roots]=process.argv.slice(2);
  if(!previousPath||!output||roots.length<1||roots.length>3)throw Error('usage: prepare-authority-route-deployment.ts /previous.json /new.json /source-output [...]');
  const previous=JSON.parse((await bounded(previousPath,8*1024**2)).toString()),receipts=[];
  for(const root of roots){const receipt=AuthorityRouteImportReceiptSchema.parse(JSON.parse((await bounded(join(root,'receipt.json'),1024**2)).toString()));
    if(receipt.implementationSha256!==sha(await readFile(new URL('./import-authority-routes.py',import.meta.url))))throw Error('Importer implementation differs');
    for(const artifact of [receipt.archive,receipt.evidence]){const bytes=await bounded(join(root,artifact.fileName),256*1024**2);
      if(bytes.length!==artifact.byteSize||sha(bytes)!==artifact.sha256)throw Error('Authority artifact differs from receipt');}
    receipts.push(receipt);
  }
  const manifest=prepareAuthorityRouteDeployment({previous,receipts,generatedAt:new Date().toISOString(),deploymentId:randomUUID()});
  if(resolve(output)!==output)throw Error('Absolute immutable output required');const h=await open(output,'wx',0o600);
  try{await h.writeFile(canonicalJson(manifest)+'\n');await h.sync();}finally{await h.close();}
  console.log(JSON.stringify({manifest:output,catalogVersion:manifest.catalog.catalogVersion,activated:false}));
}

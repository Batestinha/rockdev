import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {LandSourceDescriptorSchema,type LandSourceDescriptor} from '@topomare/rockdev-contracts';
const COS='https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-tematica/SMOS-CLMS';
const IFAP='https://www.ifap.pt/isip/ows/';
export function discoverLandEdition(key:string,text:string,now=new Date()):LandSourceDescriptor{
  if(key==='cos2025'){
    // Only editions explicitly named by DGT are candidates. The adapter is
    // restricted to Série 2; a different series requires a new field contract.
    const versions=[...text.matchAll(/COS(20\d{2})v([1-9]\d?)/gu)].map(m=>({year:Number(m[1]),revision:Number(m[2])}))
      .sort((a,b)=>b.year-a.year||b.revision-a.revision);
    const v=versions[0];if(!v||v.year<2025||v.year>now.getUTCFullYear())throw Error('DGT catalog has no supported COS edition');
    const edition=`COS${v.year}v${v.revision}-S2`;
    return LandSourceDescriptorSchema.parse({schemaVersion:1,datasetKey:'cos',storageKey:key,edition,crs:'EPSG:3763',
      url:`https://geo2.dgterritorio.gov.pt/cos/S2/COS${v.year}/${edition}-gpkg.zip`,catalogUrl:COS,publishedAt:null,discoveredAt:now.toISOString()});
  }
  if(key!=='ifap-baldios2025')throw Error('Unknown land source');
  const years=[...text.matchAll(/(?:\.\/|https:\/\/www\.ifap\.pt\/isip\/ows\/)?resources\/(20\d{2})\/Baldios\.gpkg/gu)]
    .map(m=>Number(m[1])).sort((a,b)=>b-a),year=years[0];
  if(!year||year<2025||year>now.getUTCFullYear())throw Error('IFAP catalog has no published Baldios edition');
  return LandSourceDescriptorSchema.parse({schemaVersion:1,datasetKey:'ifap-baldios',storageKey:key,edition:String(year),crs:'EPSG:4326',
    url:`https://www.ifap.pt/isip/ows/resources/${year}/Baldios.gpkg`,catalogUrl:IFAP,publishedAt:null,discoveredAt:now.toISOString()});
}
async function response(url:string,signal:AbortSignal){
  const r=await fetch(url,{signal,redirect:'error',headers:{'user-agent':'Rockdev-dataset-refresh/1','accept-encoding':'identity'}});
  if(!r.ok)throw Error(`Official land source returned HTTP ${r.status}`);return r;
}
export async function checkLandEdition(key:string,signal:AbortSignal){
  const r=await response(key==='cos2025'?COS:IFAP,signal);let text='',bytes=0;
  for await(const chunk of r.body!){bytes+=chunk.byteLength;if(bytes>2*1024**2)throw Error('Land catalog exceeds 2 MiB');text+=Buffer.from(chunk).toString('utf8');}
  return discoverLandEdition(key,text);
}
export async function downloadLandEdition(descriptor:LandSourceDescriptor,path:string,signal:AbortSignal){
  LandSourceDescriptorSchema.parse(descriptor);
  const r=await response(descriptor.url,signal),length=r.headers.get('content-length'),size=length===null?null:Number(length);
  if(size!==null&&(!Number.isSafeInteger(size)||size<1||size>1024**3))throw Error('Land download size exceeds bound');
  const fd=await open(path,'wx',0o600),hash=createHash('sha256');let bytes=0;
  try{for await(const chunk of r.body!){signal.throwIfAborted();bytes+=chunk.byteLength;if(bytes>1024**3)throw Error('Land download exceeds 1 GiB');
    hash.update(chunk);await fd.write(chunk);}if(!bytes||size!==null&&bytes!==size)throw Error('Incomplete land download');await fd.sync();
  }finally{await fd.close();}
  return {sha256:hash.digest('hex'),byteSize:bytes,etag:r.headers.get('etag'),lastModified:r.headers.get('last-modified')};
}

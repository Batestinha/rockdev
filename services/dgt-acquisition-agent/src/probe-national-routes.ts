// Image-owned, read-only provider preflight. It emits only exact origins, bucket
// prefixes and sizes. Credentials, cookies and signed object URLs never leave it.
import {z} from 'zod';
import {loadConfig} from './config.js';
import {PlatformCredentialClient} from './api-client.js';
import {DgtProviderSession,dgtRangeObjectSize} from './provider.js';
import {inspectResponse,safeJson,safeOpenStream} from './safe-network.js';
const config=await loadConfig(),platform=new PlatformCredentialClient(config),provider=new DgtProviderSession();
const lease=await platform.lease('PREVIEW');
if(await provider.authenticate(lease.login,lease.password)!=='VALID')throw new Error('DGT preflight authentication failed');
const samples=[[-9.05,38.47],[-8.63,41.17],[-7.49,40.11],[-7.94,37.16],[-8.85,37.72],[-7.86,38.57],[-8.43,40.20],[-8.0,41.78],[-6.76,41.8],[-8.11,42.0]];
const routes=new Map<string,{origin:string;pathPrefix:string}>(),results=[];
const endpoint='https://cdd.dgterritorio.gov.pt',policy={origins:[endpoint],pathPrefixes:['/dgt-be/v1/']};
for(const [x,y] of samples) {
 try {
  const document=await safeJson(`${endpoint}/dgt-be/v1/search`,{method:'POST',headers:{'content-type':'application/json'},
    body:Buffer.from(JSON.stringify({collections:['MDT-50cm'],bbox:[x!-.005,y!-.005,x!+.005,y!+.005],limit:1})),
    policy,cookieJar:provider.cookieJar(),pacer:provider.pacer(),timeoutMs:30000,maximumBodyBytes:2*1024**2},
    z.object({features:z.array(z.object({assets:z.record(z.object({href:z.string().url()}).passthrough())}).passthrough()).max(1)}).passthrough());
  const href=document.features[0]?.assets.data?.href;
  if(!href){results.push({longitude:x,latitude:y,available:false});continue;}
  const asset=new URL(href);
  if(asset.origin!==endpoint||!/^\/dgt-be\/v1\/download\/[a-f0-9]{64}$/u.test(asset.pathname))throw new Error('unreviewed DGT entry route');
  let download=asset,downloadPolicy=policy;
  let response=await inspectResponse(asset,{method:'GET',headers:{range:'bytes=0-0'},policy,cookieJar:provider.cookieJar(),pacer:provider.pacer(),timeoutMs:30000});
  routes.set(endpoint+'/dgt-be/v1/download/',{origin:endpoint,pathPrefix:'/dgt-be/v1/download/'});
  if([301,302,303,307,308].includes(response.status)) {
    if(typeof response.headers.location!=='string'||response.headers.location.length>4096)throw new Error('invalid DGT redirect');
    const target=new URL(response.headers.location,asset);
    if(target.protocol!=='https:'||target.username||target.password||target.hash||!/^stor-[0-9]{3}\.a\.acnca\.pt$/u.test(target.hostname)||target.port!=='9000')
      throw new Error('provider redirect needs new origin review');
    const pathPrefix='/'+target.pathname.split('/')[1]+'/';
    if(!/^\/[A-Za-z0-9._-]+\/$/u.test(pathPrefix))throw new Error('unreviewed DGT object bucket');
    routes.set(target.origin+pathPrefix,{origin:target.origin,pathPrefix});
    download=target;downloadPolicy={origins:[target.origin],pathPrefixes:[pathPrefix]};
    response=await inspectResponse(target,{method:'GET',headers:{range:'bytes=0-0'},policy:{origins:[target.origin],pathPrefixes:[pathPrefix]},pacer:provider.pacer(),timeoutMs:30000});
  }
  if(response.status!==206){results.push({longitude:x,latitude:y,available:true,downloadable:false,httpStatus:response.status});continue;}
  const size=dgtRangeObjectSize(response.status,response.headers);
  const transfer=await safeOpenStream(download,{method:'GET',headers:{range:'bytes=0-0'},policy:downloadPolicy,
    cookieJar:provider.cookieJar(),pacer:provider.pacer(),timeoutMs:30000});
  try {
    if(dgtRangeObjectSize(transfer.status,transfer.headers)!==size)throw Error('range size changed');
    let received=0;for await(const chunk of transfer.stream){received+=chunk.length;if(received>1)throw Error('range body exceeded bound');}
    if(received!==1)throw Error('range body was incomplete');
    results.push({longitude:x,latitude:y,available:true,downloadable:true,byteSize:size,bytesTransferred:received});
  }finally{transfer.stream.destroy();}
 }catch(error){results.push({longitude:x,latitude:y,downloadable:false,errorCode:error instanceof Error&&'code' in error?String(error.code).slice(0,128):'preflight_failed'});}
}
if(routes.size<1||routes.size>16)throw new Error('DGT route inventory exceeds its reviewed bound');
process.stdout.write(JSON.stringify({schemaVersion:1,checkedAt:new Date().toISOString(),collectionId:'MDT-50cm',routes:[...routes.values()],samples:results})+'\n');
if(results.some(r=>'downloadable' in r&&r.downloadable===false))process.exitCode=1;

/** Read-only, credential-free WMS qualification. Never contacts a 3D provider. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open,constants} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {wmsRequest} from '@topomare/rockdev-map-delivery';
import {DGT_ONLINE_SCALES,ORTHOPHOTO_DELIVERY_POLICY} from './lib/orthophoto-delivery-policy.js';
const locations=[{name:'Lisbon',longitude:-9.14,latitude:38.73},{name:'Porto',longitude:-8.61,latitude:41.16},
  {name:'Evora',longitude:-7.91,latitude:38.57},{name:'Faro',longitude:-7.94,latitude:37.03},
  {name:'Sesimbra',longitude:-9.10,latitude:38.45},{name:'Braga',longitude:-8.42,latitude:41.55}];
export async function qualifyOrthophotoDelivery(fetcher:typeof fetch=fetch,rounds=3){
  assert(Number.isInteger(rounds)&&rounds>=2&&rounds<=3);
  const samples=[];
  for(let round=1;round<=rounds;round++)for(const policy of DGT_ONLINE_SCALES){
    const sites=policy.sourceId==='dgt-ortofotos-2021'?locations.filter(p=>['Porto','Braga'].includes(p.name)):locations.filter(p=>p.name!=='Braga');
    for(const site of sites)for(const z of [policy.minimumZoom,policy.minimumZoom===5?13:16]){
      const worldX=(site.longitude+180)/360*2**z,worldY=(1-Math.asinh(Math.tan(site.latitude*Math.PI/180))/Math.PI)/2*2**z,
        x=Math.floor(worldX),y=Math.floor(worldY),px=Math.min(255,Math.floor((worldX-x)*256)),py=Math.min(255,Math.floor((worldY-y)*256));
      const url=wmsRequest({kind:'WMS_RASTER',baseUrl:policy.baseUrl,version:'1.3.0',spatialReference:'EPSG:3857',layers:policy.layers,styles:'',format:'image/png',tileSize:256},z,x,y);
      const started=Date.now();
      try{
        const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
        assert.equal(response.status,200);assert(/^image\/png(?:;|$)/i.test(response.headers.get('content-type')??''));
        assert(response.body);const chunks:Uint8Array[]=[];let size=0;
        for await(const chunk of response.body){size+=chunk.byteLength;assert(size<=8*1024**2);chunks.push(chunk);}
        const bytes=Buffer.concat(chunks),decoded=await sharp(bytes,{limitInputPixels:65536}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
        assert.equal(decoded.info.width,256);assert.equal(decoded.info.height,256);assert.equal(decoded.info.channels,4);
        const alpha=decoded.data.filter((_v,i)=>i%4===3),nontransparent=alpha.filter(v=>v>0).length,centreAlpha=alpha[py*256+px]!;
        samples.push({round,sourceId:policy.sourceId,site:site.name,tile:[z,x,y],milliseconds:Date.now()-started,
          byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),nontransparent,centreAlpha,passed:nontransparent>0&&centreAlpha>0});
      }catch(error){samples.push({round,sourceId:policy.sourceId,site:site.name,tile:[z,x,y],milliseconds:Date.now()-started,passed:false,
        reason:error instanceof Error?error.name:'UnknownError'});}
    }
  }
  return {policy:ORTHOPHOTO_DELIVERY_POLICY,observedAt:new Date().toISOString(),rounds,samples,passed:samples.every(s=>s.passed)};
}
async function main(){
  const args=process.argv.slice(2);assert(args.length===2&&args[0]==='--output'&&isAbsolute(args[1]!));
  const file=await open(args[1]!,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{const result=await qualifyOrthophotoDelivery();await file.writeFile(JSON.stringify(result,null,2)+'\n');await file.sync();
    console.log(JSON.stringify({passed:result.passed,samples:result.samples.length,output:args[1]}));if(!result.passed)process.exitCode=1;
  }finally{await file.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(error.name);process.exitCode=1;});

import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {geologyContains,LnegLocalMapSchema} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';

const [packetPath,storeRoot,sourceRoot,outputPath]=process.argv.slice(2);
if(!packetPath?.startsWith('/')||!storeRoot?.startsWith('/')||!sourceRoot?.startsWith('/')||
  !outputPath?.startsWith('/'))throw Error('Usage: check-lneg-200k-wms-alignment.ts <200k-intake> <store> <source-dir> <output.json>');
const packet=JSON.parse(await readFile(packetPath,'utf8')) as {maps:unknown[]};
const maps=packet.maps.map(item=>LnegLocalMapSchema.parse(item));
const samples=[
  ['cgp200k-folha-1',-8.713955986278783,41.625327401889535],
  ['cgp200k-folha-2',-7.535631010009192,41.547165],
  ['cgp200k-folha-4',-7.471206360813411,40.3865545],
  ['cgp200k-folha-6',-7.574375000824972,38.9452625],
  ['cgp200k-folha-7',-8.846810425851269,37.571892500000004],
  ['cgp200k-folha-8',-7.810646208920802,37.502322],
] as const;
if(maps.length!==samples.length)throw Error('Official 1:200k sheet inventory changed');
const reader=new PublishedRasterReader(artifact=>Promise.resolve(resolve(storeRoot,artifact.key)));
const prepared=async(bytes:Buffer)=>{
  const gray=await sharp(bytes).flatten({background:'#ffffff'}).greyscale().blur(1).raw().toBuffer();
  const alpha=await sharp(bytes).ensureAlpha().raw().toBuffer();
  const edge=new Float32Array(256*256),mask=new Uint8Array(256*256);
  for(let y=1;y<255;y++)for(let x=1;x<255;x++){
    const i=y*256+x;
    edge[i]=Math.abs(gray[i+1]!-gray[i-1]!)+Math.abs(gray[i+256]!-gray[i-256]!);
    mask[i]=alpha[i*4+3]!>200?1:0;
  }
  return {edge,mask};
};
const correlation=(a:Awaited<ReturnType<typeof prepared>>,b:Awaited<ReturnType<typeof prepared>>,dx:number,dy:number)=>{
  let n=0,sumA=0,sumB=0,sumAA=0,sumBB=0,sumAB=0;
  for(let y=10;y<246;y++)for(let x=10;x<246;x++){
    const i=y*256+x,j=(y+dy)*256+x+dx;if(!a.mask[i]||!b.mask[j])continue;
    const v=a.edge[i]!,w=b.edge[j]!;n++;sumA+=v;sumB+=w;sumAA+=v*v;sumBB+=w*w;sumAB+=v*w;
  }
  const variance=(sumAA-sumA*sumA/n)*(sumBB-sumB*sumB/n);
  return {correlation:variance>0?(sumAB-sumA*sumB/n)/Math.sqrt(variance):0,pixels:n};
};
const records=[];
await mkdir(sourceRoot,{recursive:true});
for(const [id,lon,lat] of samples){
  const map=maps.find(item=>item.id===id);
  if(!map||map.scale!==200000||!geologyContains([lon,lat],map.footprint))
    throw Error(`Official sample left its map footprint: ${id}`);
  const z=13,n=2**z,x=Math.floor((lon+180)/360*n),
    y=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n),metres=20037508.342789244;
  const box=[(x/n*2-1)*metres,(1-(y+1)/n*2)*metres,((x+1)/n*2-1)*metres,(1-y/n*2)*metres];
  const url=new URL('https://sig.lneg.pt/server/rest/services/CGP200k/MapServer/export');
  url.search=new URLSearchParams({bbox:box.join(','),bboxSR:'3857',imageSR:'3857',size:'256,256',
    format:'png32',transparent:'true',layers:'show:0',f:'image'}).toString();
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok||Number(response.headers.get('content-length')??0)>3*1024**2)
    throw Error(`Official 1:200k WMS request failed: ${id}`);
  const source=Buffer.from(await response.arrayBuffer());
  if(source.length>3*1024**2||!source.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))
    throw Error(`Official 1:200k WMS response was not a bounded PNG: ${id}`);
  const sha=createHash('sha256').update(source).digest('hex');
  const sourcePath=resolve(sourceRoot,`${sha}.png`);
  const handle=await open(sourcePath,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o444);
  try{await handle.writeFile(source);await handle.sync();}finally{await handle.close();}
  const local=await reader.artifactPixels(map.tiles.artifact,z,x,y);
  if(!local)throw Error(`Local 1:200k raster lacks its official WMS sample: ${id}`);
  const localPng=await sharp(local,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
  const a=await prepared(source),b=await prepared(localPng);
  const shifts=[];
  for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++)shifts.push({dx,dy,...correlation(a,b,dx,dy)});
  shifts.sort((left,right)=>right.correlation-left.correlation);
  const best=shifts[0]!;
  const metresPerPixel=40075016.68557849/2**z/256*Math.cos(lat*Math.PI/180);
  const record={id,point:[lon,lat],tile:[z,x,y],officialUrl:url.href,officialSha256:sha,
    localRasterSha256:map.tiles.artifact.sha256,bestShiftPixels:[best.dx,best.dy],
    bestCorrelation:best.correlation,sharedPixels:best.pixels,
    estimatedOffsetMetres:Math.hypot(best.dx,best.dy)*metresPerPixel};
  records.push(record);
  process.stdout.write(JSON.stringify(record)+'\n');
}
if(records.some(item=>item.sharedPixels<3000||item.bestCorrelation<0.55||item.estimatedOffsetMetres>50))
  throw Error('Official WMS and local 1:200k raster alignment requires review');
const evidence={contract:'topomare.rockdev.lneg-200k-wms-alignment.v1',observedAt:new Date().toISOString(),records};
await writeFile(outputPath,JSON.stringify(evidence,null,2)+'\n',{flag:'wx',mode:0o444});
process.stdout.write(JSON.stringify({sheets:records.length,maximumOffsetMetres:Math.max(...records.map(r=>r.estimatedOffsetMetres))})+'\n');

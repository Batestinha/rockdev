import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
import {readFile,open} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
let activeReads=0;
const pendingReads:Array<()=>void>=[];
// Read retained public map bytes through the authorized SSH command channel;
// this host intentionally does not permit SSH TCP forwarding.
async function retainedBytes(path:string,range?:string){
  if(!/^\/[A-Za-z0-9_./-]+$/.test(path)||path.includes('..')||range&&!/^\d+-\d+$/.test(range))throw Error('Invalid retained asset request');
  if(activeReads>=4){if(pendingReads.length>=256)throw Error('Retained fixture read queue exceeded');await new Promise<void>(resolve=>pendingReads.push(resolve));}
  activeReads++;
  try{
  const {stdout}=await execute('ssh',['strongsidecar','curl','--silent','--show-error','--max-time','30','--max-filesize','8388608','--dump-header','-',
    ...(range?['--range',range]:[]),'http://127.0.0.1:3330'+path],{encoding:'buffer',maxBuffer:8*1024**2+65536,timeout:35000});
  const split=stdout.indexOf('\r\n\r\n');if(split<0||split>65536)throw Error('Invalid retained asset response');
  const header=stdout.subarray(0,split).toString('ascii'),status=Number(/^HTTP\/1\.1 (\d+)/.exec(header)?.[1]);
  const bytes=stdout.subarray(split+4),type=/^Content-Type: ([^\r\n]+)/im.exec(header)?.[1]??'application/octet-stream';
  return {status,bytes,type};
  }finally{activeReads--;pendingReads.shift()?.();}
}
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'};
export default defineConfig({root:fileURLToPath(new URL('./',import.meta.url)),publicDir:fileURLToPath(new URL('../../public',import.meta.url)),
  build:{outDir:'/tmp/rockdev-outdoor-navigation-20261011-style',emptyOutDir:false},worker:{format:'es'},
  preview:{host:'127.0.0.1',port:5188,strictPort:true,headers},plugins:[react(),{name:'retained-outdoor-qualification',configurePreviewServer(server){
    server.middlewares.use(async(request,response,next)=>{
      const root=process.env.ROCKDEV_OUTDOOR_TEST_DATA,manifest=process.env.ROCKDEV_OUTDOOR_TEST_MANIFEST;
      if(!root||!manifest)return next();
      const url=new URL(request.url??'/','http://127.0.0.1');
      if(!url.pathname.startsWith('/__'))return next();
      try{
        const current=JSON.parse(await readFile(manifest,'utf8'));
        if(url.pathname==='/__catalog'){
          const overview=current.artifacts.find((a:{artifactId:string})=>a.artifactId==='dgt-ortofotos-2018-local-overview');
          const overviewSource=current.catalog.coverage.find((s:{sourceId:string})=>s.sourceId==='dgt-ortofotos-2018-overview');
          current.catalog.sources=current.catalog.sources.map((source:{sourceId:string;urlTemplate?:string;mosaic?:boolean})=>{
            if(source.sourceId!=='ortofotos')return source;
            const {urlTemplate,mosaic,...common}=source;
            return {...common,kind:'RASTER_PMTILES',format:'PNG',minimumZoom:0,maximumZoom:13,
              coverage:overviewSource.coverage,rights:overviewSource.rights,attribution:overviewSource.attribution,
              archiveUrl:'https://rockdev.topomare.de/maps/'+overview.fileName,archiveSha256:overview.sha256,archiveByteSize:overview.byteSize};
          });
          response.setHeader('Content-Type','application/json');response.end(JSON.stringify(current.catalog));return;
        }
        if(url.pathname.startsWith('/__archives/')){
          const name=url.pathname.split('/').at(-1),artifact=current.artifacts.find((a:{fileName:string})=>a.fileName===name);
          if(!artifact||!name?.endsWith('.pmtiles'))throw Error('Unknown retained archive');
          const range=/^bytes=(\d+)-(\d+)$/.exec(request.headers.range??'');if(!range)throw Error('A bounded range is required');
          const start=Number(range[1]),end=Math.min(Number(range[2]),artifact.byteSize-1);
          if(start>end||end-start>=8*1024**2)throw Error('Range exceeded fixture bound');
          let bytes:Buffer;
          if(name.startsWith('outdoor-')){
            const file=await open(join(root,name),'r');try{bytes=Buffer.alloc(end-start+1);const read=await file.read(bytes,0,bytes.length,start);if(read.bytesRead!==bytes.length)throw Error('Truncated local archive');}finally{await file.close();}
          }else{
            const upstream=await retainedBytes('/maps/'+name,`${start}-${end}`);
            if(upstream.status!==206||upstream.bytes.length!==end-start+1)throw Error('Retained upstream range failed');
            bytes=upstream.bytes;
          }
          response.writeHead(206,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Content-Range':`bytes ${start}-${end}/${artifact.byteSize}`,'ETag':'"'+artifact.sha256+'"'});response.end(bytes);return;
        }
        if(/^\/__upstream\/api\/v4\/rockdev\/map-tiles\/ortofotos\/[A-Za-z0-9-]+\/\d+\/\d+\/\d+\.png$/.test(url.pathname)){
          const upstream=await retainedBytes(url.pathname.slice('/__upstream'.length));
          if(upstream.bytes.length>2*1024**2)throw Error('Imagery tile exceeds fixture bound');
          response.writeHead(upstream.status,{'Content-Type':upstream.type});response.end(upstream.bytes);return;
        }
        response.writeHead(404);response.end();
      }catch(error){response.writeHead(502);response.end(String(error));}
    });
  }}]});

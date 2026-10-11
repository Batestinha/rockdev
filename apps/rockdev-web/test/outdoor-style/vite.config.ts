import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
import {readFile,open} from 'node:fs/promises';
import {join} from 'node:path';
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
          const previous=JSON.parse(await readFile(join(root,'previous-deployment.json'),'utf8'));
          current.catalog.sources=current.catalog.sources.map((source:{sourceId:string})=>source.sourceId==='ortofotos'?previous.catalog.sources.find((s:{sourceId:string})=>s.sourceId==='ortofotos'):source);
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
            const upstream=await fetch('http://127.0.0.1:5189/maps/'+name,{headers:{Range:`bytes=${start}-${end}`},signal:AbortSignal.timeout(20_000)});
            if(upstream.status!==206||Number(upstream.headers.get('content-length'))!==end-start+1)throw Error('Retained upstream range failed');
            bytes=Buffer.from(await upstream.arrayBuffer());if(bytes.length!==end-start+1)throw Error('Upstream range changed');
          }
          response.writeHead(206,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Content-Range':`bytes ${start}-${end}/${artifact.byteSize}`,'ETag':'"'+artifact.sha256+'"'});response.end(bytes);return;
        }
        if(/^\/__upstream\/api\/v4\/rockdev\/map-tiles\/ortofotos\/[A-Za-z0-9-]+\/\d+\/\d+\/\d+\.png$/.test(url.pathname)){
          const upstream=await fetch('http://127.0.0.1:5189'+url.pathname.slice('/__upstream'.length),{signal:AbortSignal.timeout(30_000)});
          const bytes=Buffer.from(await upstream.arrayBuffer());if(bytes.length>2*1024**2)throw Error('Imagery tile exceeds fixture bound');
          response.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')??'image/png'});response.end(bytes);return;
        }
        response.writeHead(404);response.end();
      }catch(error){response.writeHead(502);response.end(String(error));}
    });
  }}]});

// Candidate static assets at the public origin; APIs use the real, TLS-verified public gateway.
// No API fixtures, storage shims, authentication fixtures or manually populated caches.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createHttpsServer,request as upstreamRequest} from 'node:https';
import {connect} from 'node:net';
import * as zlib from 'node:zlib';
import {readFile,stat,writeFile} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {promisify} from 'node:util';
const run=promisify(execFile);
const host='rockdev.topomare.de';
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.pbf':'application/x-protobuf','.woff2':'font/woff2','.wasm':'application/wasm'};
export async function createCandidateUiProxy({root,privateDir,loseOfflineCommitAcknowledgement=false,onOfflineBatchResponse}){
  assert.equal(root,resolve(root));assert.equal(privateDir,resolve(privateDir));
  const index=await readFile(join(root,'index.html'));
  assert.ok(index.includes(Buffer.from('/assets/')));
  const certificate=join(privateDir,'candidate-static-ca.pem'),key=join(privateDir,'candidate-static-ca.key');
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN=Rockdev candidate static test CA',
    '-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout',key,'-out',certificate],{maxBuffer:16384});
  const leaf=join(privateDir,'candidate-static-leaf.pem'),leafKey=join(privateDir,'candidate-static-leaf.key'),
    csr=join(privateDir,'candidate-static-leaf.csr'),extensions=join(privateDir,'candidate-static-leaf.ext');
  await writeFile(extensions,'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+host+'\n',{mode:0o600});
  await run('openssl',['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN='+host,'-keyout',leafKey,'-out',csr],{maxBuffer:16384});
  await run('openssl',['x509','-req','-in',csr,'-CA',certificate,'-CAkey',key,'-CAcreateserial','-days','2','-extfile',extensions,'-out',leaf],{maxBuffer:16384});
  const sockets=new Set(),requests=new Set();let apiRequests=0,publicMapRequests=0,staticRequests=0,lostOfflineCommit;
  const https=createHttpsServer({key:await readFile(leafKey),cert:Buffer.concat([await readFile(leaf),await readFile(certificate)])},async(req,res)=>{
    if(req.headers.host!==host){res.writeHead(421);res.end();return;}
    const path=new URL(req.url,'https://'+host).pathname;
    if(path.startsWith('/api/')||path.startsWith('/platform-api/')||path.startsWith('/maps/')){
      if(path.startsWith('/maps/'))publicMapRequests++;else apiRequests++;
      const upstream=upstreamRequest('https://'+host+req.url,{method:req.method,headers:req.headers,timeout:55000},reply=>{
        if(path==='/api/v9/rockdev/offline/batches'&&req.method==='POST'&&onOfflineBatchResponse){
          // Fault the actual network response, including service-worker fetches.
          // Retain and forward the original bytes and compression headers.
          const chunks=[];let size=0;
          reply.on('data',chunk=>{size+=chunk.length;if(size>2_097_152){reply.destroy();res.destroy();}else chunks.push(chunk);});
          reply.on('error',()=>res.destroy());
          reply.on('end',()=>{
            if(size>2_097_152)return;
            const bytes=Buffer.concat(chunks);let body;
            try{
              const encoding=reply.headers['content-encoding'];
              const decoded=encoding==='gzip'?zlib.gunzipSync(bytes,{maxOutputLength:2_097_152}):
                encoding==='br'?zlib.brotliDecompressSync(bytes,{maxOutputLength:2_097_152}):
                encoding==='deflate'?zlib.inflateSync(bytes,{maxOutputLength:2_097_152}):
                encoding==='zstd'?zlib.zstdDecompressSync(bytes,{maxOutputLength:2_097_152}):bytes;
              body=JSON.parse(decoded.toString('utf8'));
            }catch{}
            const dropped=loseOfflineCommitAcknowledgement&&!lostOfflineCommit&&body?.schemaVersion===9&&
              body.stage==='COMMITTED'&&body.results?.some(result=>result.status==='APPLIED'&&result.drawingRevisionId);
            if(dropped)lostOfflineCommit={batchId:body.batchId,operationIds:body.results.map(result=>result.operationId)};
            onOfflineBatchResponse({status:reply.statusCode,body,dropped,
              contentType:reply.headers['content-type'],contentEncoding:reply.headers['content-encoding'],byteLength:bytes.length});
            if(dropped){res.destroy();return;}
            res.writeHead(reply.statusCode,reply.headers);res.end(bytes);
          });return;
        }
        res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);reply.on('error',()=>res.destroy());
      });
      requests.add(upstream);upstream.on('close',()=>requests.delete(upstream));
      upstream.on('timeout',()=>upstream.destroy());upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
      req.on('aborted',()=>upstream.destroy());req.pipe(upstream);return;
    }
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return;}
    try{
      const candidate=resolve(root,'.'+decodeURIComponent(path));
      assert.ok(candidate===root||candidate.startsWith(root+sep));
      const file=await stat(candidate).then(async s=>s.isFile()?candidate:s.isDirectory()?
        await stat(join(candidate,'index.html')).then(index=>index.isFile()?join(candidate,'index.html'):null,()=>null):null,()=>null);
      const html=path==='/'||!!req.headers.accept?.includes('text/html');
      if(!file&&!html){res.writeHead(404);res.end();return;}
      const bytes=file?await readFile(file):index;
      assert.ok(bytes.length<=33554432);
      const extension=file?.slice(file.lastIndexOf('.'))??'.html';staticRequests++;
      const handoff=path.startsWith('/drawpile-auth/');
      res.writeHead(200,{'content-type':mime[extension]??'application/octet-stream','content-length':bytes.length,
        'cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'require-corp',
        'cross-origin-resource-policy':'same-site',
        'permissions-policy':'cross-origin-isolated=(self "https://rockdevdraw.topomare.de")',
        'cache-control':extension==='.html'||path==='/sw.js'?'no-cache':'public, max-age=31536000, immutable',
        ...(handoff?{'cache-control':'no-store','cross-origin-embedder-policy':'require-corp',
          'cross-origin-resource-policy':'same-site','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors https://rockdevdraw.topomare.de https://rockdev.topomare.de; base-uri 'none'; form-action 'none'"}:{}),
        ...(path==='/sw.js'?{'service-worker-allowed':'/'}:{})});res.end(req.method==='HEAD'?undefined:bytes);
    }catch{if(!res.headersSent)res.writeHead(404);res.end();}
  });
  https.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
  await new Promise(resolve=>https.listen(0,'127.0.0.1',resolve));
  const proxy=createHttpServer((req,res)=>{res.writeHead(405);res.end();});
  proxy.on('connect',(req,client,head)=>{
    const target=/^([a-z0-9.-]+):443$/u.exec(req.url);
    if(!target){client.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
    const targetHost=target[1];
    if(!targetHost.endsWith('.topomare.de')&&!targetHost.endsWith('.googleapis.com')&&
      !targetHost.endsWith('.gstatic.com')&&!targetHost.endsWith('.google.com')&&
      !targetHost.endsWith('.basemaps.cartocdn.com')&&targetHost!=='tile.openstreetmap.org'){
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;
    }
    const upstream=connect(targetHost===host?https.address().port:443,targetHost===host?'127.0.0.1':targetHost);
    sockets.add(client);sockets.add(upstream);
    client.on('close',()=>sockets.delete(client));upstream.on('close',()=>sockets.delete(upstream));
    client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());
    upstream.on('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream);upstream.pipe(client);});
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  return {server:'http://127.0.0.1:'+proxy.address().port,certificate,
    evidence:()=>({candidateStaticProxy:true,publicGatewayApis:true,apiRequests,publicMapRequests,staticRequests}),
    close:async()=>{for(const request of requests)request.destroy();for(const socket of sockets)socket.destroy();https.closeAllConnections();proxy.closeAllConnections();await Promise.all([new Promise(r=>proxy.close(r)),new Promise(r=>https.close(r))]);}};
}

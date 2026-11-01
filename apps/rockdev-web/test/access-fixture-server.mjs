import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {buildAccessBrowserFixture} from './build-access-browser-fixture.mjs';
import {canonicalJson} from '../../../packages/contracts/dist/index.js';
export async function accessFixtureServer({promenade=false}={}){
 const assets=await buildAccessBrowserFixture(),fixture=JSON.parse(await readFile(new URL(promenade?'./fixtures/telpark-west-promenade.json':'./fixtures/telpark-california.json',import.meta.url),'utf8'));
 const manifest=canonicalJson(fixture.manifest),shard=canonicalJson(fixture.shard),reads={manifest:0,shard:0};
 const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1:17859');
  if(u.pathname==='/'){res.setHeader('content-type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>');}
  const body=assets.get(u.pathname.slice(1));if(body){res.setHeader('content-type',u.pathname.endsWith('.css')?'text/css':'application/javascript');return res.end(Buffer.from(body));}
  const kind=u.pathname.endsWith('/manifest')?'manifest':u.pathname.includes('/shards/')?'shard':null;
  if(kind){reads[kind]++;await new Promise(resolve=>setTimeout(resolve,180));res.setHeader('content-type','application/json');return res.end(kind==='manifest'?manifest:shard);}
  // The matcher also merges saved Rockdev trails; this isolated network has none.
  if(u.pathname==='/api/v1/rockdev/path-network'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({sections:[],nextCursor:null}));}
  if(u.pathname.endsWith('/access/network')){res.setHeader('content-type','application/json');return res.end(JSON.stringify({network:fixture.network}));}
  res.statusCode=404;res.end('Isolated fixture: no production services');
 });await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(17859,'127.0.0.1',resolve);});
 return {fixture,reads,close:()=>new Promise(resolve=>server.close(resolve))};
}

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// Synthetic import + staged verification under the production API's V8 limit.
// The database double regenerates retained rows on demand, avoiding a second
// in-process database. No service, credentials, fixture files or network needed.
const bundle=await build({stdin:{resolveDir:dirname(fileURLToPath(import.meta.url)),loader:'ts',contents:`
  import assert from 'node:assert/strict';
  import {createHash} from 'node:crypto';
  import {acquireScanningSource} from '../src/rockdev/scanning-source-adapters.js';
  import {scanningSourceSink,verifyStagedSource} from '../src/rockdev/scanning-source-staging.js';
  const ballast=Array(10_000_000).fill(.5),total=29,vertices=20_000;
  function feature(index){const points=Array.from({length:vertices},(_,i)=>[-9+.01*Math.cos(i*2*Math.PI/vertices),38+.01*Math.sin(i*2*Math.PI/vertices)]);
    points.push(points[0]);return {id:String(index),name:'Area '+index,properties:{OBJECTID:index,name:'Area '+index},geometry:{type:'Polygon',coordinates:[points]}};}
  let staged=0;
  const db={release(){},async query(sql,values){
    if(sql.startsWith('SELECT 1'))return {rowCount:1,rows:[{}]};
    if(sql.startsWith('INSERT')){staged=total;return {rowCount:total,rows:[]};}
    if(sql.includes('SELECT ordinal,packet')){const from=values[2],limit=Number(sql.match(/LIMIT (\\d+)/)[1]);
      return {rows:Array.from({length:Math.min(limit,Math.max(0,staged-from))},(_,i)=>({ordinal:from+i,packet:feature(from+i+1)}))};}
    return {rowCount:0,rows:[]};
  }};
  const pool={connect:async()=>db},claim={snapshotId:'00000000-0000-4000-8000-000000000001',claimToken:'00000000-0000-4000-8000-000000000002'};
  const read=async url=>{
    const value=url.searchParams.has('returnCountOnly')?{count:total}:url.searchParams.has('returnIdsOnly')?
      {objectIdFieldName:'OBJECTID',objectIds:Array.from({length:total},(_,i)=>i+1)}:
      {type:'FeatureCollection',features:Array.from({length:total},(_,i)=>{const f=feature(i+1);return {...f,type:'Feature'};})};
    const json=JSON.stringify(value);return {value,byteSize:Buffer.byteLength(json),sha256:createHash('sha256').update(json).digest('hex')};
  };
  const result=await acquireScanningSource({key:'arcgis-feature-service',kind:'LIVE_SERVICE',config:{url:'https://example.org/layer'}},
    new AbortController().signal,read,scanningSourceSink(pool,claim));
  await verifyStagedSource(db,claim,result.staged);
  assert.equal(result.staged.featureCount,total);assert.equal(ballast.at(-1),.5);
  console.log(JSON.stringify({features:total,positions:total*(vertices+1),heapLimitMiB:256,maxRssKiB:process.resourceUsage().maxRSS}));
`},bundle:true,write:false,platform:'node',format:'esm',target:'node22',banner:{js:'import {createRequire as __createRequire} from "node:module"; const require=__createRequire(import.meta.url);'}});
const child=spawn(process.execPath,['--max-old-space-size=256','--input-type=module'],{stdio:['pipe','pipe','pipe']});
let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>65536)child.kill();});
child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-16384);});
const timeout=setTimeout(()=>child.kill(),120000);
child.stdin.on('error',()=>{});child.stdin.end(bundle.outputFiles[0].contents);
try{
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(code,0,stderr);const report=JSON.parse(stdout);assert.equal(report.features,29);
  assert.ok(report.maxRssKiB<512*1024,JSON.stringify(report));console.log('Source memory regression passed:',report);
}finally{clearTimeout(timeout);}

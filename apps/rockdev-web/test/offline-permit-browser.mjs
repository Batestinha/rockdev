import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,firefox,webkit} from 'playwright-core';

assert(!process.env.ROCKDEV_TEST_BROWSER||['chromium','firefox','webkit'].includes(process.env.ROCKDEV_TEST_BROWSER));
const repository=path.resolve(import.meta.dirname,'../../..');
const directory=await mkdtemp(path.join(tmpdir(),'rockdev-offline-permit-browser-'));
console.log(JSON.stringify({owner:'offline-permit-browser',transientDirectory:directory,removalCondition:'finally'}));
await build({absWorkingDir:repository,entryPoints:['apps/rockdev-web/test/browser-offline-permit.ts'],
  bundle:true,format:'esm',platform:'browser',target:'es2022',outfile:path.join(directory,'bundle.js'),
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  alias:{'@topomare/rockdev-contracts':path.join(repository,'packages/contracts/src/index.ts')}});
const server=createServer(async(request,response)=>{
  if(request.url==='/bundle.js'){
    response.writeHead(200,{'content-type':'text/javascript'});
    response.end(await readFile(path.join(directory,'bundle.js')));return;
  }
  response.writeHead(200,{'content-type':'text/html'});
  response.end('<!doctype html><script type="module" src="/bundle.js"></script>');
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const userId='118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b',deviceId='318fd3dd-7f55-7c33-b2c7-66c6f7f14d2d';
const now=Math.floor(Date.now()/1000),contract='topomare.platform.rockdev-offline-permit.v1';
const header=Buffer.from(JSON.stringify({alg:'EdDSA',kid:'browser-test',typ:'rockdev-offline-permit+jwt'})).toString('base64url');
const claims=Buffer.from(JSON.stringify({schemaVersion:1,contract,iss:'topomare-platform',aud:'rockdev-offline-field',
  sub:userId,deviceId,permitId:'418fd3dd-7f55-7c33-b2c7-66c6f7f14d2e',applicationKey:'rockdev',
  permissions:['rockdev.view','rockdev.topo.draw'],iat:now,exp:now+30*24*60*60})).toString('base64url');
const message=`${header}.${claims}`;
const publicKeyJwk=publicKey.export({format:'jwk'});
const permit={schemaVersion:1,contract,token:`${message}.${sign(null,Buffer.from(message),privateKey).toString('base64url')}`,
  keyId:'browser-test',publicKey:{kty:publicKeyJwk.kty,crv:publicKeyJwk.crv,x:publicKeyJwk.x}};
const report=[];
try{
  for(const [name,engine,viewport] of [
    ['chromium',chromium,{width:1280,height:800}],
    ['mobile chromium',chromium,{width:390,height:844}],
    ['firefox',firefox,{width:1280,height:800}],
    ...(process.env.ROCKDEV_TEST_WEBKIT==='1'?[['mobile firefox',firefox,{width:390,height:844}],['webkit',webkit,{width:1280,height:800}],['mobile webkit',webkit,{width:390,height:844}]]:[]),
  ]){
    if(process.env.ROCKDEV_TEST_BROWSER&&engine.name()!==process.env.ROCKDEV_TEST_BROWSER)continue;
    // Protected files require a disk-backed context. WebKit's private contexts
    // expose OPFS but reject getDirectory(), independently of application code.
    const profile=path.join(directory,'profile-'+name.replaceAll(' ','-'));
    console.log(JSON.stringify({browser:name,profile,status:'started'}));
    const context=await engine.launchPersistentContext(profile,{headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),viewport,
      ...(engine===chromium?{executablePath:process.env.CHROMIUM_BINARY??chromium.executablePath(),args:['--no-sandbox']}:{})});
    try{
      const page=await context.newPage();await page.goto(base);
      await page.waitForFunction(()=>typeof window.verifyOfflinePermit==='function');
      const photoId=await page.evaluate(userId=>window.saveProtectedPhoto(userId),userId);
      await page.route('**/*',route=>route.abort());
      const outcome=await page.evaluate(async({permit,userId,deviceId})=>{
        await window.verifyOfflinePermit(permit,userId,deviceId,'rockdev.topo.draw');
        try{await window.verifyOfflinePermit(permit,userId,'518fd3dd-7f55-7c33-b2c7-66c6f7f14d2f');
          return 'wrong device accepted';}catch{return 'verified offline';}
      },{permit,userId,deviceId});
      assert.equal(outcome,'verified offline');
      const protectedPhoto=await page.evaluate(({userId,photoId})=>window.reopenProtectedPhoto(userId,photoId),{userId,photoId});
      assert.deepEqual(protectedPhoto.own,[1,2,3,4]);
      assert.equal(protectedPhoto.other,undefined);
      report.push({browser:name,result:outcome,protectedPhoto:'reopened offline in the same account',network:'disabled after enrollment'});
      console.log(JSON.stringify({...report.at(-1),status:'passed'}));
    }finally{await context.close();}
  }
  assert(report.length>0,'No selected browser cases were run');
  process.stdout.write(`${JSON.stringify({passed:true,report})}\n`);
}finally{server.close();await rm(directory,{recursive:true,force:true});}

import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';

const origin='https://rockdev.topomare.de';
export function remainingStartupMs(startedAt,now=Date.now()){
  assert(Number.isFinite(startedAt)&&Number.isFinite(now)&&now>=startedAt,'Invalid startup clock');
  const remaining=45000-(now-startedAt);assert(remaining>0,'The complete 3D startup exceeded 45 seconds');return remaining;
}
export async function machineCredential(directory,role){
  assert(['admin','viewer','contributor_a','contributor_b'].includes(role));
  const file=await open(join(directory,role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const s=await file.stat();assert(s.isFile()&&s.uid===process.geteuid()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<=4096);
    const credential=JSON.parse(await file.readFile('utf8'));
    assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
    assert(new RegExp('^rockdev-e2e-[a-f0-9]{8}-'+role.replace('_','-')+'$','u').test(credential.username));
    return credential;
  }finally{await file.close();}
}
function totp(seed){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,value=0;
  for(const char of seed){const n=alphabet.indexOf(char);assert(n>=0);value=(value<<5)|n;bits+=5;
    if(bits>=8){bytes.push((value>>>(bits-=8))&255);value&=(1<<bits)-1;}}
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(counter).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
export async function loginMachine(page,credential){
  try{
    await page.goto(origin,{waitUntil:'domcontentloaded',timeout:45000});
    for(let i=0;i<16;i++){
      if(new URL(page.url()).origin===origin&&await page.locator('canvas.maplibregl-canvas').isVisible().catch(()=>false))break;
      if(await page.locator('#username').isVisible()){
        await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
      }else if(await page.locator('#topomare-mfa-select-form').isVisible()){
        await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
      }else if(await page.locator('#topomare-mfa-code').isVisible()){
        await page.waitForTimeout(30050-Date.now()%30000);
        await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
      }else{
        const link=page.locator('a[href*="/auth/login"]').first();if(await link.isVisible())await link.click();
      }
      await page.waitForTimeout(1000);
    }
    await page.waitForURL(url=>url.origin===origin,{timeout:45000});
    await page.locator('canvas.maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  }catch{throw Error('Fresh machine browser login failed; credential-bearing browser call logs were discarded');}
}
export function validateLiveImageryBinding(catalog,expectedCatalogVersion){
  assert(catalog?.schemaVersion===4&&catalog.contract==='topomare.rockdev.map-catalog.v4','Unexpected live map catalogue');
  if(expectedCatalogVersion!==undefined)assert.equal(catalog.catalogVersion,expectedCatalogVersion,'Live catalogue changed');
  const sources=catalog.sources?.filter(source=>source.sourceId==='ortofotos');
  assert(sources?.length===1,'Expected one shared orthophoto mosaic');
  const source=sources[0];assert(source.kind==='XYZ_RASTER'&&source.mosaic===true&&typeof source.sourceVersion==='string');
  const url=new URL(source.urlTemplate),path='/api/v4/rockdev/map-tiles/ortofotos/'+source.sourceVersion+'/{z}/{x}/{y}.png';
  assert(url.origin===origin&&url.pathname===encodeURI(path)&&source.urlTemplate.includes(path),
    'Live orthophoto tile URL differs from its source revision; no paid start is permitted');
  return {catalogVersion:catalog.catalogVersion,sourceVersion:source.sourceVersion,matched:true};
}
export async function verifyLiveBuild(context,{entry,sha256,catalogVersion=process.env.ROCKDEV_ACCEPTANCE_CATALOG}){
  assert(/^\/assets\/index-[\w-]+\.js$/u.test(entry)&&/^[a-f0-9]{64}$/u.test(sha256),'Exact expected compiled source is required');
  const index=await context.request.get(origin+'/');assert.equal(index.status(),200);
  assert((await index.text()).includes('src="'+entry+'"'),'The served build changed');
  const asset=await context.request.get(origin+entry);assert.equal(asset.status(),200);
  assert.equal(createHash('sha256').update(await asset.body()).digest('hex'),sha256,'Live asset differs from the frozen build');
  const response=await context.request.get(origin+'/api/v4/rockdev/map-catalog',{headers:{'cache-control':'no-cache'}});
  assert.equal(response.status(),200,'Live imagery catalogue must be readable before a paid start');
  const imagery=validateLiveImageryBinding(await response.json(),catalogVersion);
  return {entry,sha256,matched:true,imagery};
}
export function validateLiveStart(input,{provider,binding,previousStarts}){
  assert.equal(previousStarts,0,'A case may not spend another start or fall back to another provider');
  assert.equal(input.provider,provider,'Unexpected live provider');
  assert.equal(input.sessionId,binding.sessionId);assert.equal(input.developmentSessionId,binding.developmentSessionId);
  assert(/^[a-f0-9-]{36}$/u.test(input.requestId));
  return {provider:input.provider,requestId:input.requestId,developmentSessionId:input.developmentSessionId};
}
/** Uses only commissioned machine identities through the real public admin API.
 * The grant belongs to this exact case/subject/session and cannot spend >1 start.
 * Credentials, session cookies and CSRF tokens never enter reports. */
export async function authorizeLiveCase({browser,context,page,credentials,role,provider,caseName}){
  const runId=process.env.ROCKDEV_ACCEPTANCE_RUN_ID;assert(/^[a-f0-9-]{36}$/u.test(runId),'A stable audited test run UUID is required');
  const subject=await page.evaluate(async()=>{const r=await fetch('/platform-api/v1/auth/session',{credentials:'same-origin',cache:'no-store'});
    if(!r.ok)throw Error('Session unavailable');const value=await r.json();if(!value.authenticated)throw Error('Not authenticated');return value.user.id;});
  let adminContext=context,adminPage;
  if(role!=='admin'){
    adminContext=await browser.newContext({viewport:{width:800,height:600},locale:'en-US'});
    try{adminPage=await adminContext.newPage();await loginMachine(adminPage,await machineCredential(credentials,'admin'));}
    catch(error){await adminContext.close();throw error;}
  }
  const cookies=await adminContext.cookies(origin),csrf=cookies.find(c=>['__Host-topomare-csrf','topomare_csrf'].includes(c.name))?.value;
  assert(csrf,'Admin session lacks CSRF protection');
  const post=async(path,data)=>{
    const response=await adminContext.request.post(origin+'/api/v2/rockdev/maps/3d/'+path,{data,timeout:30000,
      headers:{origin,'x-topomare-csrf':decodeURIComponent(csrf)}});
    assert(response.ok(),'Audited development API rejected '+path+' ('+response.status()+')');
    return response.status()===204?undefined:response.json();
  };
  const binding={sessionId:randomUUID(),developmentSessionId:randomUUID()};let issued=false,revoked=false;
  const proof={runId,provider,subjectId:subject,...binding,maximumStarts:1,expiresAt:new Date(Date.now()+45*60000).toISOString(),revoked:false};
  const revoke=async()=>{
    try{if(issued&&!revoked){await post('development-sessions/revoke',{developmentSessionId:binding.developmentSessionId});revoked=true;proof.revoked=true;}}
    finally{if(adminContext!==context)await adminContext.close();}
  };
  try{
    const result=await post('development-sessions',{requestId:binding.developmentSessionId,subjectId:subject,sessionId:binding.sessionId,
      credentialKind:'BROWSER_SESSION',maximumStarts:1,expiresAt:proof.expiresAt,purpose:'Live 3D acceptance '+runId+' '+provider+' '+caseName+'; one paid start, monthly free cap enforced'});
    assert.equal(result.developmentSessionId,binding.developmentSessionId);issued=true;
    // Close its window before measurement; the private request context remains
    // only to revoke the grant, without a second map/WebGL renderer running.
    await adminPage?.close();await page.bringToFront();
    await page.evaluate(binding=>{sessionStorage.setItem('rockdev-map-development-session',JSON.stringify(binding));window.dispatchEvent(new Event('rockdev-map-3d-budget-changed'));},binding);
    return {binding,proof,revoke};
  }catch(error){await revoke();throw error;}
}

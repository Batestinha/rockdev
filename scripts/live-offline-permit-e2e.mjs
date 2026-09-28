#!/usr/bin/env node
// Real public browser sessions. Never persist tokens or authentication diagnostics.
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';

const origin='https://rockdev.topomare.de';
const issuer='https://auth.topomare.de/realms/topomare';
const options={};
for(let i=2;i<process.argv.length;i+=2){
  const name=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
  if(!['browser','credentials','output','mobile'].includes(name)||!value||options[name])throw Error('Invalid browser option');
  options[name]=value;
}
assert.ok(['chromium','firefox'].includes(options.browser));
assert.ok(['credentials','output'].every(key=>options[key]?.startsWith('/')&&resolve(options[key])===options[key]));
assert.ok(!options.mobile||options.mobile==='true');
process.umask(0o077);
await mkdir(options.output,{mode:0o700});
const events=[];

function totp(seed){
  const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){
    const n=abc.indexOf(c);if(n<0)throw Error('Invalid machine credential');acc=(acc<<5)|n;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}
  }
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}

let failure;
for(const role of ['viewer','contributor_a','contributor_b','admin']){
  const handle=await open(join(options.credentials,role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
  let credential;
  try{
    const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.geteuid()&&s.size<=4096);
    credential=JSON.parse(await handle.readFile('utf8'));assert.equal(credential.issuer,issuer);
  }finally{await handle.close();}
  const type=options.browser==='chromium'?chromium:firefox;
  const context=await type.launchPersistentContext(join(options.output,'.profile-'+role),{
    headless:true,acceptDownloads:false,
    ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
    ...(options.mobile?{viewport:{width:390,height:844},hasTouch:true,isMobile:options.browser==='chromium'}:{viewport:{width:1440,height:900}}),
  });
  const page=context.pages()[0],started=performance.now();let stage='login';
  try{
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
    await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);
    await page.locator('#kc-login').click();
    await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});
    await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
    await page.locator('#topomare-mfa-code').waitFor();
    const period=Date.now()%30000;
    if(period>12000)await page.waitForTimeout(30300-period);
    await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));
    await page.locator('#topomare-mfa-verify').click();
    await page.waitForURL(url=>url.origin===origin,{timeout:45000});
    await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});
    stage='signed-enrollment';
    const result=await page.evaluate(async deviceId=>{
      const csrf=Object.fromEntries(document.cookie.split(';').map(value=>{
        const [name,...rest]=value.trim().split('=');return [name,decodeURIComponent(rest.join('='))];
      }));
      const headers={'content-type':'application/json','x-topomare-csrf':csrf['__Host-topomare-csrf']??csrf.topomare_csrf};
      const request=async(path,body)=>{
        const response=await fetch('/platform-api'+path,{credentials:'same-origin',cache:'no-store',
          ...(body!==undefined?{method:'POST',headers:body===null?{'x-topomare-csrf':headers['x-topomare-csrf']}:headers,
            body:body===null?undefined:JSON.stringify(body)}:{})});
        return {status:response.status,body:await response.json().catch(()=>null)};
      };
      const session=await request('/v1/auth/session');
      const declaration={schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',deviceId};
      const enrollment=await request('/v1/rockdev/offline/devices/enroll',declaration);
      if(enrollment.status!==200)throw Error('Permit enrollment returned '+enrollment.status);
      const renewed=await request('/v1/rockdev/offline/devices/enroll',declaration);
      if(renewed.status!==200)throw Error('Permit renewal returned '+renewed.status);
      const permit=enrollment.body,parts=permit.token.split('.');
      const decode=value=>Uint8Array.from(atob(value.replace(/-/gu,'+').replace(/_/gu,'/').padEnd(Math.ceil(value.length/4)*4,'=')),c=>c.charCodeAt(0));
      const claims=JSON.parse(new TextDecoder().decode(decode(parts[1])));
      const header=JSON.parse(new TextDecoder().decode(decode(parts[0])));
      const key=await crypto.subtle.importKey('jwk',permit.publicKey,{name:'Ed25519'},false,['verify']);
      const data=new TextEncoder().encode(parts[0]+'.'+parts[1]),signature=decode(parts[2]);
      const verified=await crypto.subtle.verify({name:'Ed25519'},key,signature,data);
      const modified=new Uint8Array(data);modified[modified.length-1]^=1;
      const tamperedVerified=await crypto.subtle.verify({name:'Ed25519'},key,signature,modified);
      const state=await request('/v1/rockdev/offline/devices/'+deviceId+'/status');
      const revoke=await request('/v1/rockdev/offline/devices/'+deviceId+'/revoke',null);
      const revoked=await request('/v1/rockdev/offline/devices/'+deviceId+'/status');
      const deniedRenewal=await request('/v1/rockdev/offline/devices/enroll',declaration);
      return {verified,tamperedVerified,algorithm:header.alg,keyMatches:header.kid===permit.keyId,
        accountMatches:claims.sub===session.body.user.id,deviceMatches:claims.deviceId===deviceId,
        lifetimeSeconds:claims.exp-claims.iat,permissions:claims.permissions,
        renewalKeyMatches:renewed.body.keyId===permit.keyId,renewalTokenChanged:renewed.body.token!==permit.token,
        status:state.status,initiallyRevoked:state.body.revoked,revokeStatus:revoke.status,
        revokedStatus:revoked.status,revoked:revoked.body.revoked,deniedRenewalStatus:deniedRenewal.status};
    },randomUUID());
    assert.equal(result.verified,true);assert.equal(result.tamperedVerified,false);assert.equal(result.algorithm,'EdDSA');
    for(const field of ['keyMatches','accountMatches','deviceMatches','renewalKeyMatches','renewalTokenChanged'])assert.equal(result[field],true,field);
    assert.equal(result.lifetimeSeconds,30*86400);assert.ok(result.permissions.includes('rockdev.view'));
    for(const permission of ['rockdev.boulder.add','rockdev.photo.add','rockdev.topo.draw'])assert.equal(result.permissions.includes(permission),role!=='viewer',permission);
    assert.equal(result.status,200);assert.equal(result.initiallyRevoked,false);assert.ok([200,204].includes(result.revokeStatus));
    assert.equal(result.revokedStatus,200);assert.equal(result.revoked,true);assert.equal(result.deniedRenewalStatus,404);
    events.push({role,passed:true,durationMs:Math.round(performance.now()-started),...result});
  }catch(error){
    failure={role,stage,name:error.name,message:error.message.slice(0,200)};
    events.push({role,passed:false,durationMs:Math.round(performance.now()-started),stage});
    await page.screenshot({path:join(options.output,role+'-failure.png')}).catch(()=>undefined);
  }finally{await context.close();}
  if(failure)break;
}
await writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,mobile:!!options.mobile,events,failure},null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({browser:options.browser,mobile:!!options.mobile,roles:events.length,passed:!failure,...(failure?{failure}:{})}));
if(failure)process.exitCode=1;

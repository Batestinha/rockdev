// Explicit live qualification: public SSO and API; applying uses current
// distances so the journey cannot change production memberships.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {RockdevGroupingPolicyV1Schema,RockdevGroupingPolicyPreviewV1Schema,
  RockdevGroupingPolicyApplyResponseV1Schema} from '@topomare/rockdev-contracts';
const origin='https://rockdev.topomare.de',options={};
assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/u,'');
  assert.ok(['browser','credentials','output','role','apply-current'].includes(key)&&!options[key]);options[key]=process.argv[i+1];}
assert.ok(['chromium','firefox'].includes(options.browser));assert.ok(['admin','viewer','contributor_a'].includes(options.role));
for(const key of ['credentials','output'])assert.equal(options[key],resolve(options[key]));
assert.ok(!options['apply-current']||(options['apply-current']==='true'&&options.role==='admin'));
process.umask(0o077);await mkdir(options.output,{mode:0o700});
const handle=await open(join(options.credentials,options.role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let credential;
try{const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.geteuid()&&s.size<=4096);
  credential=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);assert.ok(n>=0);acc=(acc<<5)|n;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
const context=await (options.browser==='chromium'?chromium:firefox).launchPersistentContext(join(options.output,'.profile'),{
  headless:true,viewport:{width:1440,height:1000},...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',
    args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']}: {})});
const page=context.pages()[0],events=[],requests=[];let failed=false;
page.on('response',response=>{const u=new URL(response.url());if(u.pathname.startsWith('/api/v1/rockdev/grouping-policy'))
  requests.push({path:u.pathname,method:response.request().method(),status:response.status()});});
const camera=()=>new URL(page.url()).searchParams.get('map');
async function step(name,action){let passed=false,detail;try{detail=await action();passed=true;return detail;}
  finally{events.push({name,passed,detail});await page.screenshot({path:join(options.output,events.length+'-'+name+'.png'),
    mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);}}
async function policy(){return RockdevGroupingPolicyV1Schema.parse(await page.evaluate(async()=>{
  const r=await fetch('/api/v1/rockdev/grouping-policy',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Policy read failed');return r.json();}));}
try{
  await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
  await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
  await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  await page.locator('#topomare-mfa-code').waitFor();await new Promise(done=>setTimeout(done,30050-Date.now()%30000));
  await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.goto(origin+'/?view=map&map=-9.09071,38.4402,17.84774,0',{waitUntil:'domcontentloaded'});
  const current=await step('public-policy-read',policy);
  await page.locator('summary').filter({hasText:'Map & layers'}).first().click();
  await page.locator('summary').filter({hasText:'Container marker behavior'}).click();
  const controls=page.getByRole('region',{name:'Geographic container distances'});
  await controls.waitFor();
  if(options.role==='admin'){
    await step('administrator-controls-and-preview',async()=>{
      const inputs=[['Sector','sectorMetres'],['Area','areaMetres'],['Region','regionMetres']];
      for(const [label,key] of inputs){const input=controls.getByRole('spinbutton',{name:label+' distance in metres'});
        assert.equal(await input.isEnabled(),true);assert.equal(Number(await input.inputValue()),current.distances[key]);}
      const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/rockdev/grouping-policy/preview'&&r.request().method()==='POST');
      await controls.getByRole('button',{name:'Preview grouping changes',exact:true}).click();
      const response=await pending;assert.equal(response.status(),200);const preview=RockdevGroupingPolicyPreviewV1Schema.parse(await response.json());
      assert.deepEqual(preview.distances,current.distances);assert.equal(preview.expectedRevision,current.revision);
      assert.ok(Object.values(preview.changes).every(c=>c.created===0&&c.retired===0&&c.movedMembers===0));
      await controls.getByRole('region',{name:'Grouping change preview'}).waitFor();return {preview};
    });
    if(options['apply-current'])await step('apply-current-distances-and-replay-receipt',async()=>{
      await page.waitForTimeout(1000);const before=camera();
      const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/rockdev/grouping-policy'&&r.request().method()==='POST');
      await controls.getByRole('button',{name:'Apply grouping distances',exact:true}).click();
      const response=await pending;assert.equal(response.status(),200);
      const result=RockdevGroupingPolicyApplyResponseV1Schema.parse(await response.json()),body=response.request().postDataJSON();
      assert.deepEqual(result.policy.distances,current.distances);assert.equal(result.policy.revision,current.revision+1);
      await controls.getByText('Grouping distances saved.',{exact:true}).waitFor();await page.waitForTimeout(1000);assert.equal(camera(),before);
      const retry=await page.evaluate(async body=>{const cookie=document.cookie.split('; ').find(v=>v.startsWith('topomare_csrf='));assertCookie(cookie);
        const r=await fetch('/api/v1/rockdev/grouping-policy',{method:'POST',credentials:'same-origin',
          headers:{'content-type':'application/json','x-topomare-csrf':decodeURIComponent(cookie.slice('topomare_csrf='.length))},body:JSON.stringify(body)});
        return {status:r.status,body:await r.json()};function assertCookie(v){if(!v)throw Error('Browser CSRF missing');}},body);
      assert.equal(retry.status,200);assert.deepEqual(RockdevGroupingPolicyApplyResponseV1Schema.parse(retry.body),result);
      assert.deepEqual(await policy(),result.policy);return {receipt:result,inspectionPreservedCamera:true,originalMutationReplay:true};
    });
  }else await step('live-grant-read-only-controls',async()=>{
    assert.equal(await controls.getByRole('spinbutton').count(),0);
    for(const metres of Object.values(current.distances))await controls.getByText(metres.toLocaleString()+' m',{exact:true}).waitFor();
    const statuses=await page.evaluate(async input=>{const cookie=document.cookie.split('; ').find(v=>v.startsWith('topomare_csrf='));
      return Promise.all(['/api/v1/rockdev/grouping-policy/preview','/api/v1/rockdev/grouping-policy'].map(async path=>{
        const r=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json',
          'x-topomare-csrf':cookie?decodeURIComponent(cookie.slice('topomare_csrf='.length)):''},body:JSON.stringify(input)});return r.status;}));
    },{expectedRevision:current.revision,distances:current.distances});assert.deepEqual(statuses,[403,403]);return {statuses};
  });
}catch(error){failed=true;events.push({name:'fatal',passed:false,kind:error.name,message:String(error.message).slice(0,500)});}
finally{await writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,role:options.role,failed,events,requests,
  apiFixtures:false,changedDistances:false},null,2)+'\n',{mode:0o600});await context.close();}
console.log(JSON.stringify({failed,events:events.map(({name,passed})=>({name,passed}))}));if(failed)process.exitCode=1;

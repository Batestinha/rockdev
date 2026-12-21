import {accessRecord} from '@topomare/rockexplorer/climbing/access-projection';
import {resolveRatings,emptyRatingAuthority} from '@topomare/rockexplorer/climbing/ratings';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,firefox} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'../..');
const actorId='11111111-1111-4111-8111-111111111111',problemId='22222222-2222-4222-8222-222222222222';
const grades=['Proj','IV','IV+','V','V+','6A','6A+','6B','6B+','6C','6C+','7A','7A+','7B','7B+','7C','7C+','8A','8A+','8B','8B+','8C','8C+','9A'];
const {outputFiles}=await build({absWorkingDir:root,stdin:{contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {Application,Form,Button} from '@topomare/ui';
  import {LanguageProvider} from './apps/rockdev-web/src/language.tsx';
  import {initializePreferences} from './apps/rockdev-web/src/workspace-preferences.ts';
  import {TopoProblemFields} from './apps/rockdev-web/src/TopoProblemDetails.tsx';
  import {RockdevOfflineProvider} from './apps/rockdev-web/src/RockdevOfflineContext.tsx';
  import {CollaborativeProblemEditor} from './apps/rockdev-web/src/CollaborativeProblemEditor.tsx';
  import {readConnectedDraft} from './apps/rockdev-web/src/connected-draft-store.ts';
  initializePreferences({language:'en'});window.formWrites=[];window.activity=0;
  window.readGradeDraft=()=>readConnectedDraft({actorId:'${actorId}',recordKind:'PROBLEM',recordId:'${problemId}',fieldKey:'GRADE_VALUE'});
  function App(){const [disabled,setDisabled]=React.useState(false);return <LanguageProvider><Application>
    <Form layout="vertical" defaultValues={{gradeValue:'6A',description:'Fixture description'}} onValidSubmit={values=>window.formWrites.push(values)}>
      <TopoProblemFields draft metadataDisabled={disabled}/><Button type="submit">Save grade</Button>
    </Form><Button onClick={()=>setDisabled(value=>!value)}>Toggle disabled</Button>
    <RockdevOfflineProvider session={{authenticated:true,user:{id:'${actorId}',displayName:'Grade fixture'}}}>
      <CollaborativeProblemEditor problem={{id:'${problemId}',problemName:'Fixture problem',gradeValue:'6A',description:'Fixture description',characteristics:[]}}
        onActivity={()=>window.activity++}/>
    </RockdevOfflineProvider><button id="outside">Outside</button>
  </Application></LanguageProvider>;}createRoot(document.getElementById('root')).render(<App/>);
`,resolveDir:root,sourcefile:'grades-fixture.tsx',loader:'tsx'},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},alias:{'@topomare/rockdev-contracts':path.join(root,'packages/contracts/src/index.ts')}});
let value='6A',revision=1,writes=[];
const fieldPath=`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/GRADE_VALUE`;
// The collaborative editor asks the record owner whether the grade is editable.
const baseline={system:'Font',value:'6A'};
const record=ClimbingRecordSchema.parse({...accessRecord(problemId,'PROBLEM','Fixture problem','PUBLIC'),grade:baseline,
  ratings:resolveRatings({kind:'PROBLEM',createdByHuman:true,baseline,sourceQuality:null,authority:emptyRatingAuthority()})});
const server=createServer((request,response)=>{
  const json=(status,body)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(body));};
  if(request.url==='/'){response.writeHead(200,{'content-type':'text/html'});response.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/test.js"></script>');return;}
  if(request.url==='/test.js'){response.writeHead(200,{'content-type':'text/javascript'});response.end(outputFiles[0].contents);return;}
  if(request.url==='/api/health/live')return json(200,{status:'ok'});
  if(request.url==='/platform-api/v1/auth/session')return json(200,{authenticated:true,user:{id:actorId,displayName:'Grade fixture'}});
  if(request.url==='/api/v1/rockdev/climbing/records/'+problemId)return json(200,record);
  if(request.url===fieldPath&&request.method==='GET')return json(200,{placeId:problemId,fieldRevision:revision,value,projection:'VERIFIED'});
  if(request.url===`${fieldPath}/lease`&&request.method==='POST')return json(200,{leaseId:'55555555-5555-4555-8555-555555555555',fieldRevision:revision,expiresAt:new Date(Date.now()+45_000).toISOString()});
  if(request.url?.startsWith(`${fieldPath}/lease/`)&&request.method==='DELETE')return json(200,{released:true});
  if(request.url===fieldPath&&request.method==='PATCH'){
    const parts=[];request.on('data',part=>parts.push(part));request.on('end',()=>{
      const input=JSON.parse(Buffer.concat(parts).toString());
      if(input.expectedFieldRevision!==revision)return json(409,{error:'field_stale'});
      writes.push(input.value);value=input.value;revision++;json(200,{fieldRevision:revision,projection:'PENDING'});
    });return;
  }
  json(404,{error:'fixture_route_not_found'});
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
  for(const engine of process.env.ROCKDEV_BROWSER_ENGINE?[process.env.ROCKDEV_BROWSER_ENGINE]:['chromium','firefox']){
    const browser=await ({chromium,firefox}[engine]).launch({headless:true,...(engine==='chromium'?{
      executablePath:process.env.CHROMIUM_BINARY??'/usr/lib64/chromium-browser/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}: {})});
    try{
      value='6A';revision=1;writes=[];
      const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const grade=page.getByLabel('Grade (Font)',{exact:true});
      await grade.click();
      const options=page.locator('[data-ui=select-menu]:visible [data-ui=select-option]');
      await options.first().waitFor();
      assert.deepEqual(await options.allTextContents(),grades);
      await grade.fill('6b');
      assert.deepEqual(await options.allTextContents(),['6B','6B+']);
      await page.getByRole('option',{name:'6B+',exact:true}).click();
      await page.getByRole('button',{name:'Save grade',exact:true}).click();
      await page.waitForFunction(()=>window.formWrites.length===1);
      assert.equal(await page.evaluate(()=>window.formWrites[0].gradeValue),'6B+');
      await grade.fill('not a grade');await grade.press('Escape');await page.locator('#outside').click();
      await page.getByRole('button',{name:'Save grade',exact:true}).click();
      await page.waitForFunction(()=>window.formWrites.length===2);
      assert.equal(await page.evaluate(()=>window.formWrites[1].gradeValue),'6B+');
      const field=page.locator('[data-ui=form-item]').filter({has:grade});
      await field.hover();await field.locator('[aria-label=Clear]').click();
      await page.getByRole('button',{name:'Save grade',exact:true}).click();
      await page.waitForFunction(()=>window.formWrites.length===3);
      assert.equal(await page.evaluate(()=>window.formWrites[2].gradeValue??null),null);
      await page.getByRole('button',{name:'Toggle disabled'}).click();assert.equal(await grade.isDisabled(),true);

      const connected=page.getByLabel('Font grade',{exact:true});
      await connected.fill('arbitrary text');await page.waitForTimeout(1000);
      assert.deepEqual(writes,[],'Searching must not commit a grade');
      assert.equal(await page.evaluate(async()=>!!await window.readGradeDraft()),false,'Searching must not create a protected draft');
      await connected.fill('7c+');
      const match=page.getByRole('option',{name:'7C+',exact:true});
      await match.waitFor();
      if(!await match.evaluate(option=>option.hasAttribute('data-highlighted')))await connected.press('ArrowDown');
      await connected.press('Enter');await page.locator('#outside').click();
      await page.waitForFunction(()=>window.activity===1);
      assert.deepEqual(writes,['7C+']);
      const connectedField=page.locator('.collaboration-field').filter({has:connected});
      await connectedField.hover();await connectedField.locator('[aria-label=Clear]').click();await page.locator('#outside').click();
      await page.waitForFunction(()=>window.activity===2);
      assert.deepEqual(writes,['7C+',null]);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({engine,passed:true,checks:['ordered options','case-insensitive search','mouse and keyboard selection','no freeform commits or drafts','optional clearing','disabled field','collaborative autosave']}));
    }finally{await browser.close();}
  }
}finally{await new Promise(resolve=>server.close(resolve));}

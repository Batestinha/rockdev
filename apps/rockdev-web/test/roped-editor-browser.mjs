import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('./fixtures/roped/',import.meta.url));
const server=await createServer({root,configFile:false,...(process.env.VITE_CACHE_DIR?{cacheDir:process.env.VITE_CACHE_DIR}:{}),esbuild:{jsx:'automatic'},server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
let browser;
try{
 await server.listen();browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:900,height:900}}),errors=[],batches=[];
 // This connected-editor fixture mocks every service and also runs with Docker networking disabled.
 await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>true}));
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/platform-api/v1/auth/session',route=>route.fulfill({json:{authenticated:true,user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Isolated fixture actor'}}}));
 await page.route('**/api/health/live',route=>route.fulfill({json:{status:'ok'}}));
 await page.route('**/api/v1/rockdev/climbing/**',async route=>{
  if(route.request().method()==='GET')return route.fulfill({json:{schemaVersion:1,contract:'rockexplorer.explorer-page.v1',items:[],total:0,unlocated:0,offset:0,limit:5000,revision:'empty'}});
  const batch=route.request().postDataJSON();batches.push(batch);
  if(batches.length===1)return route.fulfill({status:409,json:{error:'climbing_changed'}});
  return route.fulfill({json:{records:batch.commands.map(c=>c.record),sequence:'1',replayed:true}});
 });
 await page.goto(server.resolvedUrls.local[0]);
 await page.getByRole('textbox',{name:'Name',exact:true}).waitFor({timeout:15000}).catch(async error=>{
  console.log(JSON.stringify({errors,text:(await page.locator('body').innerText()).slice(-5000)}));throw error;
 });
 await page.getByRole('textbox',{name:'Name',exact:true}).fill('Two pitch trad route');
 assert.equal(await page.getByRole('combobox',{name:'Visibility',exact:true}).count(),0);
 await page.getByRole('button',{name:'Topos',exact:true}).click();
 await page.getByRole('textbox',{name:'Source grade',exact:true}).first().fill('6b/6b+');
 await page.getByRole('combobox',{name:'Protection',exact:true}).first().press('ArrowDown');
 await page.getByText('Traditional',{exact:true}).click();
 assert.equal(await page.locator('.ant-select-selection-item [data-artwork="TRAD_ROUTE"]').count(),1,'The selected protection must show the supplied cam over the cliff');
 await page.getByRole('button',{name:'Add pitch',exact:true}).click();
 await page.getByRole('button',{name:'Add pitch',exact:true}).click();
 await page.getByRole('checkbox',{name:'All pitches recorded in climbing order'}).check();
 await page.getByRole('button',{name:'History',exact:true}).click();
 await page.getByRole('button',{name:'Add information',exact:true}).click();
 await page.getByRole('menuitem',{name:'Ascent and development history',exact:true}).click();
 await page.getByRole('button',{name:'Add observation',exact:true}).click();
 const informationDialog=page.getByRole('dialog',{name:'Ascent and development history'});
 await informationDialog.getByLabel('Type',{exact:true}).click();
 await page.getByText('first ascent',{exact:true}).click();
 await informationDialog.getByLabel('Description',{exact:true}).fill('First climbed by Ana.');
 await informationDialog.getByLabel('Date or period',{exact:true}).fill('about 1998');
 await informationDialog.getByRole('button',{name:'OK',exact:true}).click();
 await page.getByRole('button',{name:'Topos',exact:true}).click();
 await page.getByRole('button',{name:'Add information',exact:true}).click();
 await page.getByRole('menuitem',{name:'Equipment observations',exact:true}).click();
 const equipmentDialog=page.getByRole('dialog',{name:'Equipment observations'});
 await equipmentDialog.getByRole('button',{name:'Add observation',exact:true}).click();
 await equipmentDialog.getByLabel('Description',{exact:true}).fill('Equipment was in good condition in 2021.');
 await equipmentDialog.getByRole('button',{name:'OK',exact:true}).click();
 await page.getByRole('button',{name:'Parking and Approach',exact:true}).click();
 assert.equal(await page.getByRole('textbox',{name:'Descent directions',exact:true}).count(),0);
 await page.getByRole('button',{name:'OK',exact:true}).click();
 await page.getByText('This record changed. Reload before saving.',{exact:true}).waitFor();
 assert.equal(await page.locator('body').getAttribute('data-saved'),null);
 // Ant Design's outgoing hidden spinner can still prefix the accessible name.
 await page.getByRole('button',{name:/^(?:loading )?OK$/u}).click().catch(async error=>{console.log(JSON.stringify({errors,buttons:await page.getByRole('button').allTextContents(),text:(await page.locator('body').innerText()).slice(-5000)}));throw error;});
 await page.waitForFunction(()=>document.body.dataset.saved==='true');
 assert.equal(batches.length,2);assert.deepEqual(batches[0],batches[1]);
 const records=batches[0].commands.map(c=>c.record),route=records.find(r=>r.kind==='ROUTE'),pitches=records.filter(r=>r.kind==='PITCH');
 assert(records.every(record=>record.visibility==='PUBLIC'));
 assert.equal(pitches.length,2);assert.deepEqual(route.route.pitchIds,pitches.map(p=>p.id));assert.equal(route.route.pitchSequenceComplete,true);
 assert.equal(route.information.history[0].text,'First climbed by Ana.');assert.equal(route.information.history[0].dateText,'about 1998');
 assert.equal(route.information.equipment[0].text,'Equipment was in good condition in 2021.');
 assert.equal(Object.hasOwn(route.information.equipment[0],'component'),false,'General equipment notes must not invent a component');
 assert.equal(route.roped.protectionStyle,'TRAD');assert.deepEqual(route.grade,{system:'FRENCH',value:'6b/6b+'});
 assert(pitches.every(p=>p.parentId===route.id));assert.deepEqual(errors,[]);
 let provenance={};
 await page.route('**/api/v1/rockdev/climbing/explorer/detail?**',request=>request.fulfill({json:{
  id:'20000000-0000-4000-8000-000000000001',parentId:null,kind:'ROUTE',name:'Credit fixture',description:'',
  source:provenance.createdByHuman?'ROCKDEV':'CLIMBING_INGEST',sourceId:'guide',subjectId:'climb',context:false,geometry:null,extent:null,
  revision:1,updatedAt:'2026-11-17T00:00:00Z',details:{},rootIds:[],lifecycle:'DEVELOPMENT_ADVANCED',media:[],
  path:[],hasChildren:false,hasProblems:false,provenance:{owner:'ROCKEXPLORER',...provenance}}}));
 await page.setViewportSize({width:390,height:900});
 for(const kind of ['ROUTE','PROBLEM'])for(const scenario of [
  {provenance:{sources:[{sourceId:'guide',subjectId:'climb',title:'Cabo da Roca'}],humanEdited:false},credits:['Cabo da Roca']},
  {provenance:{sources:[],createdByHuman:true},credits:['RockDev']},
  {provenance:{sources:[{sourceId:'guide',subjectId:'climb',title:'Cabo da Roca'}],humanEdited:true},credits:['Cabo da Roca','RockDev']},
 ]){
  provenance=scenario.provenance;
  await page.goto(server.resolvedUrls.local[0]+'?credits='+kind);
  const credits=page.locator('[data-source-credits]');
  await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('[data-source-credits] .ant-tag')].map(tag=>tag.textContent))===JSON.stringify(expected),scenario.credits);
  assert.deepEqual(await credits.locator('.ant-tag').allTextContents(),scenario.credits);
 }
 assert.deepEqual(errors,[]);
 console.log('Roped editor browser passed: ordered pitches, original grade, atomic save, conflict retention and stable retry identity.');
}finally{await browser?.close();await server.close();}

import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import pg from 'pg';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {ClimbingKind,ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingCommandBatch,Edit} from '@topomare/rockexplorer/climbing/record-state';

type FixtureActor={id:string;decisionId:string};
type FixtureStore={
  create(actor:FixtureActor,mutationId:string,record:unknown):Promise<{record:ClimbingRecord}>;
  edit(actor:FixtureActor,id:string,command:Edit):Promise<unknown>;
  batch(actor:FixtureActor,command:ClimbingCommandBatch):Promise<unknown>;
  record(id:string,audiences:['PUBLIC'],includePending?:true):Promise<ClimbingRecord>;
  explorer(audiences:['PUBLIC'],includePending:false):Promise<{records:ReadonlyMap<string,ClimbingRecord>}>;
};

const connectionString=process.env.CLIMBING_TEST_DATABASE_URL;
if(!connectionString)throw new Error('CLIMBING_TEST_DATABASE_URL is required');
const url=new URL(connectionString);
if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/climbing_test')throw new Error('An isolated climbing_test database is required');
const ownerRoot=process.env.ROCKEXPLORER_CHECKOUT
  ?pathToFileURL(resolve(process.env.ROCKEXPLORER_CHECKOUT)+'/'):new URL('../../../../rockexplorer/',import.meta.url);
const ownerService=new URL('services/climbing-api/',ownerRoot);
const {ClimbingStore}=await import(new URL('src/store.ts',ownerService).href) as {ClimbingStore:new(pool:pg.Pool)=>FixtureStore};
const {emptySourceFields}=await import(new URL('src/source-record.ts',ownerService).href) as {
  emptySourceFields(kind:ClimbingKind,name:string):Partial<ClimbingRecord>;
};
const {Pool:OwnerPool}=createRequire(new URL('package.json',ownerService))('pg') as Pick<typeof pg,'Pool'>;
const sqlDirectory=new URL('db/climbing/',ownerRoot);
const actor={id:randomUUID(),decisionId:'pending-review-browser'};
const admin=new pg.Pool({connectionString});
const database='pending_browser_'+randomUUID().replaceAll('-','');
let cleanupPool:pg.Pool|undefined,server:Awaited<ReturnType<typeof createServer>>|undefined,browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
try{
  await admin.query(`CREATE DATABASE ${database}`);
  url.pathname='/'+database;
  const pool=new OwnerPool({connectionString:url.href,options:'-c jit=off'});
  cleanupPool=pool;
  await pool.query('CREATE EXTENSION postgis');
  for(const name of (await readdir(sqlDirectory)).filter(entry=>/^\d+_.*\.sql$/u.test(entry)).sort())
    await pool.query(await readFile(new URL(name,sqlDirectory),'utf8'));
  await pool.query('UPDATE climbing.contract_activation SET active=true WHERE version=2');
  const store=new ClimbingStore(pool);
  const make=async(kind:ClimbingKind,name:string,parentId:string|null)=>{
    const id=randomUUID();
    return (await store.create(actor,randomUUID(),{...emptySourceFields(kind,name),id,revision:0,parentId})).record;
  };
  const region=await make('REGION','Review region',null);
  const area=await make('AREA','Review area',region.id);
  const sector=await make('SECTOR','Review sector',area.id);
  const subject=await make('BOULDER','Pending boulder',sector.id);
  const sibling=await make('BOULDER','Accepted boulder',sector.id);
  await pool.query(`UPDATE climbing.records SET state=jsonb_set(jsonb_set(state,'{record,review}','"PENDING"'),'{reviewHold}',$2::jsonb) WHERE id=$1`,
    [subject.id,JSON.stringify({requestId:randomUUID()})]);
  const snapshot=async()=>{
    const editor=await store.record(subject.id,['PUBLIC'],true);
    let publicRecord:unknown=null;
    try{publicRecord=await store.record(subject.id,['PUBLIC']);}catch{publicRecord=null;}
    const viewer=await store.explorer(['PUBLIC'],false);
    const audiences=(await pool.query('SELECT climbing.record_audiences($1) audiences',[subject.id])).rows[0].audiences as string[];
    return {subjectId:subject.id,sectorId:sector.id,siblingId:sibling.id,name:editor.name,siblingName:sibling.name,sectorName:sector.name,
      revision:editor.revision,review:editor.review??null,stage:editor.stage,audiences,
      publicVisible:publicRecord!==null,publicNames:[...viewer.records.values()].map(record=>record.name).sort()};
  };
  const root=fileURLToPath(new URL('./fixtures/pending-review/',import.meta.url));
  const styles=fileURLToPath(new URL('dist/styles.css',ownerRoot));
  server=await createServer({root,configFile:false,esbuild:{jsx:'automatic'},
    resolve:{alias:[{find:'@topomare/rockexplorer/styles.css',replacement:styles}]},
    server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url)),fileURLToPath(ownerRoot)]}}});
  await server.listen();
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY??'/home/sidecar/.local/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage({viewport:{width:1280,height:800}}),errors:string[]=[];
  page.setDefaultTimeout(20_000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;
    try{
      if(path.startsWith('/api/v1/rockdev/climbing/sharing/')){
        const current=await snapshot();
        return route.fulfill({json:{id:current.subjectId,revision:current.revision,stage:current.stage,audiences:current.audiences}});
      }
      if(request.method()==='POST'&&path==='/api/pending-review/edit'){
        const body=request.postDataJSON() as {name:string;expectedRevision:number};
        await store.edit(actor,subject.id,{mutationId:randomUUID(),expectedRevision:body.expectedRevision,patch:{name:body.name},reset:[]});
      }else if(request.method()==='POST'&&path==='/api/pending-review/submit'){
        const body=request.postDataJSON() as {expectedRevision:number};
        await store.batch(actor,{mutationId:randomUUID(),reason:'Submit pending review',commands:[{operation:'ACCEPT_REVIEW',id:subject.id,expectedRevision:body.expectedRevision}]});
      }else if(!(request.method()==='GET'&&path==='/api/pending-review'))return route.fulfill({status:404,json:{error:'Unknown review request'}});
      return route.fulfill({json:await snapshot()});
    }catch(error){return route.fulfill({status:409,json:{error:error instanceof Error?error.message:'The review request failed'}});}
  });
  await page.goto(server.resolvedUrls!.local[0]!);
  await page.waitForFunction(()=>document.body.dataset.name==='Pending boulder');
  const pendingSentence='This record is pending review in Rockdev. It stays off RockDB until you submit it. Saving an edit does not submit it.';
  const acceptedSentence='Rockdev and RockDB use the same climbing record. A saved edit of an accepted record is public. A delivery that still needs a person stays in Rockdev until you submit it.';
  const rockdb=page.getByRole('list',{name:'RockDB places'});
  const subjectRow=()=>page.locator(`[data-node-id="place:${subject.id}"]:visible`);
  await page.getByText(pendingSentence,{exact:true}).waitFor();
  assert.equal(await subjectRow().getByText('Pending review',{exact:true}).count(),1);
  assert.equal(await page.locator(`[data-node-id="place:${sibling.id}"]:visible`).getByText('Pending review',{exact:true}).count(),0);
  assert.equal(await rockdb.getByText('Pending boulder',{exact:true}).count(),0);
  await page.getByRole('checkbox',{name:'Pending review only',exact:true}).click();
  await page.getByRole('button',{name:'Accepted boulder',exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Pending boulder',exact:true}).count(),1);
  await page.getByRole('checkbox',{name:'Pending review only',exact:true}).click();
  await page.getByRole('textbox',{name:'Name',exact:true}).fill('Corrected boulder');
  await page.getByRole('button',{name:'Save edit',exact:true}).click();
  await page.waitForFunction(()=>document.body.dataset.name==='Corrected boulder'&&document.body.dataset.review==='PENDING'&&document.body.dataset.public==='false');
  await page.getByText(pendingSentence,{exact:true}).waitFor();
  assert.equal(await subjectRow().getByText('Pending review',{exact:true}).count(),1);
  assert.equal(await rockdb.getByText('Corrected boulder',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Submit review',exact:true}).click();
  await page.waitForFunction(()=>document.body.dataset.review===''&&document.body.dataset.public==='true');
  await page.getByText(acceptedSentence,{exact:true}).waitFor();
  await page.getByRole('link',{name:'Open in RockDB',exact:true}).waitFor();
  assert.equal(await subjectRow().getByText('Pending review',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Submit review',exact:true}).count(),0);
  assert.equal(await rockdb.getByText('Corrected boulder',{exact:true}).count(),1);
  assert.equal(await page.locator('[data-ui=alert][data-type=error]').count(),0);
  assert.deepEqual(errors,[]);
  const saved=await snapshot();
  assert.equal(saved.review,null);
  assert.equal(saved.publicVisible,true);
  assert.equal(saved.name,'Corrected boulder');
  console.log(JSON.stringify({browser:'chromium',viewport:'1280x800',editedWhilePending:true,submittedToPublicExplorer:true,name:saved.name}));
}finally{
  await browser?.close();
  await server?.close();
  await cleanupPool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.end();
}

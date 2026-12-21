// Production App assets with synthetic HTTP responses. No request is forwarded
// to OSM or to a deployed Topomare service.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium} from 'playwright-core';
import {OsmCandidateSchema,buildOsmDiff} from '@topomare/rockdev-contracts';
import {productionFixture} from '../ui-qualification/production-fixture.mjs';
import {portuguesePaths} from '../../apps/rockdev-web/src/language-pt-paths.ts';

const build=resolve(process.argv[2]??'apps/rockdev-web/dist');
const output=process.argv[3]?resolve(process.argv[3]):undefined;
if(output)await mkdir(output,{mode:0o700});
const actor='10000000-0000-4000-8000-000000000099',origin='https://master.apis.dev.openstreetmap.org';
const candidateId='20000000-0000-4000-8000-000000000099',hash='a'.repeat(64);
const sources=[{sourceId:'own-survey',edition:'original',revision:1,permission:'ALLOWED',permissionReference:'Synthetic original survey fixture only'}];
const results=[];
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BINARY??'/usr/bin/chromium-browser',
  args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
  for(const scenario of [
    {name:'desktop-curator',width:1440,language:'en',curator:true,connected:true},
    {name:'mobile-curator-pt',width:390,language:'pt',curator:true,connected:true},
    {name:'desktop-viewer',width:1440,language:'en',curator:false,connected:true},
    {name:'mobile-unavailable',width:390,language:'en',curator:true,connected:false},
  ]){
    const report={fixtureErrors:[],requests:[],pageErrors:[]};
    const fixture=await productionFixture({build,role:scenario.curator?'admin':'viewer',report});
    const context=await browser.newContext({viewport:{width:scenario.width,height:900},serviceWorkers:'block',hasTouch:scenario.width<600});
    const t=key=>scenario.language==='pt'?(portuguesePaths[key]??key):key;
    const at='2026-10-18T00:00:00.000Z';
    let candidate=OsmCandidateSchema.parse({id:candidateId,origin,revision:1,state:'READY',issues:[],feature:{
      featureKey:'point:20000000-0000-4000-8000-000000000099',revision:1,preset:'PARKING',coordinates:[[-9,38]],
      metadata:{schemaVersion:1,segmentId:candidateId,revision:1,classification:'PHYSICAL_PATH',
        sources:[{sourceId:'own-survey',edition:'original',kind:'SURVEY',permission:'ALLOWED',recordedAt:at}],
        evidence:{method:'ON_SITE',surveyedAt:'2026-10-18',observerUserId:actor,notes:'Private synthetic notes',photoIds:[]},
        attributes:{realName:'Synthetic access point'},derivedFrom:[]}}});
    await context.addInitScript(language=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language})),scenario.language);
    const page=await context.newPage();page.setDefaultTimeout(30000);
    page.on('pageerror',error=>report.pageErrors.push(error.message));
    await context.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==fixture.base){
        if(url.hostname==='browser-fixture.invalid'&&url.pathname.startsWith('/tiles/'))return route.fulfill({contentType:'image/png',body:await readFile('scripts/tests/workspace-grid-background.png')});
        return route.abort();
      }
      const path=url.pathname;
      const json=value=>route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
      if(path==='/api/v1/rockdev/path-network')return json({sections:[],nextCursor:null});
      if(path==='/api/v2/rockdev/osm/contributions')return json([]);
      if(path==='/api/v3/rockdev/osm/contributions')return json({items:[{kind:'POINT',id:candidate.id,title:'Synthetic access point',state:candidate.state,updatedAt:at,
        createdBy:actor,subject:null,verification:null,osmUrl:null}],limited:false});
      if(!path.startsWith('/api/v1/rockdev/osm/'))return route.continue();
      report.requests.push({method:request.method(),path});
      if(path.endsWith('/capabilities'))return json({canReview:scenario.curator,canPublish:scenario.curator,publishingEnabled:true,origin});
      if(path.endsWith('/sources'))return json(sources);
      if(path.endsWith('/account')){assert(scenario.curator);return json({accountMode:'SHARED',configured:true,connected:scenario.connected,origin,...(scenario.connected?{osmUserId:'73',displayName:'Synthetic shared mapper'}:{})});}
      if(path.endsWith('/candidates'))return json([candidate]);
      const body=request.postDataJSON();
      assert.equal(body.expectedRevision,candidate.revision);
      if(path.endsWith('/prepare')){
        assert.equal(body.publicRelease,true);
        const diffXml=buildOsmDiff(candidate.feature,body,[]);
        assert(!diffXml.includes('Private synthetic notes'));
        candidate=OsmCandidateSchema.parse({...candidate,revision:candidate.revision+1,review:{origin,input:body,baseline:[],fetchedAt:at,
          feature:candidate.feature,approvalSha256:hash,diffXml,sourceRegistry:sources}});
      }else if(path.endsWith('/approve')){
        assert.equal(body.approvalSha256,hash);candidate={...candidate,revision:candidate.revision+1,state:'APPROVED',approvedBy:actor};
      }else if(path.endsWith('/publish')){
        assert(scenario.connected);assert.equal(body.approvalSha256,hash);assert.equal(candidate.state,'APPROVED');
        candidate=OsmCandidateSchema.parse({...candidate,revision:candidate.revision+1,state:'PUBLISHED',publishedBy:actor,
          publishingAccount:{mode:'SHARED',osmUserId:'73'},changesetId:'901',publishedObject:{origin,type:'node',id:88,version:1,changesetId:'901'}});
      }else throw Error('Unexpected OSM fixture operation '+path);
      return json(candidate);
    });
    try{
      // The old Paths > OSM link opens the OpenStreetMap destination.
      await page.goto(fixture.base+'/?panel=paths&pathView=osm');
      if(scenario.curator){
        await page.getByText(t('Shared OSM account')+': '+(scenario.connected?'Synthetic shared mapper':t('Unavailable')),{exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:/Connect OSM account|Reconnect OSM account|Ligar conta OSM|Voltar a ligar conta OSM/}).count(),0);
        await page.locator('.osm-workspace [data-ui=list-item]',{hasText:'Synthetic access point'}).getByRole('button').first().click();
        await page.getByLabel(t('Changeset comment'),{exact:true}).fill('Validate a synthetic access point in the isolated browser fixture');
        await page.getByRole('checkbox',{name:t('I may release these facts and this geometry publicly under the OSM contributor terms. Private notes, photographs and raw tracks are excluded.')}).check();
        await page.getByRole('button',{name:t('Prepare exact changes'),exact:true}).click();
        await page.getByRole('button',{name:t('Approve reviewed changes'),exact:true}).click();
        await page.locator('[data-ui=modal-footer] [data-variant=primary]').click();
        await page.getByRole('dialog').waitFor({state:'hidden'});
        const publish=page.getByRole('button',{name:t('Publish to OSM'),exact:true});await publish.waitFor();
        if(scenario.connected){
          assert(await publish.isEnabled());await publish.click();
          await page.locator('[data-ui=modal-footer] [data-variant=primary]').click();
          await page.locator(`a[href="${origin}/changeset/901"]`).waitFor();
          assert.equal(candidate.state,'PUBLISHED');
        }else{
          assert(await publish.isDisabled());
          await page.getByText(t('The shared OSM account is unavailable. Contact the RockDev administrator.'),{exact:true}).waitFor();
          assert(!report.requests.some(r=>r.path.endsWith('/publish')));
        }
      }else{
        await page.getByText(t('A designated OSM curator must review and publish contributions.'),{exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:t('Publish to OSM'),exact:true}).count(),0);
        assert(!report.requests.some(r=>r.path.endsWith('/account')));
      }
      assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.fixtureErrors,[]);
      assert.equal(await page.locator('[data-ui=alert][data-type=error]:visible').count(),0);
      assert(!report.requests.some(r=>/connect|callback/u.test(r.path)));
      if(output)await page.screenshot({path:join(output,scenario.name+'.png'),fullPage:true});
      results.push({...scenario,passed:true,requests:report.requests});
    }catch(error){
      if(output){await page.screenshot({path:join(output,scenario.name+'-failure.png'),fullPage:true});await writeFile(join(output,scenario.name+'-failure.txt'),await page.locator('body').innerText());}
      throw error;
    }finally{await context.close();await fixture.close();}
  }
}finally{await browser.close();}
const result={passed:true,boundary:'production App with synthetic OSM HTTP responses',externalOsmWrites:0,scenarios:results};
if(output)await writeFile(join(output,'report.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));

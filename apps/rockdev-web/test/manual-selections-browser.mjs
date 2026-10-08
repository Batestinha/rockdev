import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,firefox} from 'playwright-core';

const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';assert(['chromium','firefox'].includes(engine));
const assetRoot=process.env.ROCKDEV_SELECTION_FIXTURE_ASSETS;assert(assetRoot&&path.resolve(assetRoot)===assetRoot);
const assets=new Map(await Promise.all(['fixture.js','fixture.css'].map(async name=>[name,await readFile(path.join(assetRoot,name))])));
const origin='http://127.0.0.1:17849',reports=[];
const browser=await ({chromium,firefox})[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',
  ...(engine==='chromium'?{args:['--no-sandbox','--disable-dev-shm-usage']}:{} )});
try{
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const context=await browser.newContext({viewport,serviceWorkers:'block'}),errors=[],checks=[],commands=[],items=[],cells=new Map();
    const now='2026-10-07T12:00:00.000Z',sourceId='c1650c29-c844-4d3a-8e72-1f6809f95ed0',snapshotId='1da6aaef-13bc-4127-a782-59d94fcbcd71';
    let generation=0,paused=false;const cell=(x)=>({id:`512:${x}:0`,x,y:0,geometry:{type:'Polygon',coordinates:[[
      [-9.10+x%25*.001,38.43+Math.floor(x/25)*.001],[-9.099+x%25*.001,38.43+Math.floor(x/25)*.001],
      [-9.099+x%25*.001,38.431+Math.floor(x/25)*.001],[-9.10+x%25*.001,38.431+Math.floor(x/25)*.001],[-9.10+x%25*.001,38.43+Math.floor(x/25)*.001]]]}});
    const adapter={key:'geojson-file',kind:'STRUCTURED_FILE',config:{}},sources=[{id:sourceId,key:'configured.custom.areas',label:'Custom administrative package',
      adapter,refreshDays:30,enabled:true,revision:1,activeSnapshotId:snapshotId,lastCompleteAt:now,nextRefreshAt:'2026-11-07T12:00:00.000Z',refreshState:'CURRENT',pendingSnapshotId:null}];
    try{
      const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url()),request=route.request(),body=request.postDataJSON();
        if(url.pathname.startsWith('/api/'))url.pathname=url.pathname.slice(4);
        const json=value=>route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
        if(url.origin!==origin)return route.abort();
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'});
        if(assets.has(url.pathname.slice(1)))return route.fulfill({contentType:url.pathname.endsWith('.css')?'text/css':'text/javascript',body:assets.get(url.pathname.slice(1))});
        if(url.pathname==='/v5/rockdev/detector/scanning/selection'){
          const selected=body.point?[cell(0)]:Array.from({length:125},(_,x)=>cell(x));return json({count:selected.length,limit:null,oversized:false,cells:selected});
        }
        if(url.pathname==='/v2/rockdev/scanning/selections'&&request.method()==='GET')return json({schemaVersion:2,queueGeneration:generation,queuePaused:paused,items,nextCursor:null});
        if(url.pathname==='/v2/rockdev/scanning/selections'){
          commands.push(body);generation++;let item=items.find(row=>row.id===body.selectionId);
          if(body.action==='CREATE'){
            item={id:body.selectionId,name:body.name,kind:body.kind,state:'DRAFT',filters:body.filters,pauseAfterCompletion:body.pauseAfterCompletion,
              revision:1,queuePosition:null,cellCount:0,resolvedCount:0,preparedCount:0,preparing:false,sourceCount:0,featureCount:0,createdAt:now,updatedAt:now,completedAt:null,activeBatchId:null};
            items.push(item);cells.set(item.id,[]);
          }else{
            assert.equal(body.expectedRevision,item.revision);item.revision++;
            if(body.action==='REPLACE_CELLS'){cells.set(item.id,body.cells.map(({x})=>cell(x)));item.name=body.name;item.filters=body.filters;item.pauseAfterCompletion=body.pauseAfterCompletion;}
            if(body.action==='ADD_SOURCE'){assert.equal(body.snapshotId,snapshotId);cells.set(item.id,[...cells.get(item.id),cell(200),cell(201)]);item.sourceCount=1;item.featureCount=body.featureIds?.length??0;}
            if(body.action==='QUEUE'){item.state='QUEUED';item.queuePosition=0;}
            if(body.action==='PAUSE')item.state='PAUSED';if(body.action==='RESUME')item.state='QUEUED';if(body.action==='CANCEL')item.state='CANCELLED';
            item.cellCount=cells.get(item.id).length;
          }
          return json({selection:item,queueGeneration:generation});
        }
        if(url.pathname==='/v2/rockdev/scanning/selection-cells'){
          const id=url.searchParams.get('selectionId'),item=items.find(row=>row.id===id),offset=Number(url.searchParams.get('cursor')?.split(':')[0]??0),all=cells.get(id);
          return json({schemaVersion:2,selectionId:id,revision:item.revision,total:all.length,
            items:all.slice(offset,offset+100).map(({id,...entry})=>({...entry,state:'DRAFT'})),nextCursor:offset+100<all.length?`${offset+100}:0`:null});
        }
        if(url.pathname==='/v2/rockdev/scanning/selections/control'){generation++;paused=body.paused;return json({queueGeneration:generation,paused});}
        if(url.pathname==='/v2/rockdev/scanning/sources')return json({schemaVersion:1,sources,adapters:[
          {key:'geojson-file',kind:'STRUCTURED_FILE',mode:'UPLOAD',label:'GeoJSON file upload',fields:[]},
          {key:'another-protocol',kind:'LIVE_SERVICE',mode:'HTTP',label:'Additional installed adapter',fields:[{key:'endpoint',label:'Additional endpoint',format:'URL',required:true}]}]});
        if(url.pathname==='/v2/rockdev/scanning/source-features')return json({schemaVersion:1,snapshot:{id:snapshotId,sourceId,state:'COMPLETE',acquiredAt:now,completedAt:now,
          sha256:'a'.repeat(64),sourceVersion:'1',featureCount:1,failure:null,sourceRevision:1,adapter,acquisition:null,normalizedSha256:null},
          items:[{key:'custom-area',name:'A named area',properties:{}}],nextCursor:null});
        return route.fulfill({status:404,body:'Unmocked fixture request'});
      });
      await page.goto(origin);await page.waitForFunction(()=>window.selectionFixture?.map?.loaded());
      const panel=page.getByRole('region',{name:'Manual scanning selections',exact:true}),canvas=page.locator('canvas.maplibregl-canvas');
      await panel.getByRole('button',{name:'Select cells on map',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('canvas.maplibregl-canvas')?.style.cursor==='crosshair');
      const bounds=await canvas.boundingBox();assert(bounds);await page.mouse.move(bounds.x+bounds.width/2-60,bounds.y+bounds.height/2-60);await page.mouse.down();
      await page.mouse.move(bounds.x+bounds.width/2+60,bounds.y+bounds.height/2+60,{steps:8});await page.mouse.up();
      await page.waitForFunction(()=>window.selectionFixture.count===125);
      assert(await panel.getByRole('checkbox',{name:'Apply geology filter',exact:true}).isChecked());
      assert(await panel.getByRole('checkbox',{name:'Apply settlement filter',exact:true}).isChecked());
      await panel.getByRole('textbox',{name:'Selection name',exact:true}).fill('First area');
      await panel.getByRole('button',{name:'Save as new draft',exact:true}).click();
      await page.waitForFunction(()=>window.selectionFixture.count===0&&!window.selectionFixture.selecting);
      assert.equal(items[0].cellCount,125);checks.push('Free rectangle selection saves more than 100 cells with both filters on');
      await panel.getByRole('button',{name:'Select cells on map',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('canvas.maplibregl-canvas')?.style.cursor==='crosshair');
      await canvas.click({position:{x:bounds.width/2,y:bounds.height/2}});
      await page.waitForFunction(()=>window.selectionFixture.count===1);await panel.getByRole('textbox',{name:'Selection name',exact:true}).fill('Second area');
      await panel.getByRole('button',{name:'Save as new draft',exact:true}).click();await page.waitForFunction(()=>!window.selectionFixture.selecting);
      assert.equal(items.length,2);assert.equal(items[0].cellCount,125);assert.equal(items[1].cellCount,1);checks.push('Two persistent selections coexist without replacing one another');
      await panel.getByText('Administrative source packages',{exact:true}).click();
      const choose=async(name,label)=>{
        await panel.locator('.ant-select').filter({has:page.getByRole('combobox',{name,exact:true})}).locator('.ant-select-selector').click();
        await page.locator('.ant-select-dropdown:visible').getByText(label,{exact:true}).click();
      };
      await choose('Target selection','First area');await choose('Source package','Custom administrative package · CURRENT');
      await panel.getByRole('checkbox',{name:'Select whole dataset',exact:true}).uncheck();await choose('Named source features','A named area');await page.keyboard.press('Escape');
      await panel.getByRole('button',{name:'Add administrative cells',exact:true}).click();await page.waitForFunction(()=>window.selectionFixture.changed>=3);
      assert.equal(items[0].cellCount,127);assert.deepEqual(commands.at(-1).featureIds,['custom-area']);checks.push('Configured administrative packages and named features use server identities');
      const first=panel.locator('article').filter({has:page.getByText('First area',{exact:true})});
      await first.getByRole('button',{name:'Edit cells',exact:true}).click();await page.waitForFunction(()=>window.selectionFixture.count===127);
      await page.waitForFunction(()=>document.querySelector('canvas.maplibregl-canvas')?.style.cursor==='crosshair');
      await canvas.click({position:{x:bounds.width/2,y:bounds.height/2},modifiers:['Control']});await page.waitForFunction(()=>window.selectionFixture.count===126);
      await panel.getByRole('button',{name:'Save cell changes',exact:true}).click();await page.waitForFunction(()=>!window.selectionFixture.selecting);
      assert.equal(items[0].cellCount,126);assert.equal(items[1].cellCount,1);checks.push('Paged saved cells reopen and administrative cells remain freely editable');
      await first.getByRole('button',{name:'Queue',exact:true}).click();await first.getByRole('button',{name:'Pause',exact:true}).click();
      await first.getByRole('button',{name:'Resume',exact:true}).waitFor();assert.equal(items[0].state,'PAUSED');
      await panel.getByRole('button',{name:'Pause queue',exact:true}).click();await panel.getByRole('button',{name:'Resume queue',exact:true}).waitFor();assert(paused);
      checks.push('Per-selection pause and queue-wide pause are separate controls');
      await choose('Source format','Additional installed adapter');await panel.getByRole('textbox',{name:'Additional endpoint',exact:true}).waitFor();
      checks.push('Additional adapter fields render from server capabilities without a dataset-specific UI branch');
      await page.reload();await page.getByText('Second area',{exact:true}).first().waitFor();assert.equal(items.length,2);
      assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.selectionFixture.errors),[]);
      reports.push({viewport,checks});
    }catch(error){console.error(JSON.stringify({failure:String(error),errors,body:await context.pages()[0]?.locator('body').innerText()}));throw error;}
    finally{await context.close();}
  }
  console.log(JSON.stringify({passed:true,engine,reports}));
}finally{await browser.close();}

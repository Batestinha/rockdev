import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,firefox} from 'playwright-core';

const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';assert(['chromium','firefox'].includes(engine));
const assetRoot=process.env.ROCKDEV_SELECTION_FIXTURE_ASSETS;assert(assetRoot&&path.resolve(assetRoot)===assetRoot);
const assets=new Map(await Promise.all(['fixture.js','fixture.css'].map(async name=>[name,await readFile(path.join(assetRoot,name))])));
const origin='http://127.0.0.1:17849',reports=[];
const browser=await ({chromium,firefox})[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',
  ...(process.env.ROCKDEV_BROWSER_EXECUTABLE?{executablePath:process.env.ROCKDEV_BROWSER_EXECUTABLE}:{}),
  ...(engine==='chromium'?{args:['--no-sandbox','--disable-dev-shm-usage']}:{} )});
try{
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const context=await browser.newContext({viewport,hasTouch:true,serviceWorkers:'block'}),errors=[],checks=[],commands=[],items=[],cells=new Map();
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
            if(body.action==='ADD_OBJECTS'){assert.equal(body.objects[0].snapshotId,snapshotId);cells.set(item.id,[...cells.get(item.id),cell(200),cell(201)]);item.sourceCount=1;item.featureCount=body.objects.length;}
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
        if(url.pathname==='/v2/rockdev/scanning/datasets/features')return json({schemaVersion:1,items:[{
          ref:{kind:'SOURCE',sourceId,snapshotId,featureId:'custom-area'},name:'A named area',layerTitle:'Custom administrative package',
          designation:null,selectable:true,bounds:[-9.1,38.43,-9.09,38.44],acquiredAt:now,sourceUrl:null,properties:{}}],nextCursor:null,truncated:false});
        if(url.pathname==='/v2/rockdev/scanning/datasets/identify')return json({schemaVersion:1,items:[{
          ref:{kind:'SOURCE',sourceId,snapshotId,featureId:body.coordinate[0]<-9.09?'custom-area':'other-area'},name:body.coordinate[0]<-9.09?'A named area':'Another area',
          layerTitle:'Custom administrative package',designation:null,selectable:true,bounds:[-9.1,38.43,-9.09,38.44],acquiredAt:now,sourceUrl:null,properties:{}}],nextCursor:null,truncated:false});
        if(url.pathname==='/v2/rockdev/scanning/datasets/preview')return json({schemaVersion:1,objects:body.objects.map(ref=>({ref,name:ref.featureId==='custom-area'?'A named area':'Another area',
          layerTitle:'Custom administrative package',designation:null,selectable:true,bounds:[-9.1,38.43,-9.09,38.44],acquiredAt:now,sourceUrl:null,properties:{},geometry:cell(200).geometry,geometrySha256:'a'.repeat(64)})),cellCount:2,newCellCount:2,
          outsideMainland:false,truncated:false,cells:[cell(200),cell(201)].map(({id,...entry})=>entry)});
        if(url.pathname==='/v2/rockdev/scanning/source-features')return json({schemaVersion:1,snapshot:{id:snapshotId,sourceId,state:'COMPLETE',acquiredAt:now,completedAt:now,
          sha256:'a'.repeat(64),sourceVersion:'1',featureCount:1,failure:null,sourceRevision:1,adapter,acquisition:null,normalizedSha256:null},
          items:[{key:'custom-area',name:'A named area',properties:{}}],nextCursor:null});
        return route.fulfill({status:404,body:'Unmocked fixture request'});
      });
      await page.goto(origin);await page.waitForFunction(()=>window.selectionFixture?.map?.loaded());
      const panel=page.getByRole('region',{name:'Manual scanning selections',exact:true}),canvas=page.locator('canvas.maplibregl-canvas');
      const picker=panel.locator('.overlay-object-picker');
      const choose=async(name,label,scope=picker)=>{
        await scope.locator('.ant-select').filter({has:page.getByRole('combobox',{name,exact:true})}).locator('.ant-select-selector').click();
        await page.locator('.ant-select-dropdown:visible').getByTitle(label,{exact:true}).click();
      };
      await choose('Dataset','Custom administrative package');await picker.getByRole('button',{name:'Choose on map',exact:true}).click();
      const mapBounds=await canvas.boundingBox();assert(mapBounds);
      const left={x:mapBounds.width*.3,y:mapBounds.height*.5},right={x:mapBounds.width*.7,y:mapBounds.height*.5};
      await canvas.click({position:left});await page.waitForFunction(()=>window.selectionFixture.picked.join(',')==='custom-area');
      await canvas.click({position:right,modifiers:['Control']});await page.waitForFunction(()=>window.selectionFixture.picked.join(',')==='custom-area,other-area');
      // MapLibre reserves Shift for box zoom; it must not change the selected items.
      await canvas.click({position:right,modifiers:['Shift']});assert.deepEqual(await page.evaluate(()=>window.selectionFixture.picked),['custom-area','other-area']);
      await canvas.click({position:right});await page.waitForFunction(()=>window.selectionFixture.picked.join(',')==='other-area');
      await picker.locator('.ant-segmented-item').filter({has:page.getByRole('radio',{name:'Add',exact:true})}).click();
      await canvas.tap({position:left});await page.waitForFunction(()=>window.selectionFixture.picked.join(',')==='other-area,custom-area');
      await picker.getByRole('button',{name:'Done',exact:true}).click();assert.equal(commands.length,0);
      await picker.getByRole('button',{name:'Remove',exact:true}).first().click();await picker.getByRole('button',{name:'Remove',exact:true}).first().click();
      await page.waitForFunction(()=>window.selectionFixture.picked.length===0);
      checks.push('Real MapLibre picking replaces, Ctrl adds, Shift keeps native box zoom and touch Add preserves selection without saving');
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
      await choose('Dataset','Custom administrative package');await choose('Dataset items','A named area — Custom administrative package');await page.keyboard.press('Escape');
      await picker.getByRole('button',{name:'Add to existing draft',exact:true}).click();await choose('Target draft','First area');
      await picker.getByRole('button',{name:'Add to draft',exact:true}).click();await page.waitForFunction(()=>window.selectionFixture.changed>=3);
      assert.equal(items[0].cellCount,127);assert.deepEqual(commands.at(-1).objects,[{kind:'SOURCE',sourceId,snapshotId,featureId:'custom-area'}]);
      checks.push('Uploaded dataset items use retained server identities and add to an existing draft');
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
      await page.getByText('Administration datasets',{exact:true}).click();
      const admin=page.getByRole('region',{name:'Dataset administration',exact:true});
      await choose('Source format','Additional installed adapter',admin);await admin.getByRole('textbox',{name:'Additional endpoint',exact:true}).waitFor();
      checks.push('Additional adapter fields render from server capabilities without a dataset-specific UI branch');
      await page.reload();await page.getByText('Second area',{exact:true}).first().waitFor();assert.equal(items.length,2);
      items.push({...items[0],id:'a654be7f-1c78-48a5-adf3-16d7e4292395',name:'Completed area',state:'COMPLETED',completedAt:now},
        {...items[1],id:'54c5ff84-9371-4b26-b9d2-adf5daf2bfe8',name:'Cancelled area',state:'CANCELLED'});
      await page.reload();await panel.getByText('History (2)',{exact:true}).waitFor();
      const history=panel.locator('details.manual-selection-history');
      assert.equal(await history.getAttribute('open'),null);assert.equal(await panel.locator('article').count(),2);
      assert.equal(await panel.getByText('Completed area',{exact:true}).count(),0);
      assert.equal(await panel.getByText('Cancelled area',{exact:true}).count(),0);
      await history.locator('summary').click();await history.getByText('Completed area',{exact:true}).waitFor();
      assert(await history.getByText('Cancelled area',{exact:true}).isVisible());assert.equal(await history.getByRole('button').count(),0);
      await history.locator('summary').click();await page.waitForFunction(()=>!document.querySelector('details.manual-selection-history').open);
      await panel.locator('article').filter({has:page.getByText('Second area',{exact:true})}).getByRole('button',{name:'Cancel',exact:true}).click();
      await panel.getByText('History (3)',{exact:true}).waitFor();
      assert.equal(await panel.locator('article').count(),1);assert.equal(await history.getAttribute('open'),null);
      assert.equal(await panel.getByText('Second area',{exact:true}).count(),0);assert.equal(items.length,4);
      checks.push('Completed and cancelled selections stay in collapsed History; cancelling an active selection preserves it without reopening History');
      await history.locator('summary').click();await history.getByText('Second area',{exact:true}).waitFor();
      items[0].state='COMPLETED';items[0].completedAt=now;
      await page.reload();await panel.getByText('No active selections.',{exact:true}).waitFor();
      assert.equal(await history.getAttribute('open'),null);assert.equal(await panel.locator('article').count(),0);
      await panel.getByText('History (4)',{exact:true}).waitFor();
      await history.locator('summary').click();await history.getByText('First area',{exact:true}).waitFor();
      assert.equal(await history.locator('article').count(),4);assert.equal(items.length,4);
      checks.push('Reload starts with History collapsed and an empty active queue still exposes every retained selection on demand');
      assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.selectionFixture.errors),[]);
      reports.push({viewport,checks});
    }catch(error){console.error(JSON.stringify({failure:String(error),errors,body:await context.pages()[0]?.locator('body').innerText().catch(()=> '[page closed]')}));throw error;}
    finally{await context.close();}
  }
  console.log(JSON.stringify({passed:true,engine,reports}));
}finally{await browser.close();}

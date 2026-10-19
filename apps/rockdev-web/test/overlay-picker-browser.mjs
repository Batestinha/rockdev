import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

// Local UI acceptance with retained, synthetic datasets; no external service or account.
const root=await mkdtemp(join(tmpdir(),'rockdev-dataset-picker-browser-'));
console.log(JSON.stringify({owner:'rockdev-dataset-picker-ui-test',path:root,removalCondition:'finally'}));
const sourceId='10000000-0000-4000-8000-000000000001',secondSource='10000000-0000-4000-8000-000000000002';
const snapshotId='20000000-0000-4000-8000-000000000001',selectionId='30000000-0000-4000-8000-000000000001';
const geometry={type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]]]};
const first={ref:{kind:'SOURCE',sourceId,snapshotId,featureId:'arrabida'},name:'Arrábida',layerTitle:'RNAP',designation:'Parque Natural',
  selectable:true,bounds:[-9,38,-8,39],acquiredAt:'2026-10-12T12:00:00Z',sourceUrl:'https://example.org/areas',properties:{tipo:'ZEC'}};
const second={...first,ref:{...first.ref,sourceId:secondSource,featureId:'monsanto'},name:'Monsanto',layerTitle:'Uploaded parks',sourceUrl:null};
const geology={...first,ref:{kind:'GEOLOGY',releaseId:snapshotId,collectionId:'geology',featureId:'granite',componentId:'b'.repeat(64)},name:'Granite',layerTitle:'LNEG geology'};
const point={...first,name:'PEAP point',selectable:false,ref:{...first.ref,featureId:'point'}};
const all=[first,second,point];
const layers=[{id:sourceId,title:'RNAP',snapshotId,selectable:true},{id:secondSource,title:'Uploaded parks',snapshotId,selectable:true}];
const selection={id:selectionId,name:'Existing draft',kind:'FRESH',state:'DRAFT',filters:{geology:true,settlements:true},pauseAfterCompletion:false,
  revision:1,queuePosition:null,cellCount:0,resolvedCount:0,preparedCount:0,preparing:false,sourceCount:0,featureCount:0,
  createdAt:'2026-10-12T12:00:00Z',updatedAt:'2026-10-12T12:00:00Z',completedAt:null,activeBatchId:null};
const commands=[],errors=[],reads=[],identifies=[],previews=[];let server,context;
try{
  const bundle=await build({stdin:{contents:`
    import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
    import {LanguageProvider} from '../src/language.js';import {OverlayObjectPicker} from '../src/OverlayObjectPicker.js';
    import {useMapPickInput} from '../src/use-map-pick-input.js';
    import {initializePreferences} from '../src/workspace-preferences.js';initializePreferences({language:'en'});
    function App(){const [picking,setPicking]=useState(false),[preview,setPreview]=useState(),[coordinate,setCoordinate]=useState();
      const [states,setStates]=useState([]),[geo,setGeo]=useState(false),host=useRef(null),input=useMapPickInput(host);
      return <LanguageProvider><main style={{maxWidth:420,padding:12}}>
        <div ref={host} aria-label="Fixture map">{[0,1,2,3,4].map(x=><button key={x} onClick={()=>setCoordinate(c=>({point:[x,38],revision:(c?.revision??0)+1,input:{...input.current}}))}>Map {x}</button>)}</div>
        <OverlayObjectPicker layers={${JSON.stringify(layers)}} states={states} online disabled={false} coordinate={coordinate}
          picking={picking} onPicking={setPicking} onPreview={setPreview} onLocate={()=>{}} kind="FRESH" drafts={[${JSON.stringify(selection)}]}
          geologyRevision="1" geologyVisible={geo} onEnableLayer={id=>{if(id==='lneg-rock-types')setGeo(true);else setStates(current=>[...current.filter(s=>s.id!==id),{id,visible:true,opacity:.18}]);}}
          createDraft={async()=>{window.created=(window.created??0)+1;return ${JSON.stringify(selection)};}} onChanged={async()=>{}}/>
        <output data-testid="preview">{preview?.objects.map(item=>item.name).join(',')??''}</output>
        <output data-testid="enabled">{states.filter(s=>s.visible).map(s=>s.id).join(',')}{geo?'geology':''}</output>
        <output data-testid="picking">{String(picking)}</output>
      </main></LanguageProvider>;
    }createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:dirname(fileURLToPath(import.meta.url)),loader:'tsx'},
    bundle:true,write:false,platform:'browser',format:'esm',jsx:'automatic',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}});
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://localhost'),path=url.pathname;
      if(path==='/app.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].contents);return;}
      if(path.startsWith('/api/')){
        const chunks=[];for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):undefined;
        res.setHeader('content-type','application/json');
        const send=value=>res.end(JSON.stringify(value)),list=(items,nextCursor=null)=>send({schemaVersion:1,items,nextCursor,truncated:!!nextCursor});
        if(path.endsWith('/datasets/features')){
          reads.push(Object.fromEntries(url.searchParams));let items=all.filter(item=>!url.searchParams.get('sourceId')||item.ref.sourceId===url.searchParams.get('sourceId'));
          const q=url.searchParams.get('q')?.toLowerCase();if(q)items=items.filter(item=>item.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').includes(q));
          if(!q&&!url.searchParams.get('sourceId'))return url.searchParams.has('cursor')?list(items.slice(1)):list(items.slice(0,1),'next');
          return list(items);
        }
        if(path.endsWith('/datasets/identify')){
          identifies.push(body);const x=body.coordinate[0];if(x===4)await new Promise(resolve=>setTimeout(resolve,350));
          const found=x===3?[]:body.geologyRevision&&body.layers.length===0?[geology]:x===1?[second]:x===2?[first,second]:[first];
          return list(found.filter(item=>item.ref.kind==='GEOLOGY'||body.layers.some(layer=>layer.sourceId===item.ref.sourceId)));
        }
        if(path.endsWith('/datasets/preview')){
          previews.push(body);const items=body.objects?.map(ref=>[...all,geology].find(item=>JSON.stringify(ref)===JSON.stringify(item.ref)))??[];
          if(items.some(item=>!item))throw Error('Unrecognized retained reference');
          return send({schemaVersion:1,objects:items.map(item=>({...item,geometry,geometrySha256:'a'.repeat(64)})),
            cellCount:body.wholeDataset?300:items.length*9,newCellCount:body.wholeDataset?300:items.length*9,outsideMainland:false,truncated:!!body.wholeDataset,cells:[{x:0,y:0,geometry}]});
        }
        if(path.endsWith('/scanning/selections')){commands.push(body);return send({selection:{...selection,revision:2,cellCount:9,sourceCount:1,featureCount:1},queueGeneration:1});}
        res.statusCode=404;return send({message:'Unexpected fixture request: '+path});
      }
      res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }catch(error){errors.push(error);res.statusCode=500;res.end('fixture error');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  context=await chromium.launchPersistentContext(root,{executablePath:process.env.ROCKDEV_CHROMIUM_EXECUTABLE??'/home/sidecar/.local/bin/chromium',
    headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),args:['--no-sandbox','--disable-dev-shm-usage'],viewport:{width:1000,height:1000},hasTouch:true,downloadsPath:join(root,'downloads')});
  await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'})));
  const page=context.pages()[0];page.on('pageerror',error=>errors.push(error));page.setDefaultTimeout(15000);
  const origin=`http://127.0.0.1:${server.address().port}`;
  const choose=async(name,label)=>{await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name,exact:true})}).locator('.ant-select-selector').click();await page.locator('.ant-select-dropdown:visible').getByTitle(label,{exact:true}).click();};
  const previewIs=async text=>{await page.waitForFunction(value=>document.querySelector('[data-testid=preview]').textContent===value,text);};
  await page.goto(origin,{waitUntil:'networkidle'});
  assert(await page.getByRole('button',{name:'Choose on map',exact:true}).isDisabled());
  await page.getByRole('combobox',{name:'Dataset items',exact:true}).click();
  await page.locator('.ant-select-dropdown:visible').getByText('Arrábida — RNAP',{exact:true}).waitFor();
  assert.equal(reads[0].q,'');assert.equal(reads[0].sourceId,undefined);
  await page.getByRole('button',{name:'More results',exact:true}).click();
  await page.locator('.ant-select-dropdown:visible').getByText('Monsanto — Uploaded parks',{exact:true}).click();
  await previewIs('Monsanto');assert((await page.getByTestId('enabled').textContent()).includes(secondSource));
  assert(await page.locator('.ant-select-item-option').filter({hasText:'PEAP point'}).evaluate(el=>el.classList.contains('ant-select-item-option-disabled')));
  await page.keyboard.press('Escape');
  await choose('Dataset','RNAP');await previewIs('Monsanto');
  await page.getByRole('combobox',{name:'Dataset items',exact:true}).click();
  await page.getByRole('combobox',{name:'Dataset items',exact:true}).fill('arrabida');
  await page.locator('.ant-select-dropdown:visible').getByText('Arrábida — RNAP',{exact:true}).click();await page.keyboard.press('Escape');
  await previewIs('Monsanto,Arrábida');assert(reads.some(r=>r.q==='arrabida'&&r.sourceId===sourceId));assert.equal(commands.length,0);
  await page.getByRole('button',{name:'Choose on map',exact:true}).click();
  await page.getByRole('button',{name:'Map 0',exact:true}).click();await previewIs('Arrábida');
  assert.deepEqual(identifies.at(-1).layers,[{sourceId,snapshotId}]);
  await choose('Dataset','All datasets');
  await page.getByRole('button',{name:'Map 1',exact:true}).click({modifiers:['Control']});await previewIs('Arrábida,Monsanto');
  await page.getByRole('button',{name:'Map 1',exact:true}).click({modifiers:['Control']});await page.waitForTimeout(100);await previewIs('Arrábida,Monsanto');
  await page.getByRole('button',{name:'Map 0',exact:true}).click({modifiers:['Shift']});await previewIs('Arrábida');
  await page.getByRole('button',{name:'Map 2',exact:true}).click();
  await page.getByRole('button',{name:'Monsanto — Uploaded parks',exact:true}).click();await previewIs('Monsanto');
  await page.getByRole('button',{name:'Map 3',exact:true}).click();await page.getByText('No selectable dataset items at this point.',{exact:true}).waitFor();await previewIs('Monsanto');
  await page.getByRole('button',{name:'Map 4',exact:true}).click();await page.getByRole('button',{name:'Map 1',exact:true}).click();
  await page.waitForTimeout(450);await previewIs('Monsanto');
  await page.keyboard.press('Escape');assert.equal(await page.getByTestId('picking').textContent(),'false');await previewIs('Monsanto');
  await page.getByRole('button',{name:'Add to existing draft',exact:true}).click();await choose('Target draft','Existing draft');await previewIs('Monsanto');
  await page.getByRole('button',{name:'Add to draft',exact:true}).click();await page.getByText('Items saved to draft. Review the cells, then queue the selection.',{exact:true}).waitFor();
  assert.equal(commands.at(-1).action,'ADD_OBJECTS');assert.deepEqual(commands.at(-1).objects,[second.ref]);assert.equal(commands.at(-1).expectedRevision,1);
  assert.equal(await page.evaluate(()=>window.created??0),0);
  await page.reload();await choose('Dataset','Uploaded parks');await page.getByRole('button',{name:'Select whole dataset',exact:true}).click();
  await page.getByText('300 intersecting cells; 300 new cells.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Save as new draft',exact:true}).click();await page.getByText('Items saved to draft. Review the cells, then queue the selection.',{exact:true}).waitFor();
  assert.equal(commands.at(-1).action,'ADD_SOURCE');assert.equal(commands.at(-1).snapshotId,snapshotId);assert(!('featureIds' in commands.at(-1)));
  assert.equal(await page.evaluate(()=>window.created),1);
  await page.reload();await page.setViewportSize({width:390,height:844});await choose('Dataset','Rock types — select on map');
  assert.equal(await page.getByRole('combobox',{name:'Dataset items',exact:true}).count(),0);
  await page.getByRole('button',{name:'Choose on map',exact:true}).click();await page.getByRole('button',{name:'Map 0',exact:true}).tap();await previewIs('Granite');
  assert((await page.getByTestId('enabled').textContent()).includes('geology'));assert.equal(identifies.at(-1).geologyRevision,'1');
  await choose('Dataset','RNAP');await page.locator('.ant-segmented-item').filter({has:page.getByRole('radio',{name:'Add',exact:true})}).click();
  await page.getByRole('button',{name:'Map 0',exact:true}).tap();await previewIs('Granite,Arrábida');
  await page.locator('.ant-segmented-item').filter({has:page.getByRole('radio',{name:'Replace',exact:true})}).click();await page.getByRole('button',{name:'Map 0',exact:true}).tap();await previewIs('Arrábida');
  await page.getByRole('button',{name:'Done',exact:true}).click();await previewIs('Arrábida');
  assert.equal(commands.some(c=>c.action==='QUEUE'),false);assert.deepEqual(errors,[]);
  console.log('Dataset picker passed: global browsing, pagination, searchable dropdowns, filter retention, auto preview, overlay activation, Ctrl/Shift, overlaps, misses, stale clicks, draft saves, whole datasets, geology and touch.');
}finally{await context?.close();if(server)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}

import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

// Local, synthetic UI acceptance. No external map SDK, account or API is used.
const root=await mkdtemp(join(tmpdir(),'rockdev-thematic-browser-'));
console.log(JSON.stringify({owner:'rockdev-thematic-ui-test',path:root,removalCondition:'finally'}));
const sourceId='10000000-0000-4000-8000-000000000001',snapshotId='20000000-0000-4000-8000-000000000001',selectionId='30000000-0000-4000-8000-000000000001';
const geometry={type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]]]};
const feature={ref:{kind:'SOURCE',sourceId,snapshotId,featureId:'arrabida'},name:'Arrábida',layerTitle:'RNAP',designation:'Parque Natural',
  selectable:true,bounds:[-9,38,-8,39],acquiredAt:'2026-10-12T12:00:00Z',sourceUrl:'https://example.org/areas',properties:{tipo:'ZEC'}};
const selection={id:selectionId,name:'Arrábida',kind:'FRESH',state:'DRAFT',filters:{geology:true,settlements:true},pauseAfterCompletion:false,
  revision:1,queuePosition:null,cellCount:0,resolvedCount:0,preparedCount:0,preparing:false,sourceCount:0,featureCount:0,
  createdAt:'2026-10-12T12:00:00Z',updatedAt:'2026-10-12T12:00:00Z',completedAt:null,activeBatchId:null};
const commands=[],errors=[];let server,context;
try{
  const bundle=await build({stdin:{contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {LanguageProvider} from '../src/language.js';import {OverlayObjectPicker} from '../src/OverlayObjectPicker.js';
    import {initializePreferences} from '../src/workspace-preferences.js';initializePreferences({language:'en'});
    function App(){const [drafts,setDrafts]=useState([]),[picking,setPicking]=useState(false),[preview,setPreview]=useState();
      return <LanguageProvider><main style={{width:420,padding:20}}><OverlayObjectPicker layers={[]} states={[]} online disabled={false}
        picking={picking} onPicking={setPicking} onPreview={setPreview} onLocate={()=>{}} kind="FRESH" drafts={drafts}
        createDraft={async()=>{const draft=${JSON.stringify(selection)};setDrafts([draft]);return draft;}} onChanged={async()=>{}}/>
        <output data-testid="preview">{preview?.cellCount??0}</output></main></LanguageProvider>;
    }createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:dirname(fileURLToPath(import.meta.url)),loader:'tsx'},
    bundle:true,write:false,platform:'browser',format:'esm',jsx:'automatic',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}});
  server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/app.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].contents);return;}
      if(path.startsWith('/api/')){
        const chunks=[];for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):undefined;
        res.setHeader('content-type','application/json');
        if(path.endsWith('/overlays/features'))res.end(JSON.stringify({schemaVersion:1,items:[feature,{...feature,name:'PEAP point',selectable:false,ref:{...feature.ref,featureId:'point'}}],nextCursor:null,truncated:false}));
        else if(path.endsWith('/overlays/preview')){assert.equal(body.objects.length,1);res.end(JSON.stringify({schemaVersion:1,
          objects:[{...feature,geometry,geometrySha256:'a'.repeat(64)}],cellCount:9,newCellCount:9,outsideMainland:false,truncated:false,cells:[{x:0,y:0,geometry}]}));}
        else if(path.endsWith('/scanning/selections')){commands.push(body);res.end(JSON.stringify({selection:{...selection,revision:2,cellCount:9,sourceCount:1,featureCount:1},queueGeneration:1}));}
        else{res.statusCode=404;res.end(JSON.stringify({message:'Unexpected fixture request'}));}return;
      }
      res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }catch(error){errors.push(error);res.statusCode=500;res.end('fixture error');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  context=await chromium.launchPersistentContext(root,{executablePath:process.env.ROCKDEV_CHROMIUM_EXECUTABLE??'/home/sidecar/.local/bin/chromium',
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],viewport:{width:1000,height:1000},downloadsPath:join(root,'downloads')});
  await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'})));
  const page=context.pages()[0];page.on('pageerror',error=>{errors.push(error);console.error('Browser error:',error.message);});page.setDefaultTimeout(30000);
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  await page.getByText('Select map objects',{exact:true}).click();
  await page.getByRole('searchbox',{name:'Search map objects'}).count().then(async count=>{
    const input=count?page.getByRole('searchbox',{name:'Search map objects'}):page.getByRole('textbox',{name:'Search map objects'});
    await input.fill('arrabida');await input.press('Enter');
  });
  await page.getByRole('checkbox',{name:'Arrábida',exact:true}).check();
  assert.equal(await page.getByRole('checkbox',{name:'PEAP point',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'Preview scan cells',exact:true}).click();
  await page.getByText('9 intersecting cells; 9 new cells.',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('preview').textContent(),'9');assert.equal(commands.length,0);
  await page.getByRole('button',{name:'Add objects to draft',exact:true}).click();
  await page.getByText('Objects saved to draft. Review the cells, then queue the selection.',{exact:true}).waitFor();
  assert.equal(commands.length,1);assert.equal(commands[0].action,'ADD_OBJECTS');assert.deepEqual(commands[0].objects,[feature.ref]);
  assert.equal(commands[0].expectedRevision,1);assert.equal(commands.some(c=>c.action==='QUEUE'),false);
  assert.equal(await page.getByTestId('preview').textContent(),'0');assert.deepEqual(errors,[]);
  console.log('Overlay picker browser acceptance passed: search, point inspection, preview, draft-only add and no automatic queue.');
}finally{await context?.close();if(server)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}

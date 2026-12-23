import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';

/** Exercise the actual Workspace, MapLibre, geology worker and input handlers. */
export async function runWorkspaceUiRegressionChecks({cdp,evaluate,click:clickControl,record,eventually,delay,requests,offlineFieldEnabled,runtime}){
  const click=async selector=>{
    await eventually(()=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0;})()`));
    await clickControl(selector);
  };
  const named=async(label,scope='button')=>{
    await eventually(()=>evaluate(`(()=>{document.querySelector('[data-ui-regression-target]')?.removeAttribute('data-ui-regression-target');
      const e=[...document.querySelectorAll(${JSON.stringify(scope)})].find(e=>e.textContent.trim()===${JSON.stringify(label)}&&e.getClientRects().length&&!e.disabled);
      if(!e)return false;e.dataset.uiRegressionTarget='true';return true;})()`));
    if(scope==='[role="menuitem"]'){
      await evaluate("document.querySelector('[data-ui-regression-target]').focus()");
      for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }else await click('[data-ui-regression-target]');
  };
  const hidePanel=async()=>{
    // Closing an overlay restores the underlying task. Close that task as a
    // second explicit action; neither action may silently count for the other.
    // Modes (Discovery, Administration) close from the panel chrome; tool and selection panels from their X.
    for(let attempt=0;attempt<2&&!await hidden();attempt++){
      await evaluate(`(()=>{document.querySelectorAll('[data-regression-close]').forEach(e=>e.removeAttribute('data-regression-close'));const visible=e=>e.getClientRects().length;const button=[...document.querySelectorAll('.explorer-detail-panel:not([hidden]) .explorer-panel-heading-actions button[aria-label="Close selection"]')].find(visible)??[...document.querySelectorAll('#workspace-context .workspace-mode-close')].find(visible);if(!button)throw Error('No visible close control');button.dataset.regressionClose='true';window.regressionClosingControl=button;})()`);
      await click('[data-regression-close]');
      await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden||!window.regressionClosingControl.getClientRects().length"));
    }
    assert(await hidden(),'Closing the overlay and its underlying task must hide the rail');
  };
  const hidden=()=>evaluate("document.querySelector('#workspace-context').hidden");
  // Desktop destinations live in the left drawer behind the top bar's menu button.
  const openMenu=async()=>{if(await evaluate("document.querySelector('.workspace-menu-toggle')?.getAttribute('aria-expanded')==='false'"))await click('.workspace-menu-toggle');
    await eventually(()=>evaluate("getComputedStyle(document.querySelector('.workspace-task-rail')).visibility==='visible'"));};
  const launch=async label=>{if(label==='Administration')return named(label,'.workspace-account-actions button');await openMenu();return named(label,'.workspace-task-rail button[data-destination]');};
  const rows='.manual-scanning-selections > article[data-scan-request]';
  const allRows='.manual-scanning-selections article[data-scan-request]';
  const reload=async()=>{const before=await evaluate('performance.timeOrigin');await cdp('Page.reload',{ignoreCache:true});
    await eventually(()=>evaluate(`performance.timeOrigin!==${before}&&!!document.querySelector('.discovery-navigation[aria-label="Discovery tasks"]')`));
    await named('LiDAR scanning','.discovery-navigation[aria-label="Discovery tasks"] button');
    await eventually(()=>evaluate(`document.querySelectorAll('${rows}').length>=2`));};
  const rowNames=()=>evaluate(`[...document.querySelectorAll('${rows}>strong')].map(e=>e.textContent)`);
  const rowButton=async(name,label)=>{
    await eventually(()=>evaluate(`(()=>{document.querySelector('[data-selection-action]')?.removeAttribute('data-selection-action');
      const row=[...document.querySelectorAll('${allRows}')].find(e=>e.querySelector('strong')?.textContent===${JSON.stringify(name)});
      const button=[...(row?.querySelectorAll('button')??[])].find(e=>e.textContent===${JSON.stringify(label)}&&!e.disabled);
      const target=button??[...(row?.querySelectorAll('button')??[])].find(e=>e.textContent==='Actions'&&!e.disabled);
      if(!target)return false;target.dataset.selectionAction='true';target.dataset.opensMenu=String(!button);return true;})()`));
    const menu=await evaluate("document.querySelector('[data-selection-action]').dataset.opensMenu==='true'");
    await click('[data-selection-action]');
    if(menu)await named(label,'[role="menuitem"]');
  };
  const disclosure=async prefix=>{
    await named(prefix,'.manual-scanning-selections > details > summary');
  };
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
  await launch('Discovery');
  await named('LiDAR scanning','.discovery-navigation[aria-label="Discovery tasks"] button');
  await eventually(()=>evaluate(`document.querySelectorAll('${rows}').length===2`));
  const chrome=await evaluate(`(()=>{const p=document.querySelector('#workspace-context'),nav=document.querySelector('.workspace-task-rail');return {
    labels:[...nav.querySelectorAll('button[data-destination]')].map(b=>b.textContent.trim()),heights:[...nav.querySelectorAll('button[data-destination]')].map(b=>b.getBoundingClientRect().height),
    beside:nav.getBoundingClientRect().right<p.getBoundingClientRect().left,embedded:p.querySelectorAll('.workspace-panel-launcher').length,
    toolbarHide:document.querySelectorAll('.rockdev-command-bar [aria-label="Hide side panel"]').length,anyHide:document.querySelectorAll('[aria-label="Hide side panel"]').length,
    modeClose:p.querySelectorAll('.workspace-mode-close').length};})()`);
  // Explore is gone: home is place browsing, reached by closing the open tool or mode.
  assert.deepEqual(chrome.labels,['My work','Paths','OpenStreetMap','Discovery','Offline']);
  assert(chrome.heights.every(height=>height>=44));assert(chrome.beside);assert.equal(chrome.embedded,0);assert.equal(chrome.toolbarHide,0);assert.equal(chrome.anyHide,0);assert.equal(chrome.modeClose,1);
  await record('task-rail-actions-and-hide-in-panel',true);
  for(const section of ['Administration','Offline','Discovery']){
    await hidePanel();await eventually(hidden);await launch(section);await eventually(async()=>!await hidden());
    const expected=section==='Administration'?'Providers and diagnostics':section==='Discovery'?'Scans':'Offline';
    await eventually(()=>evaluate(`document.querySelector('#workspace-context').innerText.includes(${JSON.stringify(expected)})`));
    assert.equal(await evaluate(`document.querySelector('.workspace-task-rail [aria-current="page"],.workspace-account-actions [aria-current="page"]')?.textContent.trim()`),section);
  }
  await record('chrome-actions-reopen-correct-panel-content',true);
  await named('LiDAR scanning','.discovery-navigation[aria-label="Discovery tasks"] button');
  assert.equal(await evaluate("document.querySelectorAll('.scanning-ordered-queue,.priority-rules').length"),0,
    'The retired automatic-plan UI must not be mistaken for the current selection queue');
  assert.equal(await evaluate("[...document.querySelectorAll('.manual-scanning-selections > details')].find(e=>e.querySelector('summary').textContent==='History (1)')?.open"),false);
  await rowButton('Fixture selection 2','Up');
  await eventually(async()=> (await rowNames())[0]==='Fixture selection 2');
  assert(requests.some(request=>request.path==='/api/v2/rockdev/scanning/selections/order'));
  await reload();assert.deepEqual(await rowNames(),['Fixture selection 2','Fixture selection 1']);
  await record('current-manual-queue-order-persists-after-reload',true);
  await disclosure('History (1)');
  await eventually(()=>evaluate("[...document.querySelectorAll('.manual-scanning-selections > details[open]')].some(e=>e.innerText.includes('Completed'))"));
  await disclosure('History (1)');
  await named('New scan','.manual-scanning-selections button');
  await named('Select cells on map','.manual-scanning-selections button');
  const point=await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project([-9.0908,38.4405]),r=m.getCanvas().getBoundingClientRect();return{x:r.left+p.x,y:r.top+p.y};})()");
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  await eventually(()=>evaluate("document.querySelector('.manual-scanning-selections [role=status]')?.textContent.includes('1 cells selected')"));
  assert.equal(await evaluate("document.querySelectorAll('.map-hit-chooser').length"),0,'Active cell editing must take priority over map hits');
  await click('.manual-selection-editor input[maxlength="200"]');await cdp('Input.insertText',{text:'Map regression selection'});
  await named('Review scan','.manual-scanning-selections button');
  await named('Save draft','.manual-scanning-selections button');
  await eventually(()=>evaluate("document.querySelector('.manual-scanning-selections').innerText.includes('Fixture save interrupted')"));
  assert.equal(requests.filter(request=>request.body?.action==='CREATE').length,1);
  await named('Save draft','.manual-scanning-selections button');
  await eventually(()=>evaluate("!document.querySelector('.manual-selection-editor')"));
  await disclosure('Drafts (1)');
  await eventually(()=>evaluate(`[...document.querySelectorAll('${allRows}')].some(e=>e.querySelector('strong').textContent==='Map regression selection')`));
  assert.equal(requests.filter(request=>request.body?.action==='CREATE').length,1,'Retry must not duplicate the created draft');
  const created=requests.find(request=>request.body?.action==='CREATE').body;
  const writes=requests.filter(request=>request.body?.action==='REPLACE_CELLS');
  assert.equal(writes.length,2);assert.equal(writes[1].body.selectionId,created.selectionId);
  assert.deepEqual(writes[0].body,writes[1].body,'Cell-save retry must replay the exact command');
  await record('active-map-editing-wins-and-two-step-save-retries-without-duplicate-draft',true);
  await rowButton('Map regression selection','Edit cells');
  await eventually(()=>requests.some(request=>request.path==='/api/v2/rockdev/scanning/selection-cells'));
  await eventually(()=>evaluate("document.querySelector('.manual-scanning-selections [role=status]')?.textContent.includes('1 cells selected')"));
  await named('Discard changes','.manual-scanning-selections button');
  await rowButton('Map regression selection','Review');
  await named('Queue scan','.manual-scanning-selections button');
  await eventually(()=>evaluate("document.querySelector('.manual-scanning-selections').innerText.includes('Draft saved; not queued')"));
  await named('Retry queue','.manual-scanning-selections button');
  await eventually(()=>evaluate(`[...document.querySelectorAll('${rows}')].some(row=>row.querySelector('strong')?.textContent==='Map regression selection'&&row.textContent.includes('Queued'))`));
  const queueWrites=requests.filter(request=>request.body?.action==='QUEUE');
  assert.equal(queueWrites.length,2);assert.deepEqual(queueWrites[0].body,queueWrites[1].body,'Queue retry must replay the exact command');
  await rowButton('Map regression selection','Pause');
  await eventually(()=>evaluate(`[...document.querySelectorAll('${rows}')].some(row=>row.querySelector('strong')?.textContent==='Map regression selection'&&row.textContent.includes('Paused'))`));
  await rowButton('Map regression selection','Resume');
  await rowButton('Map regression selection','Cancel scan');
  await named('Cancel scan','[data-ui=modal] button');
  await eventually(async()=> !(await rowNames()).includes('Map regression selection'));
  await reload();assert(!(await rowNames()).includes('Map regression selection'));
  await disclosure('History (2)');
  await eventually(()=>evaluate("[...document.querySelectorAll('.manual-scanning-selections > details[open]')].some(e=>e.innerText.includes('Map regression selection'))"));
  await disclosure('History (2)');
  await record('current-selection-edit-queue-pause-resume-and-cancel-retain-history',true);

  const openGroup=async key=>{
    if(!await evaluate("document.querySelector('.rockdev-map-legend').open"))await click('.rockdev-map-legend > summary');
    await eventually(()=>evaluate(`!!document.querySelector('[data-map-control-section=${key}]')`));
    if(!await evaluate(`document.querySelector('[data-map-control-section="${key}"]').open`))await click(`[data-map-control-section="${key}"] > summary`);
  };
  await named('List','[data-explorer-toolbar] .rockexplorer-views-nav button');
  await named('Filters','.rockexplorer-toolbar button');await eventually(()=>evaluate("!!document.querySelector('[data-ui=drawer][data-open] .results-filters')"));
  const filterLocations=await evaluate(`(()=>{const bar=document.querySelector('.rockexplorer-toolbar'),filters=document.querySelector('[data-ui=drawer][data-open] .results-filters');return {
    toolbar:bar.innerText,archived:!!filters.querySelector('[aria-label="Archived records"]'),busted:!!filters.querySelector('[aria-label="Show busted search areas"]'),
    characteristics:!!filters.querySelector('.characteristic-filter-list--inline'),legend:!!document.querySelector('.rockdev-map-legend [aria-label="Show busted search areas"]')};})()`);
  assert(!/Archived|Show busted|Characteristics/.test(filterLocations.toolbar));assert(filterLocations.archived&&!filterLocations.busted&&filterLocations.characteristics&&!filterLocations.legend);
  await named('Active and archived','[data-ui=drawer][data-open] .results-filters [role=radio]');
  await eventually(()=>requests.some(r=>new URLSearchParams(r.query).get('archive')==='ALL'));
  await named('Active','[data-ui=drawer][data-open] .results-filters [role=radio]');
  await click('.characteristic-filter-list--inline [data-ui=checkbox]');
  await eventually(()=>evaluate("document.querySelector('.applied-filter-chips')?.textContent.includes('1 characteristic filters')"));
  await eventually(()=>requests.some(r=>JSON.parse(new URLSearchParams(r.query).get('characteristicFilters')??'[]').length>0));
  await named('Clear characteristics');
  await click('[data-ui=drawer][data-open] [data-ui=drawer-close] button');await eventually(()=>evaluate("!document.querySelector('[data-ui=drawer][data-open]')"));
  assert(await evaluate("(()=>{const e=document.querySelector('.rockdev-map-legend');return e.scrollWidth<=e.clientWidth+1;})()"));
  await named('Map','[data-explorer-toolbar] .rockexplorer-views-nav button');
  await eventually(()=>evaluate('!!window.workspaceDiscoveryFixture.map?.loaded()'));
  // Busted areas are controlled by the search-area legend, separately from development stages.
  await click('.rockdev-map-key > summary');
  await click('[aria-label="Show busted search areas"]');
  await eventually(()=>requests.some(r=>new URLSearchParams(r.query).get('includeBusted')==='true'));
  await click('[aria-label="Show busted search areas"]');
  await click('.rockdev-map-key > summary');
  await record('filters-and-search-area-legend-remain-functional',true);
  await openGroup('environment');
  await click('[aria-label="Show LNEG · Cartas geológicas 1:50 000"]');
  await eventually(()=>evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,id='rockdev-raster-lneg-geological-sheets';return m.getLayer(id)?m.queryRenderedFeatures({layers:[id]}).length:0;})()>0"));
  await click('.raster-layer-row:has(.geology-rock-toggles) [data-ui=collapse-header]');
  await click('.rockdev-map-legend > summary');await delay(500);
  const camera=await evaluate("JSON.stringify([window.workspaceDiscoveryFixture.map.getCenter(),window.workspaceDiscoveryFixture.map.getZoom()])");
  const canvasShot=async()=>{const clip=await evaluate("(()=>{const r=window.workspaceDiscoveryFixture.map.getCanvas().getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()");
    return Buffer.from((await cdp('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false})).data,'base64');};
  await click('.rockdev-map-legend > summary');await named('None','.rock-type-filters button');
  await eventually(()=>evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,id='rockdev-raster-lneg-geological-sheets';return m.getLayer(id)?m.queryRenderedFeatures({layers:[id]}).length:0;})()===0"));
  await click('.rockdev-map-legend > summary');await delay(1200);const blank=await canvasShot();
  const b=await sharp(blank).removeAlpha().raw().toBuffer();let colored,changed=0;
  await click('.rockdev-map-legend > summary');await named('All','.rock-type-filters button');
  await click('.rockdev-map-legend > summary');
  // Source-loaded can describe the previous transparent tile while the geology
  // worker is still recoloring. Wait for actual pixels, not a fixed 500 ms delay.
  await eventually(async()=>{colored=await canvasShot();const a=await sharp(colored).removeAlpha().raw().toBuffer();assert.equal(a.length,b.length);
    changed=0;for(let i=0;i<a.length;i+=3)if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>48)changed++;
    return changed>10000;},30000);
  assert(changed>10000,'Rock-type selection did not change actual map pixels');
  assert.equal(await evaluate("JSON.stringify([window.workspaceDiscoveryFixture.map.getCenter(),window.workspaceDiscoveryFixture.map.getZoom()])"),camera);
  assert(requests.some(r=>r.path.startsWith('/api/v4/rockdev/map-layer-tiles/lneg-geological-sheets/')&&r.path.endsWith('.mvt')));
  assert.equal(requests.some(r=>r.path.includes('/geology/rock-types/tiles/')),false,'Current map shading must use the published geological map units');
  await writeFile(join(runtime,'rock-types-colored.png'),colored);await writeFile(join(runtime,'rock-types-none.png'),blank);
  await record('rock-types-render-with-offline-feature-'+offlineFieldEnabled,false,{changedPixels:changed});
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await delay(500);
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  await hidePanel();
  await click('.workspace-mobile-menu-toggle');await delay(300);
  await click(`#workspace-menu [data-destination="${offlineFieldEnabled?'offline':'discovery'}"]`);await eventually(async()=>!await hidden());
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  await record('mobile-chrome-reopens-panel-without-overflow',true);
}

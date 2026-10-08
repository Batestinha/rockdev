import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {regressionId} from './workspace-ui-regression-fixtures.mjs';

/** Exercise the actual Workspace, MapLibre, geology worker and input handlers. */
export async function runWorkspaceUiRegressionChecks({cdp,evaluate,click:clickControl,record,eventually,delay,requests,offlineFieldEnabled,runtime}){
  const click=async selector=>{
    await eventually(()=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0;})()`));
    await clickControl(selector);
  };
  const named=async(label,scope='button')=>{
    await evaluate(`(()=>{document.querySelector('[data-ui-regression-target]')?.removeAttribute('data-ui-regression-target');
      const e=[...document.querySelectorAll(${JSON.stringify(scope)})].find(e=>e.textContent.trim()===${JSON.stringify(label)}&&e.getClientRects().length&&!e.disabled);
      if(!e)throw Error('Missing control: '+${JSON.stringify(label)});e.dataset.uiRegressionTarget='true';})()`);
    await click('[data-ui-regression-target]');
  };
  const hidden=()=>evaluate("document.querySelector('#workspace-context').hidden");
  const launch=label=>named(label,'.workspace-view-tabs .workspace-panel-launcher button');
  const reload=async()=>{const before=await evaluate('performance.timeOrigin');await cdp('Page.reload',{ignoreCache:true});
    await eventually(()=>evaluate(`performance.timeOrigin!==${before}&&document.querySelectorAll('.scanning-ordered-queue>.scanning-queue-row').length>=4`));};
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
  await launch('Discovery');
  await eventually(()=>evaluate("document.querySelectorAll('.scanning-ordered-queue>.scanning-queue-row').length===4"));
  const chrome=await evaluate(`(()=>{const p=document.querySelector('#workspace-context'),nav=document.querySelector('.workspace-view-tabs .workspace-panel-launcher');return {
    labels:[...nav.querySelectorAll('button')].map(b=>b.textContent.trim()),heights:[...nav.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height),
    above:nav.getBoundingClientRect().bottom<p.getBoundingClientRect().top,embedded:p.querySelectorAll('.workspace-panel-launcher').length,
    toolbarHide:document.querySelectorAll('.rockdev-command-bar [aria-label="Hide side panel"]').length,panelHide:p.querySelectorAll('[aria-label="Hide side panel"]').length};})()`);
  assert.deepEqual(chrome.labels,offlineFieldEnabled?['Discovery','Administration','Offline & Sync']:['Discovery','Administration']);
  assert.equal(new Set(chrome.heights).size,1);assert(chrome.above);assert.equal(chrome.embedded,0);assert.equal(chrome.toolbarHide,0);assert.equal(chrome.panelHide,1);
  await record('section-actions-in-upper-chrome-and-hide-in-panel',true);
  for(const section of ['Administration',...(offlineFieldEnabled?['Offline & Sync']:[]),'Discovery']){
    await click('#workspace-context [aria-label="Hide side panel"]');await eventually(hidden);await launch(section);await eventually(async()=>!await hidden());
    const expected=section==='Administration'?'Provider accounts':section==='Discovery'?'Scanning plan':'Offline & Sync';
    await eventually(()=>evaluate(`document.querySelector('#workspace-context').innerText.includes(${JSON.stringify(expected)})`));
    assert.equal(await evaluate(`document.querySelector('.workspace-view-tabs [aria-pressed="true"]')?.textContent.trim()`),section);
  }
  await record('chrome-actions-reopen-correct-panel-content',true);
  assert.equal(await evaluate("document.querySelectorAll('.priority-rules input[aria-label=\"Stage name\"]').length"),0);
  assert(await evaluate("document.querySelector('.priority-rules').getBoundingClientRect().height<800"));
  await record('compact-plan-does-not-mount-collapsed-editors');
  const batch='#scanning-manual-'+regressionId(42),stage='#scanning-stage-'+regressionId(1);
  await click(batch+' button[aria-label$=" down"]');
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(batch)}).getBoundingClientRect().top>document.querySelector(${JSON.stringify(stage)}).getBoundingClientRect().top`));
  assert.equal(requests.filter(r=>r.body?.action==='REORDER').at(-1).body.order.find(b=>b.manualRequestId===regressionId(42)).afterStageId,regressionId(1));
  await reload();
  assert(await evaluate(`document.querySelector(${JSON.stringify(batch)}).getBoundingClientRect().top>document.querySelector(${JSON.stringify(stage)}).getBoundingClientRect().top`));
  await record('manual-batch-order-saves-and-survives-reload',true);
  await named('Recent manual selections (1)','.priority-rules summary');
  await eventually(()=>evaluate(`document.querySelector('#scanning-manual-${regressionId(43)}')?.innerText.includes('0 scanned · 12 unavailable')`));
  await named('Recent manual selections (1)','.priority-rules summary');
  await record('unavailable-manual-cells-are-not-reported-as-scanned');
  await named('Select priority cells');
  const point=await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project([-9.0908,38.4405]),r=m.getCanvas().getBoundingClientRect();return{x:r.left+p.x,y:r.top+p.y};})()");
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Position in scan plan\"]')"));
  assert(await evaluate("document.querySelector('.priority-rules').innerText.includes('Confirm with Prioritise above')"));
  await eventually(()=>evaluate("[...document.querySelectorAll('.discovery-scan-controls button')].some(b=>b.textContent.startsWith('Prioritise ')&&!b.disabled)"));
  await evaluate("[...document.querySelectorAll('.discovery-scan-controls button')].find(b=>b.textContent.startsWith('Prioritise ')).click()");
  // The ordinary status poll is 15 seconds: creation must refresh the plan now.
  await eventually(()=>evaluate("document.querySelectorAll('.scanning-ordered-queue>.scanning-queue-row').length===5"),3000);
  const submitted=requests.filter(r=>r.path==='/api/v1/rockdev/scanning-plan/manual'&&r.body&&!r.body.action).at(-1);
  assert(submitted);assert(submitted.body.cells.length>0);
  assert(await evaluate(`!!document.querySelector('#scanning-manual-${submitted.body.requestId} button[aria-label$=" down"]')`));
  await record('new-map-selection-appears-immediately-as-reorderable-batch',true);

  const added='#scanning-manual-'+submitted.body.requestId;
  await click(added+' .scanning-row-title');await named('Edit cells',added+' button');
  await eventually(()=>evaluate("document.querySelector('.discovery-scan-controls').innerText.includes('Editing manual selection')"));
  const grid=JSON.parse(await readFile(new URL('./workspace-scan-grid-fixtures.json',import.meta.url),'utf8'));
  const selected=submitted.body.cells,neighbor=grid.find(c=>c.size===512&&c.i===selected[0].x+1&&c.j===selected[0].y);assert(neighbor);
  await evaluate(`void window.workspaceDiscoveryFixture.map.jumpTo({center:${JSON.stringify(neighbor.center)}})`);await delay(250);
  const nextPoint=await evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project(${JSON.stringify(neighbor.center)}),r=m.getCanvas().getBoundingClientRect();return{x:r.left+p.x,y:r.top+p.y};})()`);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...nextPoint,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...nextPoint,button:'left',clickCount:1});
  await eventually(()=>evaluate(`document.querySelector('.discovery-scan-controls').innerText.includes('${selected.length+1} selected')`));
  await eventually(()=>evaluate("[...document.querySelectorAll('.discovery-scan-controls button')].some(b=>b.textContent==='Save selection changes'&&!b.disabled)"));
  await named('Save selection changes');
  await eventually(()=>evaluate("document.querySelector('.discovery-scan-controls').innerText.includes('Your draft is retained.')"));
  const rejected=requests.filter(r=>r.body?.action==='EDIT').at(-1);assert(rejected.body.cells.some(c=>c.x===neighbor.i&&c.y===neighbor.j));
  assert(selected.every(c=>rejected.body.cells.some(next=>c.x===next.x&&c.y===next.y)));
  await named('Refresh edit');await eventually(()=>evaluate("!document.querySelector('.discovery-scan-controls').innerText.includes('Your draft is retained.')"));
  await named('Save selection changes');
  await eventually(()=>evaluate("!document.querySelector('.discovery-scan-controls').innerText.includes('Editing manual selection')"));
  const edited=requests.filter(r=>r.body?.action==='EDIT').at(-1);assert.deepEqual(edited.body.cells,rejected.body.cells);
  assert.equal(edited.body.manualRequestId,submitted.body.requestId);assert(edited.body.expectedGeneration>rejected.body.expectedGeneration);
  const replacement='#scanning-manual-'+edited.body.requestId;await reload();
  assert(await evaluate(`!!document.querySelector('.scanning-ordered-queue ${replacement}')&&!document.querySelector('.scanning-ordered-queue ${added}')`));
  await record('manual-cell-edit-retains-draft-on-conflict-and-persists-replacement',true);
  await click(replacement+' .scanning-row-title');await named('Remove selection',replacement+' button');
  await named('Cancel','.ant-popconfirm button');assert.equal(requests.filter(r=>r.body?.action==='REMOVE').length,0);
  await named('Remove selection',replacement+' button');await named('Remove selection','.ant-popconfirm button');
  await eventually(()=>evaluate(`!document.querySelector('.scanning-ordered-queue ${replacement}')`));await reload();
  assert.equal(requests.filter(r=>r.body?.action==='REMOVE').at(-1).body.manualRequestId,edited.body.requestId);
  await evaluate("document.querySelector('.priority-rules details').open=true");
  await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(replacement)})?.innerText.includes('Removed')`));
  await record('manual-remove-requires-confirmation-and-keeps-history-after-reload',true);
  await evaluate("document.querySelector('.priority-rules details').open=false");

  await click('.rockdev-map-legend > summary');
  await click('.legend-feature-filters > summary');
  const filterLocations=await evaluate(`(()=>{const bar=document.querySelector('.rockdev-command-bar'),filters=document.querySelector('.legend-feature-filters');return {
    toolbar:bar.innerText,archived:[...filters.querySelectorAll('label')].some(e=>e.textContent.trim()==='Archived'),busted:!!filters.querySelector('[aria-label="Show Busted"]'),
    characteristics:!!filters.querySelector('.legend-characteristic-filters')};})()`);
  assert(!/Archived|Show busted|Characteristics/.test(filterLocations.toolbar));assert(filterLocations.archived&&filterLocations.busted&&filterLocations.characteristics);
  await named('Archived','.legend-feature-filters label');
  await eventually(()=>requests.some(r=>new URLSearchParams(r.query).get('includeArchived')==='true'));
  await named('Archived','.legend-feature-filters label');
  await click('[aria-label="Show Busted"]');
  await eventually(()=>requests.some(r=>new URLSearchParams(r.query).get('includeBusted')==='true'));
  await click('[aria-label="Show Busted"]');
  await click('.legend-characteristic-filters > summary');
  await click('.characteristic-filter-list--inline input[type="checkbox"]');
  await eventually(()=>evaluate("document.querySelector('.legend-characteristic-filters>summary').textContent.includes('(1)')"));
  await eventually(()=>requests.some(r=>JSON.parse(new URLSearchParams(r.query).get('characteristicFilters')??'[]').length>0));
  await named('Clear characteristics');
  assert(await evaluate("(()=>{const e=document.querySelector('.rockdev-map-legend');return e.scrollWidth<=e.clientWidth+1;})()"));
  await record('map-filters-live-in-legend-and-remain-functional',true);
  await click('.legend-feature-filters > summary');
  await click('[aria-label="Show Rock types"]');
  await eventually(()=>evaluate("document.querySelector('.rock-type-layer-status')?.textContent.includes('Layer on')&&window.workspaceDiscoveryFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types')"));
  await click('.rockdev-map-legend > summary');await delay(500);
  const camera=await evaluate("JSON.stringify([window.workspaceDiscoveryFixture.map.getCenter(),window.workspaceDiscoveryFixture.map.getZoom()])");
  const canvasShot=async()=>{const clip=await evaluate("(()=>{const r=window.workspaceDiscoveryFixture.map.getCanvas().getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()");
    return Buffer.from((await cdp('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false})).data,'base64');};
  await click('.rockdev-map-legend > summary');await named('None','.rock-type-filters button');
  await eventually(()=>evaluate("document.querySelector('.rock-type-layer-status')?.textContent.includes('No shading')"));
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
  assert(requests.some(r=>r.path.includes('/geology/rock-types/tiles/')));
  await writeFile(join(runtime,'rock-types-colored.png'),colored);await writeFile(join(runtime,'rock-types-none.png'),blank);
  await record('rock-types-render-with-offline-feature-'+offlineFieldEnabled,false,{changedPixels:changed});
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await delay(500);
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  await click('#workspace-context [aria-label="Hide side panel"]');await click('.app-shell-account-trigger');
  await named(offlineFieldEnabled?'Offline & Sync':'Discovery','.workspace-mobile-account-actions button');await eventually(async()=>!await hidden());
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  await record('mobile-chrome-reopens-panel-without-overflow',true);
}

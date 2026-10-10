import assert from 'node:assert/strict';

export async function runMapPresentationChecks({cdp,evaluate,click,record,eventually}){
  const stateKey='rockdev-map-underlays-v3',appearanceKey='rockdev-map-presentation-v1';
  const map='window.workspaceDiscoveryFixture.map';
  const states=()=>evaluate(`JSON.parse(localStorage.getItem('${stateKey}'))`);
  const appearance=()=>evaluate(`JSON.parse(localStorage.getItem('${appearanceKey}'))`);
  const named=async(text,selector='button')=>{
    await evaluate(`(()=>{document.querySelector('[data-presentation-action]')?.removeAttribute('data-presentation-action');
      const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getClientRects().length&&!e.disabled);
      if(!e)throw Error('Missing presentation action: '+${JSON.stringify(text)});e.dataset.presentationAction='true';})()`);
    await click('[data-presentation-action]');
  };
  const open=async()=>{
    if(!await evaluate("document.querySelector('.rockdev-map-legend').open"))await click('.rockdev-map-legend > summary');
    if(!await evaluate("document.querySelector('[data-map-control-section=underlays]').open"))await click('[data-map-control-section=underlays] > summary');
  };
  const reload=async()=>{
    const before=await evaluate('performance.timeOrigin');await cdp('Page.reload',{ignoreCache:true});
    await eventually(()=>evaluate(`performance.timeOrigin!==${before}&&!!${map}?.getLayer('rockdev-places')&&document.querySelectorAll('.raster-layer-group .map-tool-toggle [role=switch]').length===3`));
    await open();
  };
  await eventually(()=>evaluate(`!!${map}?.getLayer('rockdev-places')&&document.querySelectorAll('.raster-layer-group .map-tool-toggle [role=switch]').length===3`));
  await open();
  const labels=await evaluate("[...document.querySelectorAll('.legend-control-section .ant-segmented-item-label')].map(e=>({label:e.textContent,clipped:e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1,ellipsis:getComputedStyle(e).textOverflow==='ellipsis'}))");
  assert(labels.length>=2&&labels.every(label=>!label.clipped&&!label.ellipsis),'Basemap labels must remain readable at the restored 236px width');
  assert.deepEqual(await states(),[
    {id:'lneg-rock-types',visible:false,opacity:.65},{id:'lneg-geological-sheets',visible:false,opacity:.65},{id:'ortofotos',visible:true,opacity:1},
  ]);
  assert.equal((await appearance()).twoD.basemap,'TOPOGRAPHIC');
  const switches=await evaluate("[...document.querySelectorAll('.raster-layer-group .map-tool-toggle [role=switch]')].map(e=>({name:e.getAttribute('aria-label'),on:e.getAttribute('aria-checked')}))");
  assert.deepEqual(switches,[{name:'Show Rock types',on:'false'},{name:'Show LNEG · Cartas geológicas 1:50 000',on:'false'},{name:'Show Orthophotos',on:'true'}]);
  assert.equal(await evaluate("document.querySelectorAll('[aria-label=\"Show Downloaded imagery\"],[aria-label=\"Show DGT orthophotos\"]').length"),0);
  await record('presentation-defaults-topographic-and-exactly-three-ordered-underlays',true);

  await evaluate(`window.__presentationNative=${map};undefined`);
  const camera=await evaluate(`JSON.stringify([${map}.getCenter().toArray(),${map}.getZoom(),${map}.getBearing()])`);
  await named('Plain','.legend-control-section .ant-segmented-item');
  await eventually(async()=> (await appearance()).twoD.basemap==='PLAIN');
  assert(await evaluate(`${map}===window.__presentationNative`),'Changing basemap must retain the map');
  assert.equal(await evaluate(`JSON.stringify([${map}.getCenter().toArray(),${map}.getZoom(),${map}.getBearing()])`),camera);
  await reload();assert.equal((await appearance()).twoD.basemap,'PLAIN');
  await named('Topographic','.legend-control-section .ant-segmented-item');
  await eventually(async()=> (await appearance()).twoD.basemap==='TOPOGRAPHIC');
  await record('basemap-switch-preserves-native-map-and-camera-and-saves-preference',true);

  await click('[aria-label="Move Orthophotos up"]');await click('[aria-label="Move Orthophotos up"]');
  await eventually(async()=> (await states())[0].id==='ortofotos');
  await evaluate("document.querySelector('[role=slider][aria-label=\"Orthophotos opacity\"]').focus()");
  for(let i=0;i<10;i++)for(const type of ['keyDown','keyUp'])
    await cdp('Input.dispatchKeyEvent',{type,key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
  await eventually(async()=> (await states())[0].opacity===.9);
  await reload();assert.deepEqual((await states()).map(state=>state.id),['ortofotos','lneg-rock-types','lneg-geological-sheets']);
  assert.equal((await states())[0].opacity,.9);
  await click('[aria-label="Show Orthophotos"]');
  await eventually(()=>evaluate("document.querySelector('[data-map-control-section=underlays] > summary').textContent.includes('None')"));
  await record('underlay-reorder-opacity-and-collapsed-summary-persist',true);

  const legacy=JSON.stringify([{id:'lneg-geological-sheets',visible:true,opacity:.4},{id:'ortofotos',visible:false,opacity:.2},
    {id:'discovery-imagery',visible:true,opacity:.72},{id:'lneg-rock-types',visible:false,opacity:.6}]);
  await evaluate(`localStorage.removeItem('${stateKey}');localStorage.setItem('rockdev-map-layers-v2',${JSON.stringify(legacy)});undefined`);
  await reload();
  assert.deepEqual(await states(),[{id:'lneg-geological-sheets',visible:true,opacity:.4},{id:'ortofotos',visible:true,opacity:.72},{id:'lneg-rock-types',visible:false,opacity:.6}]);
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('${stateKey}:legacy-backup'))`),{key:'rockdev-map-layers-v2',raw:legacy});
  await click('[aria-label="Show Orthophotos"]');
  assert.equal(await evaluate("localStorage.getItem('rockdev-map-layers-v2')"),legacy,'New preferences must not overwrite rollback-owned state');
  await reload();assert.equal((await states()).find(state=>state.id==='ortofotos').visible,false);
  await record('legacy-local-and-DGT-imagery-migrate-once-with-order-opacity-and-rollback-preserved',true);
}

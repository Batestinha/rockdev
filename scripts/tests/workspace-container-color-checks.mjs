import assert from 'node:assert/strict';
export async function runContainerColorChecks({cdp,evaluate,click,record,eventually,requests,externalUpdate}){
  const map='window.workspaceDiscoveryFixture.map',root='.container-colors';
  if(await evaluate("document.querySelector('#workspace-menu')?.dataset.open==='true'"))await click('.workspace-menu-close');
  const fill=async(kind,value)=>evaluate(`(()=>{const input=document.querySelector(${JSON.stringify('[aria-label="'+kind+' overlay hex color"]')});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const button=async label=>{
    await evaluate(`(()=>{document.querySelector('[data-color-action]')?.removeAttribute('data-color-action');
      const button=[...document.querySelectorAll('${root} button')].find(b=>b.textContent===${JSON.stringify(label)});if(!button)throw Error('Missing color button');button.dataset.colorAction='true';})()`);
    await click('[data-color-action]');
  };
  const swatches=()=>evaluate(`Object.fromEntries([...document.querySelectorAll('[data-container-boundary]')].map(e=>[e.dataset.containerBoundary,e.style.borderColor]))`);
  const disabled=()=>evaluate(`!![...document.querySelectorAll('${root} button')].find(b=>b.textContent==='Save container colors')?.disabled`);
  // The role check preceding this one exercises Browse. Bring the real map
  // back before recording its identity/camera or testing a palette change.
  await evaluate("[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(button=>button.textContent==='Map').click()");
  await evaluate("[...document.querySelectorAll('.workspace-account-actions button')].find(button=>button.textContent==='Administration').click()");
  await eventually(()=>evaluate("!!document.querySelector('.workspace-administration:not([hidden])')?.getClientRects().length"));
  await evaluate("[...document.querySelectorAll('.workflow-admin-navigation button')].find(button=>button.textContent==='Shared appearance').click()");
  await eventually(()=>evaluate(`!!${map}?.getCanvas().isConnected&&${map}.isStyleLoaded()&&!${map}.isMoving()`));
  await eventually(()=>evaluate(`!!document.querySelector('[aria-label="Sector overlay hex color"]')&&!document.querySelector('[aria-label="Sector overlay hex color"]').disabled`));
  await evaluate(`window.colorTestMap=${map};window.colorTestCamera=JSON.stringify([${map}.getCenter(),${map}.getZoom(),${map}.getBearing(),${map}.getPitch()]);`);
  const original=await swatches(),custom={REGION:'#6020A0',AREA:'#0088FF',SECTOR:'#12AB34'};
  await fill('Region','#6020a0');await fill('Area','#0088ff');await fill('Sector','#12ab34');
  await eventually(async()=>!await disabled());assert.deepEqual(await swatches(),original,'Unsaved drafts do not change the shared palette');
  await button('Save container colors');
  await eventually(()=>evaluate(`document.querySelector('${root}').textContent.includes('Container colors saved for everyone.')`));
  assert.deepEqual(requests.filter(r=>r.path==='/api/v1/rockdev/map-appearance'&&r.body).at(-1).body.containerColors,custom);
  assert.deepEqual(await swatches(),{REGION:'rgb(96, 32, 160)',AREA:'rgb(0, 136, 255)',SECTOR:'rgb(18, 171, 52)'});
  assert(await evaluate(`window.colorTestMap===${map}&&window.colorTestCamera===JSON.stringify([${map}.getCenter(),${map}.getZoom(),${map}.getBearing(),${map}.getPitch()])`));
  await record('shared-container-colors-save-all-levels-without-map-remount-or-camera-change',true);
  const writes=requests.filter(r=>r.path==='/api/v1/rockdev/map-appearance'&&r.body).length;
  await fill('Sector','#zzzzzz');await eventually(disabled);
  assert.equal(requests.filter(r=>r.path==='/api/v1/rockdev/map-appearance'&&r.body).length,writes);
  await fill('Sector','#123456');externalUpdate({...custom,REGION:'#987654'});
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await eventually(()=>evaluate(`document.querySelector('${root}').textContent.includes('Container colors changed elsewhere.')`));
  assert(await disabled());assert.equal(await evaluate("document.querySelector('[aria-label=\"Sector overlay hex color\"]').value"),'#123456');
  await button('Reload colors');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Region overlay hex color\"]').value==='#987654'"));
  await record('invalid-colors-blocked-and-concurrent-admin-drafts-not-overwritten',true);
  // Remove the optional local cache: a fresh document must obtain the shared
  // palette from the server, not masquerade as a browser-only preference.
  const timeOrigin=await evaluate('performance.timeOrigin');
  await evaluate("localStorage.removeItem('rockdev.shared-map-appearance.v1')");await cdp('Page.reload',{ignoreCache:true});
  await eventually(()=>evaluate(`performance.timeOrigin!==${timeOrigin}&&document.readyState==='complete'&&document.querySelector('[data-container-boundary="REGION"]')?.style.borderColor==='rgb(152, 118, 84)'`));
  await evaluate("[...document.querySelectorAll('.workspace-account-actions button')].find(b=>b.textContent==='Administration').click()");
  await eventually(()=>evaluate("!!document.querySelector('.workflow-admin-navigation')?.getClientRects().length"));
  await evaluate("[...document.querySelectorAll('.workflow-admin-navigation button')].find(e=>e.textContent==='Shared appearance').click()");
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Region overlay hex color\"]')?.value==='#987654'"));
  await record('shared-palette-survives-a-fresh-session-without-local-cache',true);
  await button('Reset defaults');await eventually(async()=>!await disabled());
  assert.equal((await swatches()).REGION,'rgb(152, 118, 84)','Reset is a draft until saved');
  await button('Save container colors');await eventually(async()=>JSON.stringify(await swatches())===JSON.stringify(original));
  await record('reset-defaults-is-explicit-and-restores-all-shared-colors',true);
}

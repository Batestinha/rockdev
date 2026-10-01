// Real Workspace and touch input at phone dimensions; synthetic API boundary only.
import assert from 'node:assert/strict';

export async function runPhoneWorkspaceChecks({cdp,evaluate,click,record,eventually,delay,fixtureRole,phoneSector,tapPoint}){
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
  const survey=process.env.ROCKDEV_PHONE_SURVEY==='true';
  for(const [width,height] of [[320,568],[360,640],[390,844],[430,932],[568,320],[844,390],[390,450]]){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await evaluate('window.scrollTo(0,0)');await delay(500);
    const bounds=await evaluate(`(()=>{const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom};};
      const map=box('.site-map'),panel=box('#workspace-context');return {viewport:[innerWidth,innerHeight],pageWidth:document.documentElement.scrollWidth,
        pageHeight:document.documentElement.scrollHeight,header:box('.ant-layout-header'),title:box('.ant-layout-header h3'),map,panel,
        visibleMapHeight:Math.max(0,Math.min(map.bottom,panel.y)-Math.max(0,map.y)),
        handle:box('.mobile-panel-resize-handle')};})()`);
    if(survey)console.log(JSON.stringify({phone:[width,height],bounds}));
    await record(`phone-${width}x${height}-${fixtureRole}`,true,bounds);
    if(survey)continue;
    assert(bounds.pageWidth<=width+1,'Phone page has horizontal overflow');
    assert(bounds.title.width>=100,'RockDev title is squeezed into multiple lines');
    assert(bounds.visibleMapHeight>=Math.min(160,height*.30),'Phone controls or panel cover the usable map');
    assert(bounds.handle.height>=40,'Panel drag handle shrank inside its flex container');
    assert(bounds.panel.bottom<=height+1,'Phone panel extends below viewport');
  }
  if(survey)return;
  await evaluate(`window.phoneInput=[];window.phoneClickCount=0;for(const type of ['pointerdown','pointerup','pointercancel','touchstart','touchend','mousedown','mouseup','click'])document.addEventListener(type,e=>{
    if(type==='click')window.phoneClickCount+=1;
    if(window.phoneInput.length<200){const row={type,x:e.clientX,y:e.clientY,tag:e.target.tagName,target:e.target?.closest('button,[role=separator]')?.outerHTML.slice(0,180)??e.target?.tagName};window.phoneInput.push(row);queueMicrotask(()=>row.prevented=e.defaultPrevented);}},true)`);
  const resize=async(width,height)=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await evaluate('window.scrollTo(0,0)');await delay(350);
  };
  const tap=async(selector)=>{
    const point=await eventually(()=>evaluate(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');if(!e||e.disabled)throw Error('Missing touch control: '+${JSON.stringify(selector)});
      e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const top=document.elementFromPoint(x,y);if(!e.contains(top))throw Error('Touch control is covered: '+${JSON.stringify(selector)}+' by '+top?.outerHTML.slice(0,300));return {x,y};})()`),5000);
    const clicksBefore=await evaluate('window.phoneClickCount');
    await tapPoint(point);await delay(350);
    // Chromium can suppress the first synthesized click after a raw CDP touch
    // gesture. Retry only when the browser emitted no click at all.
    if(await evaluate('window.phoneClickCount')===clicksBefore){await tapPoint(point);await delay(350);}
  };
  const named=async(text,tag='button')=>{
    await evaluate(`(()=>{document.querySelector('[data-phone-target]')?.removeAttribute('data-phone-target');
      const e=[...document.querySelectorAll(${JSON.stringify(tag)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getClientRects().length>0&&!e.disabled);
      if(!e)throw Error('Missing enabled touch target: '+${JSON.stringify(text)});e.dataset.phoneTarget='true';})()`);
    await tap('[data-phone-target]');
  };
  const fit=async(name)=>{
    const clipped=await evaluate(`(()=>{const rail=document.querySelector('#workspace-context'),outer=rail.getBoundingClientRect();
      return [...rail.querySelectorAll('button,input,textarea,.ant-select,.ant-card-head-title')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden')
        .map(e=>({label:e.getAttribute('aria-label')??e.textContent.trim().slice(0,80),left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right}))
        .filter(r=>r.left<outer.left-1||r.right>outer.right+1);})()`);
    assert.deepEqual(clipped,[],`${name} clips controls horizontally`);await record(name,true);
  };
  const modalFit=async(name)=>{
    const clipped=await evaluate(`(()=>{const modal=document.querySelector('.ant-modal-content');if(!modal)throw Error('No open dialog');
      return [...modal.querySelectorAll('button,input,textarea,.ant-select')].filter(e=>e.getClientRects().length)
        .map(e=>({label:e.getAttribute('aria-label')??e.textContent.trim().slice(0,80),left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right}))
        .filter(r=>r.left<0||r.right>innerWidth);})()`);
    assert.deepEqual(clipped,[],`${name} places dialog controls outside the viewport`);await record(name,true);
  };
  const gesture=async(from,to)=>{
    await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...from,id:1}]});
    for(let step=1;step<=8;step++){
      await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:from.x+(to.x-from.x)*step/8,y:from.y+(to.y-from.y)*step/8,id:1}]});await delay(25);
    }
    await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await delay(350);
  };
  const panelHeight=()=>evaluate("document.querySelector('#workspace-context').getBoundingClientRect().height");
  const handle=()=>evaluate("(()=>{const r=document.querySelector('.mobile-panel-resize-handle').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()");
  const fill=async(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing form field');
    Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});
    e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await resize(390,844);
  await tap('[aria-label="Hide side panel"]');await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await tap('[aria-label="Show side panel"]');await eventually(()=>evaluate("!document.querySelector('#workspace-context').hidden"));
  const mapHeight=await evaluate("document.querySelector('.site-map').getBoundingClientRect().height");
  const before=await panelHeight(),start=await handle();await gesture(start,{x:start.x,y:start.y-350});
  assert((await panelHeight())>before+300,'Touch drag did not expand the panel');
  assert.equal(await evaluate("document.querySelector('.site-map').getBoundingClientRect().height"),mapHeight,'Dragging the sheet rebuilt the map geometry');
  await record('phone-touch-expand-panel',true);
  const expanded=await panelHeight(),down=await handle();await gesture(down,{x:down.x,y:down.y+300});
  assert((await panelHeight())<expanded-250,'Touch drag did not shrink the panel');
  await record('phone-touch-shrink-reveals-map',true);
  await tap('[aria-label="Hide side panel"]');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  const center=await evaluate("window.workspaceDiscoveryFixture.map.getCenter().toArray()");
  await gesture({x:240,y:380},{x:150,y:420});
  assert.notDeepEqual(await evaluate("window.workspaceDiscoveryFixture.map.getCenter().toArray()"),center,'Trusted touch pan did not move map');
  await tap('.maplibregl-ctrl-zoom-in');await record('phone-touch-map-pan-and-zoom',true);
  await tap('[aria-label="Show side panel"]');
  await tap('.workspace-filter-toggle');await fit('phone-expanded-place-filters');
  await tap('[aria-label="Filter characteristics"]');
  await eventually(()=>evaluate("!!document.querySelector('.characteristic-filter-list')"));
  const popover=await evaluate("(()=>{const r=document.querySelector('.ant-popover').getBoundingClientRect();return {left:r.left,right:r.right};})()");
  assert(popover.left>=-1&&popover.right<=391,'Characteristic popover exceeds phone width');
  await record('phone-characteristic-popover',true);await tap('.workspace-filter-toggle');await tap('.workspace-filter-toggle');
  // A different button dismisses the portaled characteristic popover.
  await tap('.workspace-filter-toggle');
  const big=await handle();await gesture(big,{x:big.x,y:140});
  await named('Discovery');await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Scanning plan\"]')"));
  if(fixtureRole==='viewer')assert.equal(await evaluate("[...document.querySelectorAll('[aria-label=\"Scanning plan\"] button')].some(e=>e.textContent.trim()==='Add stage')"),false,'Viewer can modify scanning stages');
  await fit('phone-scanning-plan');
  const panelCanScroll=()=>evaluate("(()=>{const p=document.querySelector('#workspace-context');return p.scrollHeight>p.clientHeight;})()");
  if(!await panelCanScroll()){
    const expanded=await handle();await gesture(expanded,{x:expanded.x,y:300});
  }
  assert(await panelCanScroll(),'Phone panel could not be sized to exercise touch scrolling');
  const scrollBefore=await evaluate("document.querySelector('#workspace-context').scrollTop");
  await gesture({x:350,y:700},{x:350,y:350});
  assert(await evaluate(`document.querySelector('#workspace-context').scrollTop>${scrollBefore}`),'Phone panel did not scroll with touch');
  const sticky=await evaluate("(()=>{const r=document.querySelector('.mobile-panel-resize-handle').getBoundingClientRect(),p=document.querySelector('#workspace-context').getBoundingClientRect();return Math.abs(r.top-p.top)<2;})()");
  assert(sticky,'Scrolled panel lost its resize handle');await record('phone-touch-panel-scroll-and-sticky-handle',true);
  if(fixtureRole==='admin'){
    const rootOrder=()=>evaluate(`[...document.querySelectorAll('[aria-label="Scanning plan"] > article.priority-rule')]
      .map(e=>e.getAttribute('aria-label')??e.id)`);
    assert.equal((await rootOrder())[0],'Explicit manual selections','Manual selections do not start first by default');
    await tap('[aria-label="Move explicit manual selections down"]');
    assert.equal((await rootOrder())[1],'Explicit manual selections','Manual selections could not move between scanning stages');
    await tap('[aria-label="Move explicit manual selections up"]');
    assert.equal((await rootOrder())[0],'Explicit manual selections','Manual selections could not return to the default queue position');
    await named('Add group');await named('Add stage');await fit('phone-scanning-stage-and-group-controls');
  }
  const folded=await handle();await gesture(folded,{x:folded.x,y:650});
  await named('Browse','[role=tab]');await eventually(()=>evaluate("document.querySelector('.place-inventory')?.innerText.includes('Fixture boulder')"));
  await fit('phone-browse-and-context');
  await named('Map','[role=tab]');await eventually(()=>evaluate("!!document.querySelector('.site-map canvas')"));
  if(fixtureRole!=='viewer'){
    await named('Propose');await eventually(()=>evaluate("!!document.querySelector('.create-location-card')"));
    const editing=await handle();await gesture(editing,{x:editing.x,y:180});
    await fit('phone-place-proposal-form');
    await resize(390,450);await fit('phone-place-form-reduced-viewport');
    await resize(390,844);
    await fill('.create-location-card input[id$=name]','Phone UI photo fixture');
    await fill('.create-location-card input[id$=longitude]','-9.091');await fill('.create-location-card input[id$=latitude]','38.441');
    await evaluate(`(async()=>{const canvas=document.createElement('canvas');canvas.width=48;canvas.height=48;const ctx=canvas.getContext('2d');ctx.fillStyle='#938470';ctx.fillRect(0,0,48,48);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),files=new DataTransfer();
      for(const name of ['phone-first.png','phone-second.png'])files.items.add(new File([blob],name,{type:'image/png'}));
      const input=document.querySelector('.create-location-card input[aria-label="Choose boulder photos"]');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await eventually(()=>evaluate("document.querySelectorAll('.create-location-card .photo-upload-item').length===2"));
    await fit('phone-multiple-photo-selection');await named('Create');
    await eventually(()=>evaluate("document.querySelectorAll('.photo-card').length===2"));
    await eventually(()=>evaluate("document.body.innerText.includes('Fixture completion response lost')"));await named('Retry');
    await eventually(()=>evaluate("!document.querySelector('.photo-upload-item')"));
    for(const width of [320,390]){await resize(width,844);await fit(`phone-${width}-protected-photo-cards`);}
    await named('Add problem');await eventually(()=>evaluate("!!document.querySelector('.ant-modal input[id$=problemName]')"));
    await fill('.ant-modal input[id$=problemName]','Phone test problem');await fill('.ant-modal textarea[id$=description]','Phone form description');
    await resize(320,450);await modalFit('phone-320-problem-dialog-controls');
    await resize(390,450);await tap('.ant-modal input[id$=problemName]');await modalFit('phone-problem-dialog-with-reduced-viewport');
    await named('Save draft');await resize(390,844);
    await eventually(()=>evaluate("document.querySelector('.topo-problem-details')?.innerText.includes('Phone test problem')"));
    await fit('phone-saved-problem-details');await named('Back');
  }
  await evaluate(`window.workspaceDiscoveryFixture.openPhoneAccess(${JSON.stringify(phoneSector)})`);
  await eventually(()=>evaluate("document.body.innerText.includes('Complete authored approach')"));
  const accessHandle=await handle();await gesture(accessHandle,{x:accessHandle.x,y:100});
  for(const width of [320,390,430]){await resize(width,844);await fit(`phone-${width}-saved-access-and-approaches`);}
  await resize(390,844);
  await named('Add parking');await eventually(()=>evaluate("!!document.querySelector('.ant-modal input')"));
  await modalFit('phone-parking-map-dialog');
  await resize(390,450);await named('Cancel');await record('phone-parking-dialog-cancel-with-reduced-viewport',true);
  await resize(390,844);
  await named('Draw approach');await eventually(()=>evaluate("document.body.innerText.includes('Draw a complete Sector approach')"));
  await modalFit('phone-authored-approach-dialog');
  await tap('.ant-modal-close');
  await named('Back');
  await evaluate('window.workspaceDiscoveryFixture.openPhoneOffline()');
  await eventually(()=>evaluate("document.body.innerText.includes('Import file')"));
  for(const width of [320,390]){await resize(width,844);await fit(`phone-${width}-offline-and-map-download-controls`);}
  await named('Back');
  const finalHandle=await handle();await gesture(finalHandle,{x:finalHandle.x,y:730});
  await tap('.app-shell-utilities .ant-select');await named('Português','.ant-select-item-option');
  await eventually(()=>evaluate("document.documentElement.lang==='pt-PT'"));
  await resize(320,568);await tap('.workspace-filter-toggle');await fit('phone-320-portuguese-filters');
  await tap('[aria-label="Filtrar características"]');await delay(500);
  const translatedPopover=await evaluate("(()=>{const r=document.querySelector('.characteristic-filter-popover').getBoundingClientRect();return {left:r.left,right:r.right};})()");
  assert(translatedPopover.left>=-1&&translatedPopover.right<=321,'Portuguese characteristic filters exceed phone width');
  await record('phone-320-portuguese-characteristics',true);
}

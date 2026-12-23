// Real Workspace and touch input at phone dimensions; synthetic API boundary only.
import assert from 'node:assert/strict';

export async function runPhoneWorkspaceChecks({cdp,evaluate,click,record,eventually,delay,fixtureRole,phoneSector,offlineFieldEnabled,tapPoint}){
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
  const survey=process.env.ROCKDEV_PHONE_SURVEY==='true';
  for(const [width,height] of [[320,568],[360,640],[390,844],[430,932],[568,320],[844,390],[390,450]]){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await evaluate('window.scrollTo(0,0)');await delay(500);
    const bounds=await evaluate(`(()=>{const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom};};
      const map=box('.site-map'),panel=document.querySelector('#workspace-context'),header=box('[data-ui=layout-header]');return {viewport:[innerWidth,innerHeight],pageWidth:document.documentElement.scrollWidth,
        pageHeight:document.documentElement.scrollHeight,header,map,panelHidden:panel.hidden,
        visibleMapHeight:Math.max(0,Math.min(map.bottom,innerHeight)-Math.max(header.bottom,map.y)),
        touchTargets:[...document.querySelectorAll('.app-shell-header button')]
          .filter(e=>e.getClientRects().length).map(e=>({label:e.getAttribute('aria-label')??e.textContent.trim(),width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}))};})()`);
    if(survey)console.log(JSON.stringify({phone:[width,height],bounds}));
    await record(`phone-${width}x${height}-${fixtureRole}`,true,bounds);
    if(survey)continue;
    assert(bounds.pageWidth<=width+1,'Phone page has horizontal overflow');
    assert(bounds.header.height<=57,'Mobile app bar uses more than one compact row');
    assert(bounds.panelHidden,'Mobile sheet is not closed by default');
    assert(bounds.visibleMapHeight>=height*(height>500?.70:.45),'Compact chrome leaves too little usable map');
    assert(bounds.touchTargets.every(target=>target.width>=44&&target.height>=44),'Mobile app-bar touch target is too small');
  }
  if(survey)return;
  await evaluate(`window.phoneInput=[];window.phoneClickCount=0;for(const type of ['pointerdown','pointerup','pointercancel','touchstart','touchend','mousedown','mouseup','click'])document.addEventListener(type,e=>{
    if(type==='click'){window.phoneClickCount+=1;if(window.phoneTouchTarget?.contains(e.target))window.phoneTargetClickCount+=1;}
    if(window.phoneInput.length===200)window.phoneInput.shift();const row={type,x:e.clientX,y:e.clientY,tag:e.target.tagName,target:e.target?.closest('button,[role=separator]')?.outerHTML.slice(0,180)??e.target?.tagName};window.phoneInput.push(row);queueMicrotask(()=>row.prevented=e.defaultPrevented);},true)`);
  const resize=async(width,height)=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await evaluate('window.scrollTo(0,0)');await delay(350);
  };
  const tap=async(selector,resolveTarget)=>{
    const resolve=resolveTarget??`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).clipPath!=='inset(50%)')`;
    // Scrolling and a sheet resize can move the target after a synchronous
    // bounding-box read. Require resting, uncovered geometry before trusted
    // touch input; a click somewhere else must not count as a successful tap.
    const ready=()=>eventually(()=>evaluate(`(async()=>{const e=${resolve};if(!e||e.disabled||!e.getClientRects().length)throw Error('Missing touch control: '+${JSON.stringify(selector)});
      e.scrollIntoView({block:'center',behavior:'instant'});let last,stableSince=performance.now();const deadline=stableSince+5000;
      while(performance.now()<deadline){await new Promise(requestAnimationFrame);const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        if(!e.isConnected||e.disabled||!e.getClientRects().length)throw Error('Touch control changed: '+${JSON.stringify(selector)});
        const top=document.elementFromPoint(x,y),point={x,y};
        if(!last||Math.hypot(x-last.x,y-last.y)>.25||!e.contains(top))stableSince=performance.now();
        if(performance.now()-stableSince>=150){window.phoneTouchTarget=e;window.phoneTargetClickCount=0;return {...point,clicksBefore:window.phoneClickCount};}last=point;
      }throw Error('Touch control never settled uncovered: '+${JSON.stringify(selector)});})()`),12000);
    let point=await ready();
    await tapPoint(point);await delay(350);
    // Chromium can suppress the first synthesized click after a raw CDP touch
    // gesture. Retry only when the browser emitted no click at all.
    if(await evaluate('window.phoneClickCount')===point.clicksBefore){point=await ready();await tapPoint(point);await delay(350);}
    assert(await evaluate('window.phoneTargetClickCount>0'),'Trusted touch missed its intended control: '+selector);
  };
  const named=(text,tag='button')=>tap(text,`[...document.querySelectorAll(${JSON.stringify(tag)})].find(e=>(e.textContent.trim()===${JSON.stringify(text)}||${JSON.stringify(text)}==='Back'&&(['Back to map','Back to list','Previous object'].includes(e.textContent.trim())||e.textContent.trim().startsWith('Back to ')))&&e.getClientRects().length>0&&!e.disabled)`);
  // Destinations live in the drawer opened from the app bar's menu button.
  const destination=async key=>{await tap('.workspace-mobile-menu-toggle');await tap(`#workspace-menu [data-destination="${key}"]`);};
  // Home is place browsing: close whatever tool or mode is open. Modes close from the panel chrome, tool and selection panels from their X.
  const mapListSwitchVisible=()=>evaluate("(()=>{const e=document.querySelector('.explorer-mobile-navigation .rockexplorer-views-nav');return !!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';})()");
  const closeOpenPanel=()=>tap('open panel close',`(()=>{const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).clipPath!=='inset(50%)';
    return [...document.querySelectorAll('#workspace-context .workspace-mode-close')].find(visible)??[...document.querySelectorAll('.explorer-detail-panel:not([hidden]) .explorer-panel-heading-actions [aria-label="Close selection"]')].find(visible);})()`);
  const home=async()=>{
    for(let attempt=0;attempt<4;attempt++){if(await mapListSwitchVisible())return;await closeOpenPanel();}
    assert(await mapListSwitchVisible(),'Closing the open tool must return to place browsing');
  };
  const browsePlace=name=>tap(`Show on map: ${name}`,`(()=>{
    const row=[...document.querySelectorAll('.explorer-tree-row')].find(e=>e.querySelector(':scope > .rockexplorer-tree-heading .rockexplorer-record button[data-variant=link]')?.textContent.trim()===${JSON.stringify(name)});
    return [...(row?.querySelectorAll(':scope > div .explorer-row-actions button')??[])].find(e=>e.textContent.trim()==='Show on map');})()`);
  const fit=async(name,selector='#workspace-context')=>{
    assert(await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.hidden&&e.getBoundingClientRect().height>0;})()`),`${name} must exercise a visible surface`);
    const clipped=await evaluate(`(()=>{const rail=document.querySelector(${JSON.stringify(selector)}),outer=rail.getBoundingClientRect();
      return [...rail.querySelectorAll('button,input,textarea,[data-ui=select],[data-ui=card-title]')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).clipPath!=='inset(50%)')
        .map(e=>({label:e.getAttribute('aria-label')??e.textContent.trim().slice(0,80),left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right}))
        .filter(r=>r.left<outer.left-1||r.right>outer.right+1);})()`);
    assert.deepEqual(clipped,[],`${name} clips controls horizontally`);await record(name,true);
  };
  const modalFit=async(name)=>{
    const clipped=await evaluate(`(()=>{const modal=document.querySelector('[data-ui=modal]');if(!modal)throw Error('No open dialog');
      return [...modal.querySelectorAll('button,input,textarea,[data-ui=select]')].filter(e=>e.getClientRects().length)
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
  const settledSheet=async detent=>{
    // React's data attribute changes before the 220 ms height transition is
    // painted. Check the declared resting geometry before reading it or starting
    // another gesture; do not retry gestures or weaken the expected dimensions.
    await eventually(()=>evaluate(`(()=>{const panel=document.querySelector('#workspace-context');
      const expected=${JSON.stringify(detent)}==='near-full'?innerHeight-76:
        ${JSON.stringify(detent)}==='intermediate'?innerHeight/2:Math.min(152,Math.max(120,innerHeight*.17));
      return panel?.dataset.sheetDetent===${JSON.stringify(detent)}&&!panel.dataset.dragging&&
        Math.abs(panel.getBoundingClientRect().height-expected)<=2;})()`),3000);
  };
  const handle=()=>evaluate("(()=>{const r=document.querySelector('.explorer-panel-resize-handle').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()");
  const fill=async(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing form field');
    Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});
    e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await resize(390,844);
  // Language lives in Preferences (account area), not in the header.
  const switchLanguage=async(from,to)=>{
    await tap('[aria-label="Account and settings"]');
    await tap('Preferences',`[...document.querySelectorAll('.workspace-account-actions button')].find(e=>['Preferences','Preferências'].includes(e.textContent.trim())&&e.getClientRects().length)`);
    await tap(`.explorer-detail-panel:not([hidden]) [aria-label="${from==='pt'?'Idioma':'Language'}"]`);
    await named(to==='pt'?'Português':'English','[data-ui=select-option]');
    await eventually(()=>evaluate(`document.documentElement.lang===${JSON.stringify(to==='pt'?'pt-PT':'en')}`));
    if(await evaluate("document.querySelector('.app-shell-account-trigger')?.getAttribute('aria-expanded')==='true'"))
      await tap('[aria-label="Account and settings"]');
    await eventually(()=>evaluate("document.querySelector('.app-shell-account-trigger')?.getAttribute('aria-expanded')==='false'"));
    await tap('.explorer-detail-panel:not([hidden]) .explorer-panel-heading-actions > button:last-child');
    await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  };
  await switchLanguage('pt','en');
  assert(await evaluate("document.querySelector('#workspace-context').hidden"),'Sheet should start fully closed');
  const legendMapHeight=await evaluate("document.querySelector('.site-map').getBoundingClientRect().height");
  await tap('.rockdev-map-legend > summary');
  const mobileLegendPinned=await evaluate(`(()=>{const legend=document.querySelector('.rockdev-map-legend'),summary=legend.querySelector(':scope > summary');
    legend.scrollTop=legend.scrollHeight;const outer=legend.getBoundingClientRect(),heading=summary.getBoundingClientRect();
    return heading.bottom>outer.top&&heading.top<outer.bottom&&Math.abs(heading.top-outer.top)<=2;})()`);
  assert(mobileLegendPinned,'Map & layers summary did not remain pinned on a phone');
  await tap('.rockdev-map-legend > summary');
  assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').open"),false,'Pinned phone summary did not collapse the legend');
  assert.equal(await evaluate("document.querySelector('.site-map').getBoundingClientRect().height"),legendMapHeight,'Collapsing the phone legend changed map geometry');
  const mapHeight=await evaluate("document.querySelector('.site-map').getBoundingClientRect().height");
  await home();await named('List','.explorer-mobile-navigation .rockexplorer-views-nav button');
  await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Fixture boulder')"));
  await browsePlace('Fixture boulder');
  await settledSheet('intermediate');
  const intermediateHeight=await panelHeight();
  assert(Math.abs(intermediateHeight-422)<=2,'Map selection did not open at the 50% intermediate detent');
  await record('phone-map-selection-opens-intermediate',true);
  const downToPeek=await handle();await gesture(downToPeek,{x:downToPeek.x,y:downToPeek.y+260});
  await settledSheet('peek');
  const peekHeight=await panelHeight();
  assert(peekHeight>=120&&peekHeight<=153,'Sheet did not settle at the peek detent');
  assert(await evaluate("document.querySelector('.explorer-detail-panel--compact')!==null"),'Peek does not expose a glanceable card');
  assert.equal(await evaluate("[...document.querySelectorAll('#workspace-context button')].some(e=>e.textContent.trim()==='Details'&&e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).clipPath!=='inset(50%)')"),false,'Peek still exposes the Details button');
  await record('phone-sheet-peek-without-expand-button',true);
  const upToIntermediate=await handle();await gesture(upToIntermediate,{x:upToIntermediate.x,y:upToIntermediate.y-260});
  await settledSheet('intermediate');
  const start=await handle();await gesture(start,{x:start.x,y:start.y-350});
  await settledSheet('near-full');
  assert((await panelHeight())>680,'Touch drag did not snap to the near-full detent');
  assert(await evaluate("document.querySelector('#workspace-context').getBoundingClientRect().top>=document.querySelector('.app-shell-header').getBoundingClientRect().bottom"),'Expanded sheet must leave the workspace header usable');
  assert.equal(await evaluate("document.querySelector('.site-map').getBoundingClientRect().height"),mapHeight,'Dragging the sheet rebuilt the map geometry');
  await record('phone-sheet-snaps-near-full',true);
  const down=await handle();await gesture(down,{x:down.x,y:down.y+300});
  await settledSheet('intermediate');
  assert(Math.abs((await panelHeight())-intermediateHeight)<=2,'Sheet did not snap exactly back to intermediate');
  await record('phone-sheet-snaps-intermediate',true);
  const downAgain=await handle();await gesture(downAgain,{x:downAgain.x,y:downAgain.y+260});
  await settledSheet('peek');
  const dismiss=await handle();await gesture(dismiss,{x:dismiss.x,y:dismiss.y+240});
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  assert.equal(await evaluate("new URLSearchParams(location.search).has('place')"),false,'Dismissing the selection card kept the map selection');
  await record('phone-sheet-dismiss-clears-selection',true);
  const center=await evaluate("window.workspaceDiscoveryFixture.map.getCenter().toArray()");
  await gesture({x:240,y:380},{x:150,y:420});
  assert.notDeepEqual(await evaluate("window.workspaceDiscoveryFixture.map.getCenter().toArray()"),center,'Trusted touch pan did not move map');
  await tap('.maplibregl-ctrl-zoom-in');await record('phone-touch-map-pan-and-zoom',true);
  await tap('[aria-label="Open search"]');
  await named('Filters','.rockexplorer-toolbar button');await fit('phone-expanded-place-filters','.results-filters');await tap('[data-ui=drawer][data-open] [data-ui=drawer-close] button');
  await eventually(()=>evaluate("!document.querySelector('[data-ui=drawer][data-open]')"));
  await tap('[aria-label="Close search"]');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Open search\"]')?.getAttribute('aria-expanded')==='false'"));
  await record('phone-header-close-hides-search-and-expanded-filters',true);
  // Characteristics live in the Filters drawer with the other result filters.
  await tap('[aria-label="Open search"]');await named('Filters','.rockexplorer-toolbar button');
  await eventually(()=>evaluate("!!document.querySelector('[data-ui=drawer][data-open] .results-filters')"));
  const characteristics=await evaluate("(()=>{const r=document.querySelector('[data-ui=drawer][data-open] .results-filters').getBoundingClientRect();return {left:r.left,right:r.right};})()");
  assert(characteristics.left>=-1&&characteristics.right<=391,'Filters exceed phone width');
  await tap('[data-ui=drawer][data-open] .characteristic-filter-entry [data-ui=checkbox]');
  await eventually(()=>evaluate("document.querySelectorAll('[data-ui=drawer][data-open] .characteristic-filter-entry input:checked').length===1"));
  await tap('[data-ui=drawer][data-open] [data-ui=drawer-close] button');await eventually(()=>evaluate("!document.querySelector('[data-ui=drawer][data-open]')"));
  await eventually(()=>evaluate("document.querySelector('.applied-filter-chips')?.textContent.includes('1 characteristic filters')"));
  await named('Filters','.rockexplorer-toolbar button');await eventually(()=>evaluate("!!document.querySelector('[data-ui=drawer][data-open] .results-filters')"));
  await named('Clear characteristics');
  await tap('[data-ui=drawer][data-open] [data-ui=drawer-close] button');await eventually(()=>evaluate("!document.querySelector('[data-ui=drawer][data-open]')"));
  await tap('[aria-label="Close search"]');
  await record('phone-characteristics-in-filters-drawer-with-applied-chips',true);
  await destination('discovery');await named('LiDAR scanning','.discovery-navigation button');await named('Activity','.discovery-navigation button');
  await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Live detection activity\"]')?.getClientRects().length"));
  assert.equal(await evaluate("document.querySelector('#workspace-context').dataset.sheetDetent"),'near-full','Task surfaces must open at the near-full detent');
  if(fixtureRole!=='admin'&&fixtureRole!=='full')assert.equal(await evaluate("document.querySelectorAll('.manual-scanning-selections').length"),0,'Non-admin can modify the scanning queue');
  await fit('phone-current-discovery-panel');
  const panelCanScroll=()=>evaluate("(()=>{const p=document.querySelector('#workspace-context');return p.scrollHeight>p.clientHeight;})()");
  if(!await panelCanScroll()){
    const expanded=await handle();await gesture(expanded,{x:expanded.x,y:300});
  }
  assert(await panelCanScroll(),'Phone panel could not be sized to exercise touch scrolling');
  const scrollBefore=await evaluate("document.querySelector('#workspace-context').scrollTop");
  await gesture({x:350,y:700},{x:350,y:350});
  assert(await evaluate(`document.querySelector('#workspace-context').scrollTop>${scrollBefore}`),'Phone panel did not scroll with touch');
  const sticky=await evaluate("(()=>{const r=document.querySelector('.explorer-panel-resize-handle').getBoundingClientRect(),p=document.querySelector('#workspace-context').getBoundingClientRect();return Math.abs(r.top-p.top)<2;})()");
  assert(sticky,'Scrolled panel lost its resize handle');await record('phone-touch-panel-scroll-and-sticky-handle',true);
  if(fixtureRole==='admin'){
    await named('LiDAR scanning','.discovery-navigation[aria-label="Discovery tasks"] button');
    const names=()=>evaluate("[...document.querySelectorAll('.manual-scanning-selections > article > strong')].map(e=>e.textContent)");
    await eventually(async()=> (await names()).length===2);
    assert.deepEqual(await names(),['Fixture selection 1','Fixture selection 2']);
    await tap('[aria-label="Actions for Fixture selection 2"]');await named('Up','[role="menuitem"]');
    await eventually(async()=> (await names())[0]==='Fixture selection 2');
    await named('Pause queue');await eventually(()=>evaluate("document.querySelector('.manual-scanning-selections').innerText.includes('The selection queue is paused.')"));
    await named('Resume queue');await eventually(()=>evaluate("!document.querySelector('.manual-scanning-selections').innerText.includes('The selection queue is paused.')"));
    await fit('phone-current-selection-queue-reorder-and-pause');
  }
  // Exercise a user resizing the task surface before switching views.
  const revealChrome=await handle();await gesture(revealChrome,{x:revealChrome.x,y:revealChrome.y+260});
  await settledSheet('intermediate');
  await home();await named('List','.explorer-mobile-navigation .rockexplorer-views-nav button');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Fixture boulder')"));
  await record('phone-browse-closes-context-sheet',true);
  await home();await named('Map','.explorer-mobile-navigation .rockexplorer-views-nav button');await eventually(()=>evaluate("!!document.querySelector('.site-map canvas')"));
  if(fixtureRole!=='viewer'){
    await tap('.workspace-mobile-menu-toggle');await named('Add','#workspace-menu .workspace-rail-add button');await named('Add climbing place','[role=menuitem]');
    await eventually(()=>evaluate("!!document.querySelector('.create-location-card')"));
    assert.equal(await evaluate("document.querySelector('#workspace-context').dataset.sheetDetent"),'near-full','Proposal did not open in the near-full sheet');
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
    await fit('phone-multiple-photo-selection');await named('Create boulder');
    await eventually(()=>evaluate("!!document.querySelector('.rockexplorer-media-groups [data-ui=collapse-header]')"));
    if(await evaluate("!!document.querySelector('.rockexplorer-media-groups [aria-expanded=false]')"))await tap('.rockexplorer-media-groups [data-ui=collapse-header]');
    await eventually(()=>evaluate("document.querySelectorAll('.explorer-detail-panel[aria-label=\"Phone UI photo fixture\"]:not([hidden]) .rockexplorer-topo-card').length===2"));
    await eventually(()=>evaluate("document.body.innerText.includes('Fixture completion response lost')"));await named('Retry');
    await eventually(()=>evaluate("!document.querySelector('.photo-upload-item')"));
    for(const width of [320,390]){await resize(width,844);await fit(`phone-${width}-protected-photo-cards`);}
    // Add problem goes straight to drawing; the photo's problems and details sit beside the canvas.
    // Add problem is an icon button (compact topo controls); find it by its accessible name.
    await tap('Add problem',`[...document.querySelectorAll('button[aria-label="Add problem"]')].find(e=>e.getClientRects().length>0&&!e.disabled)`);
    await eventually(()=>evaluate("!!document.querySelector('.drawpile-workflow-modal .topo-workspace-sidebar')?.innerText.includes('Climbs on this photo')"));
    await resize(320,450);await modalFit('phone-320-topo-workspace-controls');
    await resize(390,844);await modalFit('phone-topo-workspace-with-problem-list');
    await tap('.drawpile-workflow-modal [data-ui=modal-close] button');
    await eventually(()=>evaluate("!document.querySelector('.drawpile-workflow-modal .topo-workspace-sidebar')"));
    await eventually(()=>evaluate("document.querySelectorAll('.rockexplorer-problem').length>0"));
    // The saved-boulder panel has no return target, so Close is its only exit.
    await fit('phone-saved-problem-details');await tap('.explorer-detail-panel:not([hidden]) .explorer-panel-heading-actions > button:last-child');
  }
  // Use the real sector selection and permission-bound access tab. A synthetic
  // sibling portal can render inside a hidden drawer and bypass capability checks.
  if(!await evaluate("document.querySelector('#workspace-context').hidden")){
    await closeOpenPanel();await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  }
  await home();await named('List','.explorer-mobile-navigation .rockexplorer-views-nav button');
  await eventually(()=>evaluate(`document.querySelector('.rockexplorer-list-surface')?.innerText.includes(${JSON.stringify(phoneSector.name)})`));
  await browsePlace(phoneSector.name);await settledSheet('intermediate');
  await eventually(()=>evaluate(`new URLSearchParams(location.search).get('place')===${JSON.stringify(phoneSector.placeId)}`));
  await named('Parking and Approach','.rockexplorer-sections button');
  await named('Edit facts and drawings','#workspace-context .rockdev-record-authoring > summary');
  await named('Open approaches in Paths');await settledSheet('near-full');
  await eventually(()=>evaluate("document.querySelector('.explorer-detail-panel:not([hidden])')?.innerText.includes('Complete authored approach')"));
  for(const width of [320,390,430]){await resize(width,844);await fit(`phone-${width}-saved-access-and-approaches`);}
  await resize(390,844);
  const accessButtons=await evaluate("[...document.querySelectorAll('.explorer-detail-panel:not([hidden]) button')].filter(e=>e.getClientRects().length).map(e=>e.textContent.trim())");
  assert.equal(accessButtons.includes('Add'),fixtureRole==='admin');
  const openAddMenu=async()=>{
    await named('Add','.explorer-detail-panel:not([hidden]) .paths-toolbar button');
    await eventually(()=>evaluate(`['Add parking','Draw approach'].every(label=>[...document.querySelectorAll('[role=menuitem]')].some(item=>item.getClientRects().length&&item.textContent.trim()===label&&!item.disabled))`));
  };
  if(fixtureRole==='admin')await openAddMenu();
  else assert(!accessButtons.includes('Add parking')&&!accessButtons.includes('Draw approach'));
  await record(`phone-${fixtureRole}-real-access-permissions`,true);
  if(fixtureRole==='admin'){
    await evaluate('window.phoneAccessMap=window.workspaceDiscoveryFixture.map; true');
    await named('Add parking');await eventually(()=>evaluate("!!document.querySelector('.workspace-approach-editor[aria-label=\"Place parking\"] input')"));
    assert.equal(await evaluate("[...document.querySelectorAll('[data-ui=modal]')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).clipPath!=='inset(50%)').length"),0,'Parking editing must use the workspace, not a map-blocking dialog');
    await fit('phone-parking-workspace-editor');
    await resize(390,450);await fit('phone-parking-editor-reduced-viewport');await named('Cancel');
    await eventually(()=>evaluate("!document.querySelector('.workspace-approach-editor')"));
    await resize(390,844);
    await openAddMenu();await named('Draw approach');await eventually(()=>evaluate("!!document.querySelector('.workspace-approach-editor[aria-label=\"Draw an approach to this sector\"]')"));
    await fit('phone-authored-approach-workspace-editor');await named('Cancel');
    await eventually(()=>evaluate("!document.querySelector('.workspace-approach-editor')"));
    assert(await evaluate('window.phoneAccessMap===window.workspaceDiscoveryFixture.map'),'Access editing replaced the retained map');
  }
  await tap('.explorer-detail-panel:not([hidden]) .explorer-panel-back');
  {
    if(await evaluate("document.querySelector('#workspace-context').dataset.sheetDetent==='near-full'")){
      const reveal=await handle();await gesture(reveal,{x:reveal.x,y:reveal.y+300});await settledSheet('intermediate');
    }
    await destination('offline');await settledSheet('near-full');
    await eventually(()=>evaluate("document.querySelector('.explorer-detail-panel[aria-label=\"Offline\"]:not([hidden])')?.innerText.includes('Save area offline')"));
    for(const width of [320,390]){await resize(width,844);await fit(`phone-${width}-offline-and-map-download-controls`);}
    await tap('.explorer-detail-panel[aria-label="Offline"]:not([hidden]) [aria-label="Close selection"]');
    await record(`phone-sync-panel-available-with-offline-field-flag-${offlineFieldEnabled}`,true);
  }
  if(!await evaluate("document.querySelector('#workspace-context').hidden")){
    const finalHandle=await handle();await gesture(finalHandle,{x:finalHandle.x,y:730});
  }
  if(await evaluate("document.querySelector('#workspace-context')?.dataset.sheetDetent!=='closed'")){
    for(let step=0;step<3&&!await evaluate("document.querySelector('#workspace-context').hidden");step++){
      const closingHandle=await handle();await gesture(closingHandle,{x:closingHandle.x,y:842});
    }
  }
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await switchLanguage('en','pt');
  await resize(320,568);
  const notices=await evaluate("(()=>{const root=document.querySelector('.workspace-global-notices'),buttons=[...root.querySelectorAll('button')];return {count:root.children.length,overflow:root.scrollWidth>root.clientWidth+1,buttons:buttons.map(button=>{const r=button.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};})};})()");
  assert(!notices.overflow&&notices.buttons.every(button=>button.left>=0&&button.right<=320&&button.height>=44),'Retained work notices must fit a translated narrow phone without clipping actions');
  await tap('.rockdev-map-legend > summary');
  await record('phone-320-retained-work-notices-leave-map-controls-reachable',true,notices);
  await eventually(()=>evaluate("document.querySelector('.rockdev-map-legend').open"));
  const translated=await evaluate("(()=>{const e=document.querySelector('.rockdev-map-legend'),r=e.getBoundingClientRect();return {left:r.left,right:r.right,text:e.textContent};})()");
  assert(translated.left>=-1&&translated.right<=321,'Portuguese map controls exceed phone width');
  assert(translated.text.includes('Percursos e acessos'));
  await record('phone-320-portuguese-inline-characteristics',true);
}

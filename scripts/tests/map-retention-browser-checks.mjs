import assert from 'node:assert/strict';
import sharp from 'sharp';

// Only the runner calls this diagnostic seam. It reads native instances from
// the compiled React tree; no production globals, fake camera reports or URL
// rounding are accepted as renderer-to-renderer position evidence.
export async function nativeMapSnapshot(page,mode,anchor){
  return page.evaluate(({mode,anchor})=>{
    const slot=document.querySelector(`[data-map-renderer="${mode}"]`);
    if(!slot||slot.hidden)throw Error('Requested renderer is not visible: '+mode);
    let native;
    let googleContractMock=false;
    if(mode==='google-maps'){
      const frame=slot.querySelector('iframe')?.contentWindow;
      googleContractMock=!!frame?.__rockdevGoogleFixture;
      native=googleContractMock?frame.__rockdevGoogleFixture.maps[0]:frame?.document.querySelector('gmp-map-3d');
    }
    else{
      const host=slot.querySelector(mode==='cesium-ion'?'.cesium-map-host':'.site-map');
      let fiber=host?.[Object.keys(host).find(key=>key.startsWith('__reactFiber'))];
      for(;fiber&&!native;fiber=fiber.return)for(let hook=fiber.memoizedState;hook&&typeof hook==='object';hook=hook.next){
        const candidate=hook.memoizedState?.current;
        if(mode==='cesium-ion'?candidate?.scene?.canvas===host?.querySelector('canvas'):
          typeof candidate?.getCenter==='function'&&candidate.getContainer()===host)native=candidate;
      }
    }
    if(!native)throw Error('Native map unavailable: '+mode);
    const saved=window.__retentionNative??={};
    const sameNative=!saved[mode]||saved[mode]===native;
    // MapLibre may release its unbilled context when hidden; paid maps may not.
    saved[mode]=native;
    let center,pixelError,depthCenter;
    if(mode==='maplibre'){
      const c=native.getCenter();center=[c.lng,c.lat];
      if(anchor){const pixel=native.project(anchor),canvas=native.getCanvas();pixelError=Math.hypot(pixel.x-canvas.clientWidth/2,pixel.y-canvas.clientHeight/2);}
    }else if(mode==='google-maps')center=[native.center.lng,native.center.lat];
    else{
      native.render();const scene=native.scene,canvas=native.canvas,point={x:canvas.clientWidth/2,y:canvas.clientHeight/2};
      const depth=scene.pickPosition(point);if(!depth)throw Error('A rendered surface is required for a handoff assertion');
      const tileset=Array.from({length:scene.primitives.length},(_,i)=>scene.primitives.get(i)).find(value=>value._root&&typeof value.getHeight==='function');
      const hit=tileset?.pick(native.camera.getPickRay(point),scene._frameState);
      if(!hit)throw Error('Native rendered-tile intersection is required for the geographic centre');
      const ellipsoid=scene.mapProjection.ellipsoid,position=ellipsoid.cartesianToCartographic(hit);
      const depthPosition=ellipsoid.cartesianToCartographic(depth);depthCenter=[depthPosition.longitude*180/Math.PI,depthPosition.latitude*180/Math.PI];
      center=[position.longitude*180/Math.PI,position.latitude*180/Math.PI];
      if(anchor){const cartographic={longitude:anchor[0]*Math.PI/180,latitude:anchor[1]*Math.PI/180,height:0};
        cartographic.height=tileset.getHeight(cartographic,scene)??position.height;
        const world=ellipsoid.cartographicToCartesian(cartographic);native.render();
        const pixel=scene.cartesianToCanvasCoordinates(world);if(!pixel)throw Error('Anchor must project onto the native canvas');
        pixelError=Math.hypot(pixel.x-point.x,pixel.y-point.y);
      }
    }
    return {mode,center,depthCenter,pixelError,sameNative,googleContractMock};
  },{mode,anchor});
}

export async function assertWorkspaceCredits(page){
  const credit=page.locator('.cesium-credit-textContainer').filter({hasText:'Synthetic Google attribution'});
  await credit.waitFor({state:'visible',timeout:15000});
  // A viewport setter and a wall-clock delay do not establish a browser paint
  // boundary. Let resize observers run before sampling the actual geometry.
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const geometry=await page.evaluate(()=>{
    const text=[...document.querySelectorAll('.cesium-credit-textContainer')].find(node=>node.textContent.includes('Synthetic Google attribution'));
    const footer=text.closest('.map-unified-attribution')??text.closest('.cesium-map-credits')??text;
    const a=footer.getBoundingClientRect(),b=document.querySelector('.rockdev-map-legend').getBoundingClientRect();
    const overlap=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
    const frame=document.querySelector('.rockdev-map-frame'),legend=document.querySelector('.rockdev-map-legend');
    return {overlap,fontSize:parseFloat(getComputedStyle(text).fontSize),text:text.textContent,
      footerRect:a.toJSON(),legendRect:b.toJSON(),frameRect:frame.getBoundingClientRect().toJSON(),
      legendMargin:getComputedStyle(legend).margin,legendTop:getComputedStyle(legend).top,
      reservedHeight:getComputedStyle(frame).getPropertyValue('--map-credit-height'),
      visible:a.width>0&&a.height>0&&a.left>=0&&a.right<=innerWidth+1&&a.bottom<=innerHeight+1};
  });
  assert(geometry.visible,'Provider credit must remain inside the viewport');
  assert(geometry.fontSize>=11,'Mandatory provider attribution must remain readable: '+JSON.stringify(geometry));
  assert.equal(geometry.overlap,0,'Mandatory credits must not overlap Map & layers: '+JSON.stringify(geometry));
  return geometry;
}

// Isolated zero-paid diagnosis. This does not qualify as retention or live
// provider acceptance and deliberately keeps every original layout assertion.
export async function runCreditLayoutDiagnostic(page,{visualChecks}){
  const select=async name=>{
    await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
    await page.locator('.ant-select-item-option').filter({hasText:name}).click();
    if(name==='Cesium ion')await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
    else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
  };
  await select('Cesium ion');
  const sections=page.locator('[data-map-control-section="overlays"]');
  if(!await sections.evaluate(element=>element.open))await sections.locator(':scope > summary').click();
  const road=page.getByRole('switch',{name:'Show OSM roads',exact:true});if(!await road.isChecked())await road.click();
  await select('Google Maps 3D');
  for(const viewport of [{width:1440,height:1000},{width:390,height:844},{width:800,height:500}]){
    await page.setViewportSize(viewport);await page.waitForTimeout(500);
  }
  await select('Cesium ion');
  for(const viewport of [{width:1440,height:1000},{width:390,height:844},{width:800,height:500},{width:390,height:844}]){
    await page.setViewportSize(viewport);await page.waitForTimeout(1000);
    const samples=[];
    for(let index=0;index<8;index++){
      samples.push(await page.evaluate(()=>{const footer=document.querySelector('.map-unified-attribution'),frame=footer.parentElement;
        return {height:footer.getBoundingClientRect().height,reserved:getComputedStyle(frame).getPropertyValue('--map-credit-height'),
          parent:frame.className,width:footer.getBoundingClientRect().width,children:[...footer.children].map(child=>({height:child.getBoundingClientRect().height,
            hidden:child.hidden,display:getComputedStyle(child).display})),time:performance.now()};}));await page.waitForTimeout(250);
    }
    console.log(JSON.stringify({creditLayoutSamples:{viewport,samples}}));
    visualChecks.push({viewport,...await assertWorkspaceCredits(page),passed:true});
  }
}

export async function runMapRetentionChecks(page,{functional,checks,visualChecks,counts,setBudgetZero,refreshConfiguration}){
  const summary=page.locator('.rockdev-map-legend > summary');
  const roadToggle=page.getByRole('switch',{name:'Show OSM roads',exact:true});
  const trailToggle=page.getByRole('switch',{name:'Show OSM trails',exact:true});
  const overlays=page.locator('[data-map-control-section="overlays"]');
  if(!await overlays.evaluate(element=>element.open))await overlays.locator(':scope > summary').click();
  await roadToggle.waitFor();
  await page.waitForFunction(()=>{const toggle=document.querySelector('[role="switch"][aria-label="Show OSM roads"]');return toggle&&!toggle.disabled;});
  assert(await roadToggle.isEnabled());assert(!await roadToggle.isChecked());
  const initialTrails=await trailToggle.isChecked();
  const roadIndex=await roadToggle.evaluate(element=>Array.from(element.closest('[data-map-control-section="overlays"]').querySelectorAll('[role="switch"]')).indexOf(element));
  assert.equal(roadIndex,0,'OSM roads must be above trails and POIs');await roadToggle.click();
  const roadsVisible=async(mode,enabled)=>{
    await page.waitForFunction(({mode,enabled})=>{
      const native=window.__retentionNative?.[mode];if(!native)return false;
      if(mode==='google-maps')return (native.querySelectorAll('[aria-label^="OSM road:"]').length>0)===enabled;
      if(mode==='maplibre'){
        const layers=native.getStyle().layers.filter(layer=>layer.id.endsWith('roads-fill')).map(layer=>layer.id);
        return layers.length>0&&(native.queryRenderedFeatures({layers}).length>0)===enabled;
      }
      const source=Array.from({length:native.dataSources.length},(_,index)=>native.dataSources.get(index)).find(source=>source.name==='OpenStreetMap');
      return !!source&&(source.entities.values.some(entity=>entity.show&&entity.id.includes(':roads:ROAD:')&&entity.polyline))===enabled;
    },{mode,enabled},{timeout:20000});
  };
  const roadPixels=async mode=>{
    const canvas=page.locator(`[data-map-renderer="${mode}"] ${mode==='cesium-ion'?'.cesium-widget canvas':'canvas.maplibregl-canvas'}`);
    const screenshot=await canvas.screenshot(),metadata=await sharp(screenshot).metadata();
    // Centre crop excludes controls, credit text and the layer menu. Read
    // actual screenshot pixels, not a renderer counter or style declaration.
    const crop={left:Math.floor(metadata.width*.3),top:Math.floor(metadata.height*.2),
      width:Math.floor(metadata.width*.4),height:Math.floor(metadata.height*.6)};
    const bytes=await sharp(screenshot).extract(crop).removeAlpha().raw().toBuffer();let matches=0;
    for(let i=0;i<bytes.length;i+=3)
      if(Math.abs(bytes[i]-244)+Math.abs(bytes[i+1]-211)+Math.abs(bytes[i+2]-153)<45)matches++;
    return matches;
  };
  const assertRoadPixels=async(mode,off)=>{
    if(mode==='google-maps')return; // Non-rendering SDK contract mock only.
    let on=0;
    for(let attempt=0;attempt<20;attempt++){
      on=await roadPixels(mode);if(on-off>=50)break;await page.waitForTimeout(250);
    }
    assert(on-off>=50,`Road toggle must change rendered road-colour pixels in ${mode}: off=${off}, on=${on}`);
    visualChecks.push({check:'owned-road-pixels',mode,off,on,increase:on-off,minimumIncrease:50,passed:true});
    console.log(JSON.stringify({roadPixels:{mode,off,on,googleContractMock:false}}));
  };
  const select=async mode=>{
    if(!await summary.evaluate(element=>element.parentElement.open))await summary.click();
    if(mode==='maplibre'){
      const toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});
      if(await toggle.isChecked())await toggle.click();
      await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
    }else{
      await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
      await page.locator('.ant-select-item-option').filter({hasText:mode==='cesium-ion'?/^Cesium ion$/:/^Google Maps 3D$/}).click();
      if(mode==='cesium-ion')await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
      else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
    }
    await page.waitForTimeout(1500);
  };
  await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
  await page.waitForTimeout(1500);
  let from='maplibre';
  for(const to of ['cesium-ion','google-maps','maplibre','google-maps','cesium-ion','maplibre']){
    await nativeMapSnapshot(page,from);
    // Change the outgoing native camera each time, not just the bookmark.
    await page.evaluate(mode=>{
      const native=window.__retentionNative[mode];
      if(mode==='maplibre'){const c=native.getCenter();native.jumpTo({center:[c.lng+.000123456789,c.lat-.000065432109],bearing:native.getBearing()+7});}
      else if(mode==='google-maps')native.center={...native.center,lng:native.center.lng-.000082345678,lat:native.center.lat+.000054321098};
      else{native.camera.moveRight(12.3456789);native.scene.requestRender();}
    },from);
    await page.waitForTimeout(1000);
    const before=await nativeMapSnapshot(page,from);
    // A deliberately stale bookmark may never replace the native camera.
    await page.evaluate(()=>{const url=new URL(location);url.searchParams.set('map','-9.2,38.7,13,0');history.replaceState(null,'',url);});
    await select(to);const after=await nativeMapSnapshot(page,to,before.center);
    assert(await roadToggle.isChecked(),'The roads preference must survive a renderer handoff');await roadsVisible(to,true);
    await roadToggle.click();await roadsVisible(to,false);await page.waitForTimeout(1000);
    const off=to==='google-maps'?undefined:await roadPixels(to);
    await roadToggle.click();await roadsVisible(to,true);await assertRoadPixels(to,off);
    assert.equal(await trailToggle.isChecked(),initialTrails,'The roads switch must not change the trails preference');
    assert(await trailToggle.isEnabled());await trailToggle.click();await roadsVisible(to,true);
    assert(await roadToggle.isChecked(),'The trails switch must not change the roads preference');await trailToggle.click();
    const degreeError=Math.max(...after.center.map((value,index)=>Math.abs(value-before.center[index])));
    const check={from,to,before:before.center,after:after.center,depthCentreDiagnostic:after.depthCenter,degreeError,pixelError:after.pixelError,googleContractMock:from==='google-maps'||to==='google-maps',
      passed:degreeError<=1e-7&&(after.pixelError===undefined||after.pixelError<=1)&&(!['cesium-ion','google-maps'].includes(to)||after.sameNative)};
    checks.push(check);console.log(JSON.stringify({handoff:check}));
    assert(check.passed,'Full precision native handoff failed: '+JSON.stringify(check));from=to;
  }
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('all six directed native camera handoff contracts; Google SDK mocked, not live pixel acceptance');
  functional.push('OSM roads above independent trails; real decoded road pixels in MapLibre/Cesium; Google SDK overlay contract; no extra paid admissions');
  await select('google-maps');
  for(const viewport of [{width:1440,height:1000},{width:390,height:844},{width:800,height:500}]){
    await page.setViewportSize(viewport);await page.waitForTimeout(500);
    const geometry=await page.evaluate(()=>{
      const iframe=document.querySelector('[data-map-renderer="google-maps"] iframe');
      const native=iframe.contentDocument.querySelector('fixture-google-map').shadowRoot.querySelector('[data-fixture-native-credits]');
      const frame=iframe.getBoundingClientRect(),local=native.getBoundingClientRect();
      const footer=document.querySelector('.map-unified-attribution').getBoundingClientRect();
      const legend=document.querySelector('.rockdev-map-legend').getBoundingClientRect();
      return {nativeTop:frame.top+local.top,nativeBottom:frame.top+local.bottom,footerTop:footer.top,
        footerBottom:footer.bottom,legendBottom:legend.bottom,height:innerHeight};
    });
    assert(geometry.nativeBottom<=geometry.footerTop,'Workspace data credit must not cover the native SDK viewport');
    assert(geometry.legendBottom<=geometry.nativeTop,'Legend must leave the native provider credit band unobstructed');
    assert(geometry.footerBottom<=geometry.height+1,'Data credit must remain inside the viewport');
    visualChecks.push({check:'google-native-footer-separation-contract-only',viewport,...geometry,passed:true});
  }
  functional.push('Google SDK viewport kept above data footer and mobile sheet; synthetic footer contract only, live SDK layout still requires acceptance');
  await select('cesium-ion');
  for(const viewport of [{width:1440,height:1000},{width:390,height:844},{width:800,height:500},{width:390,height:844}]){
    await page.setViewportSize(viewport);await page.waitForTimeout(1000);
    visualChecks.push({check:'required-credit-layout',viewport,...await assertWorkspaceCredits(page),passed:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  functional.push('required provider credit visible, readable and outside Map & layers at desktop and mobile widths');
  await page.getByRole('tab',{name:'Browse',exact:true}).click();
  await page.getByRole('tab',{name:'Map',exact:true}).click();
  assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  await page.getByRole('button',{name:'Administration',exact:true}).click();
  await page.getByText('Provider accounts',{exact:true}).click();
  await page.getByText('3D usage budgets',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Hide side panel',exact:true}).click();
  assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  functional.push('inventory and administration preserve the paid native instance');
  setBudgetZero();await refreshConfiguration();
  await select('google-maps');assert((await nativeMapSnapshot(page,'google-maps')).sameNative);
  await select('cesium-ion');assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('zero daily/monthly balance does not evict or re-admit loaded maps');
  await select('maplibre');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('rockdev-osm-overlays-v1')).roads),true);
  await page.reload();await summary.waitFor();
  if(!await summary.evaluate(element=>element.parentElement.open))await summary.click();
  await roadToggle.waitFor();assert(await roadToggle.isChecked());
  assert.equal(await trailToggle.isChecked(),initialTrails);
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('roads and trails settings survive reload independently; reloading into 2D does not spend a paid start');
}

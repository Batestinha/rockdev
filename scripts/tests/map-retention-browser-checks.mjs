import assert from 'node:assert/strict';
import sharp from 'sharp';
import {join} from 'node:path';
import {assertCreditGeometry,workspaceCreditGeometry} from './browser-map-credits.mjs';
import {openMapControls,openMapControlSection} from './live-map-controls.mjs';
import {longOrthophotoCredit} from './long-map-credit-fixture.mjs';

// Only the runner calls this diagnostic seam. It reads native instances from
// the compiled React tree; no production globals, fake camera reports or URL
// rounding are accepted as renderer-to-renderer position evidence.
export async function nativeMapSnapshot(page,mode,anchor,measureZoom=false){
  return page.evaluate(({mode,anchor,measureZoom})=>{
    try{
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
    let center,pixelError,depthCenter,surfaceHeight,scale;
    if(mode==='maplibre'){
      const c=native.getCenter();center=[c.lng,c.lat];
      if(measureZoom)scale={zoom:native.getZoom(),moving:native.isMoving()};
      if(anchor){const pixel=native.project(anchor),canvas=native.getCanvas();pixelError=Math.hypot(pixel.x-canvas.clientWidth/2,pixel.y-canvas.clientHeight/2);}
    }else if(mode==='google-maps'){
      center=[native.center.lng,native.center.lat];
      if(measureZoom)scale=cameraScale(center[1],native.range,native.clientHeight,native.fov*Math.PI/180);
    }
    else{
      native.render();const scene=native.scene,canvas=native.canvas,point={x:canvas.clientWidth/2,y:canvas.clientHeight/2};
      const depth=scene.pickPosition(point);if(!depth)throw Error('A rendered surface is required for a handoff assertion');
      const tileset=Array.from({length:scene.primitives.length},(_,i)=>scene.primitives.get(i)).find(value=>value._root&&typeof value.getHeight==='function');
      const hit=tileset?.pick(native.camera.getPickRay(point),scene._frameState);
      if(!hit)throw Error('Native rendered-tile intersection is required for the geographic centre');
      const ellipsoid=scene.mapProjection.ellipsoid,position=ellipsoid.cartesianToCartographic(hit);
      const depthPosition=ellipsoid.cartesianToCartographic(depth);depthCenter=[depthPosition.longitude*180/Math.PI,depthPosition.latitude*180/Math.PI];
      center=[position.longitude*180/Math.PI,position.latitude*180/Math.PI];
      surfaceHeight=position.height;
      // Measure the centre and scale from this same rendered-frame ray hit.
      // A second browser evaluation can cross a tileset refinement/render and
      // inspect an obsolete selected-tile list.
      if(measureZoom){const eye=native.camera.positionWC;
        scale=cameraScale(center[1],Math.hypot(eye.x-hit.x,eye.y-hit.y,eye.z-hit.z),canvas.clientHeight,native.camera.frustum.fovy);}
      if(anchor){const cartographic={longitude:anchor[0]*Math.PI/180,latitude:anchor[1]*Math.PI/180,height:0};
        cartographic.height=tileset.getHeight(cartographic,scene)??position.height;
        const world=ellipsoid.cartographicToCartesian(cartographic);native.render();
        const pixel=scene.cartesianToCanvasCoordinates(world);if(!pixel)throw Error('Anchor must project onto the native canvas');
        pixelError=Math.hypot(pixel.x-point.x,pixel.y-point.y);
      }
    }
    return {mode,center,depthCenter,surfaceHeight,pixelError,sameNative,googleContractMock,...scale};
    function cameraScale(latitude,range,height,fov){
      const metresPerPixel=range*2*Math.tan(fov/2)/height;
      return {zoom:Math.log2(40075016.686*Math.cos(latitude*Math.PI/180)/(512*metresPerPixel)),range,height,fov,metresPerPixel};
    }
    }catch(error){throw new Error(`${mode} native camera inspection failed: ${error?.name??error?.constructor?.name}: ${error?.message??String(error)}\n${error?.stack??''}`);}
  },{mode,anchor,measureZoom});
}

export async function assertWorkspaceCredits(page){
  const credit=page.locator('.cesium-map-credits:not([hidden]) .cesium-credit-textContainer');
  await credit.waitFor({state:'visible',timeout:15000});
  return assertCreditGeometry(await workspaceCreditGeometry(page));
}

// Zero-paid long-credit regression using real Cesium CreditDisplay and the full
// production interface. Google remains an SDK fixture, not live acceptance.
export async function runCreditLayoutDiagnostic(page,{visualChecks,output}){
  const closeRetainedPanel=async()=>{
    const close=page.getByRole('button',{name:'Hide side panel',exact:true});
    if(await close.isVisible()){
      await close.click();
      await page.waitForFunction(()=>document.querySelector('#workspace-context')?.hidden===true);
    }
  };
  const resize=async(width,height)=>{
    const wasCompact=await page.evaluate(()=>matchMedia('(max-width:800px), (max-width:1000px) and (max-height:500px)').matches);
    await page.setViewportSize({width,height});
    const compact=width<=800||width<=1000&&height<=500;
    // The responsive React effect deliberately reopens a retained task panel.
    // CSS/media queries can update before that effect, especially during a
    // software-rendered Cesium resize. A fixed delay followed by isVisible()
    // can therefore dismiss nothing, then let Administration open over a tap.
    const taskPanel=await page.evaluate(()=>new URL(location).searchParams.get('panel'));
    if(wasCompact!==compact&&(!compact||taskPanel==='administration')){
      await page.waitForFunction(compact=>{
        const panel=document.querySelector('#workspace-context');
        return panel&&!panel.hidden&&(!compact||panel.dataset.sheetDetent==='near-full');
      },compact);
    }
    await closeRetainedPanel();
    await page.waitForTimeout(500);
    assert(await page.locator('#workspace-context').evaluate(panel=>panel.hidden),'Map chrome requires the retained panel to be dismissed');
  };
  const select=async name=>{
    await openMapControls(page);
    if(name==='MapLibre'){
      const toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});if(await toggle.isChecked())await toggle.click();
      await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();return;
    }
    await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
    await page.locator('.ant-select-item-option').filter({hasText:name}).click();
    if(name==='Cesium ion')await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
    else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
  };
  for(const provider of ['Cesium ion','Google Maps 3D','MapLibre']){
    await resize(1440,1000);await select(provider);
    if(provider==='Cesium ion'){
      await openMapControlSection(page,'underlays');
      const raster=page.getByRole('switch',{name:'Show Orthophotos',exact:true});if(!await raster.isChecked())await raster.click();
      await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().scene?.raster?.rendered>0);
    }
    for(const [width,height] of [[1440,1000],[320,568],[360,640],[390,844],[430,932],[568,320],[844,390]]){
      const viewport={width,height};await resize(width,height);
      // Administration is deliberately retained by the preceding checks. Its
      // mobile drawer may cover the legend after a breakpoint change; dismiss
      // it through the real UI before testing unobstructed map chrome.
      for(const expanded of [true,false]){
        const controls=page.locator('.rockdev-map-legend');
        if(await controls.evaluate(element=>element.open)!==expanded)await controls.locator(':scope > summary').click();
        const geometry=assertCreditGeometry(await workspaceCreditGeometry(page));
        if(provider==='Cesium ion'){
          assert(geometry.text.includes(longOrthophotoCredit.text),'The full production-length DGT credit must be present');
          for(const text of ['Google Maps','Upgrade for commercial use.','IBCAO'])assert(geometry.text.includes(text),'Missing provider credit '+text);
          assert(geometry.images.length>0,'The native Cesium logo must remain rendered');
        }
        if(geometry.compact)assert(geometry.fabRect,'Exercise the visible Propose button, not a hidden action');
        visualChecks.push({check:'long-credit-layout',provider,viewport,expanded,...geometry,passed:true});
        if(output&&width===390)await page.screenshot({path:join(output,provider.replaceAll(' ','-')+'-credits-'+expanded+'.png')});
      }
    }
    if(provider==='Cesium ion'){
      await resize(390,844);await openMapControlSection(page,'underlays');
      // Negative controls establish that this regression catches both original
      // defects. These CSS mutations exist only in this isolated fixture page.
      const originalLayout=await page.addStyleTag({content:'.cesium-map-credits{font-family:Inter,ui-sans-serif,system-ui,sans-serif;line-height:1.3}.cesium-map-credits .cesium-widget-credits{display:flex;flex-wrap:wrap;gap:4px;align-items:center}.cesium-map-credits .cesium-credit-textContainer{flex:1 1 200px;min-width:0}.cesium-map-credits .cesium-credit-logoContainer{float:none;margin:0}'});
      const old=await workspaceCreditGeometry(page);assert(old.height>96);assert.throws(()=>assertCreditGeometry(old),/Credit footer/);
      await originalLayout.evaluate(element=>element.remove());
      const oldButton=await page.addStyleTag({content:'.rockdev-map-frame .workspace-mobile-propose-fab{position:fixed;bottom:20px}'});
      const overlap=await workspaceCreditGeometry(page);assert(overlap.fabOverlap>0);assert.throws(()=>assertCreditGeometry(overlap),/Propose/);
      await oldButton.evaluate(element=>element.remove());
      visualChecks.push({check:'original-credit-defects-rejected',oldHeight:old.height,oldFabOverlap:overlap.fabOverlap,passed:true});
      await page.getByRole('switch',{name:'Show Orthophotos',exact:true}).click();
      const short=assertCreditGeometry(await workspaceCreditGeometry(page));assert(!short.text.includes(longOrthophotoCredit.text));
      visualChecks.push({check:'footer-resizes-after-imagery-disabled',...short,passed:true});
    }
  }
  await resize(1440,1000);
}

export async function runMapRetentionChecks(page,{functional,checks,visualChecks,counts,setBudgetZero,refreshConfiguration}){
  const summary=page.locator('.rockdev-map-legend > summary');
  const roadToggle=page.getByRole('switch',{name:'Show OSM roads',exact:true});
  const trailToggle=page.getByRole('switch',{name:'Show OSM trails',exact:true});
  const overlays=page.locator('[data-map-control-section="overlays"]');
  if(!await overlays.evaluate(element=>element.open))await overlays.locator(':scope > summary').click();
  await roadToggle.waitFor();
  await page.waitForFunction(()=>{const toggle=document.querySelector('[role="switch"][aria-label="Show OSM roads"]');return toggle&&!toggle.disabled;});
  assert(await roadToggle.isEnabled());assert(await roadToggle.isChecked());
  const initialTrails=await trailToggle.isChecked();
  const roadIndex=await roadToggle.evaluate(element=>Array.from(element.closest('[data-map-control-section="overlays"]').querySelectorAll('[role="switch"]')).indexOf(element));
  assert.equal(roadIndex,0,'OSM roads must be above trails and POIs');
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
    },{mode,enabled},{timeout:20000}).catch(async error=>{
      console.log(JSON.stringify({roadVisibilityFailure:{mode,enabled,details:await page.evaluate(mode=>{
        const native=window.__retentionNative?.[mode];
        return {messages:document.querySelector('[data-map-renderer="'+mode+'"]')?.textContent?.slice(-1000),
          diagnostics:window.__rockdevCesiumDiagnostics?.(),
          sources:mode==='cesium-ion'&&native?Array.from({length:native.dataSources.length},(_,i)=>{
            const s=native.dataSources.get(i);return {name:s.name,count:s.entities.values.length,
              entities:s.entities.values.slice(0,4).map(e=>({id:e.id,show:e.show,polyline:!!e.polyline}))};
          }):undefined};
      },mode)}}));throw error;
    });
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
      else if(mode==='google-maps'){
        native.dispatchEvent(new Event('pointerdown',{bubbles:true}));
        native.center={...native.center,lng:native.center.lng-.000082345678,lat:native.center.lat+.000054321098};
      }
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
  await page.getByText('Map behavior',{exact:true}).click();
  await page.getByRole('textbox',{name:'Sector overlay hex color',exact:true}).fill('#12AB34');
  await page.getByRole('button',{name:'Save container colors',exact:true}).click();
  await page.getByText('Container colors saved for everyone.',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-container-boundary="SECTOR"]').evaluate(element=>element.style.borderColor),'rgb(18, 171, 52)');
  await page.getByRole('button',{name:'Hide side panel',exact:true}).click();
  assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  await select('google-maps');assert((await nativeMapSnapshot(page,'google-maps')).sameNative);
  await select('cesium-ion');assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  visualChecks.push({check:'shared-color-save-preserves-paid-maps',sector:'#12AB34',passed:true});
  functional.push('inventory and administration preserve the paid native instance');
  setBudgetZero();await refreshConfiguration();
  await select('google-maps');assert((await nativeMapSnapshot(page,'google-maps')).sameNative);
  await select('cesium-ion');assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative);
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('zero daily/monthly balance does not evict or re-admit loaded maps');
  await runCreditLayoutDiagnostic(page,{visualChecks});
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('full-length provider/imagery credits: seven viewport sizes, expanded/collapsed controls, Propose separation and original-defect negative controls');
  await select('maplibre');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('rockdev-osm-overlays-v1')).roads),true);
  await page.reload();await summary.waitFor();
  if(!await summary.evaluate(element=>element.parentElement.open))await summary.click();
  await roadToggle.waitFor();assert(await roadToggle.isChecked());
  assert.equal(await trailToggle.isChecked(),initialTrails);
  assert.equal(counts()['cesium-ion'],1);assert.equal(counts()['google-maps'],1);
  functional.push('roads and trails settings survive reload independently; reloading into 2D does not spend a paid start');
}

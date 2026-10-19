import assert from 'node:assert/strict';
import {join} from 'node:path';
import {runActiveNavigationChecks} from './workspace-active-navigation-checks.mjs';
export async function runWorkspaceNavigationChecks(page,{functional,output,setNavigationFailure,setGeolocation}){
  const calculateRoute=async button=>{
    const [response]=await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v4/rockdev/navigation/route',{timeout:60000}),
      button.click({timeout:60000}),
    ]);
    return response;
  };
  const legend=page.locator('.rockdev-map-legend>summary');
  if(await legend.evaluate(element=>element.parentElement.open))await legend.click();
  // The toolbar's Route tool is the panel's only entry point; a closed panel is not rendered.
  const panel=page.locator('.rockdev-navigation-panel'),routeTool=page.locator('.map-toolbar button[aria-pressed]').first();
  await routeTool.waitFor({timeout:60000});
  // Ant Design retains the fading loading icon in the accessible name until
  // its animation finishes. Disabled-state checks still gate real clicks.
  const calculate=language=>panel.getByRole('button',{name:language==='pt'?/Calcular itinerário$/:/Calculate route$/});
  assert.equal(await panel.count(),0,'Navigation starts closed');
  const canvas=page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas');await canvas.waitFor();
  // Route endpoints must remain selectable without an unrelated geology pack.
  await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});
  for(const [action,position] of [['Route from here',{x:230,y:180}],['Route to here',{x:300,y:210}]]){
    if(await panel.count())await panel.getByRole('button',{name:/^(Close route|Fechar itinerário)$/}).click();
    await canvas.click({button:'right',position});await page.getByRole('menuitem',{name:action,exact:true}).click();
    await panel.waitFor({timeout:60000});
  }
  assert.equal(await routeTool.getAttribute('aria-pressed'),'true','Map selection opens navigation from the Route tool');
  await page.evaluate(async()=>{delete navigator.onLine;window.dispatchEvent(new Event('online'));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
  const contrasts=await panel.evaluate(element=>{
    const root=document.documentElement,previous=root.dataset.theme;
    const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const result=['light','dark'].map(theme=>{root.dataset.theme=theme;const css=getComputedStyle(element),a=luminance(css.color),b=luminance(css.backgroundColor);return {theme,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};});
    if(previous===undefined)delete root.dataset.theme;else root.dataset.theme=previous;return result;
  });
  for(const value of contrasts)assert(value.ratio>=4.5,'Readable navigation text in '+value.theme+' theme');
  await calculate('en').click();
  const start=panel.getByRole('button',{name:'Start navigation',exact:true});await start.waitFor({timeout:30000});
  assert.equal(await panel.locator('[role="alert"]').count(),0);
  // Exercise the real compiled workspace, including simultaneous expansion.
  for(const viewport of [{width:390,height:844},{width:360,height:740},{width:844,height:390},{width:1280,height:900}]){
    await page.setViewportSize(viewport);
    const credits=page.locator('.map-data-credits');
    assert.equal(await credits.evaluate(el=>el.open),false,'Credits start collapsed');
    assert.equal(await credits.locator('.map-attribution').isVisible(),false,'No permanent credits banner');
    // Phones have room for one floating map panel; desktop keeps Route and Layers open together.
    const compact=viewport.width<=800||viewport.width<=1000&&viewport.height<=500;
    for(const expanded of [false,true]){
      if(await legend.evaluate(el=>el.parentElement.open)!==expanded)await legend.click();
      await page.waitForTimeout(150);
      if(expanded&&compact)assert.equal(await panel.count(),0,'Opening Layers on a phone replaces the route card');
      else{
        const a=await legend.boundingBox(),box=await panel.boundingBox();
        assert(a&&box&&(a.y+a.height<=box.y||box.y+box.height<=a.y||a.x>=box.x+box.width||a.x+a.width<=box.x),'Layers and the route card must never overlap');
        assert(box.x>=0&&box.x+box.width<=viewport.width+1&&box.y+box.height<=viewport.height+1,'Navigation stays inside the viewport');
        await panel.getByRole('button',{name:'Start navigation',exact:true}).scrollIntoViewIfNeeded();
        assert(await panel.getByRole('button',{name:'Start navigation',exact:true}).isVisible(),'Navigation actions remain reachable');
      }
      if(expanded){
        await credits.locator('summary').click();
        await credits.locator('.map-attribution').waitFor({state:'visible'});
        assert(await credits.locator('a').count()>0,'Full linked attribution remains available');
        assert(await credits.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))<=11,'Credits stay compact');
        await credits.locator('summary').click();
      }
    }
    if(await legend.evaluate(el=>el.parentElement.open))await legend.click();
    // The Route tool brings back the retained preview after Layers replaced it.
    if(!await panel.count())await routeTool.click();
    await start.waitFor({timeout:30000});
    await page.screenshot({path:join(output,`navigation-preview-${viewport.width}x${viewport.height}.png`),timeout:60000});
  }
  await page.setViewportSize({width:390,height:844});
  await runActiveNavigationChecks(page,{panel,start,output,setGeolocation});
  assert.equal(await page.locator('[data-map-renderer="maplibre"]:not([hidden])').count(),1);
  functional.push('approximate GPS remains visible with uncertainty; accurate moving fixes advance real Ferrostar guidance and follow the map; panning suspends follow and Recenter resumes it; Portuguese location quality and recovery');
  await calculate('en').waitFor();
  assert.equal(await panel.getByRole('button',{name:'Recenter',exact:true}).count(),0);
  for(const [mode,label] of [['walking','Walking'],['cycling','Cycling'],['car','Car']]){
    // Travel mode is a segmented control with icons.
    await panel.locator('.ant-segmented-item').filter({hasText:label}).click();
    const response=await calculateRoute(calculate('en'));
    assert.equal(response.request().postDataJSON().mode,mode);
    await start.waitFor();assert.equal(await panel.locator('[role="alert"]').count(),0);
  }
  if(setNavigationFailure){
    for(const language of ['en','pt']){
      // Exercise the app's shared preference refresh while retaining endpoints.
      await page.evaluate(language=>{
        document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:'dark',language}))+'; Path=/';
        window.dispatchEvent(new Event('focus'));
      },language);
      const button=calculate(language);await button.waitFor();
      for(const [status,en,pt] of [
        [400,'Route calculation failed. Please try again.','Não foi possível calcular o itinerário. Tente novamente.'],
        [401,'Sign in again to calculate a route.','Inicie sessão novamente para calcular um itinerário.'],
        [403,'You do not have permission to calculate routes.','Não tem permissão para calcular itinerários.'],
        [422,'No route is available. Check the selected points and travel mode.','Não há itinerário disponível. Verifique os pontos e o modo de deslocação.'],
        [503,'Online routing is unavailable and this area is not downloaded','O cálculo de itinerários online está indisponível e esta área não foi descarregada'],
      ]){
        setNavigationFailure(status);
        const response=await calculateRoute(button);assert.equal(response.status(),status);
        await panel.getByRole('alert').filter({hasText:language==='pt'?pt:en}).waitFor();
        assert.equal(await panel.getByRole('alert').innerText(),language==='pt'?pt:en);
      }
      await page.screenshot({path:join(output,`navigation-error-${language}.png`),timeout:60000});
    }
    setNavigationFailure(undefined);
    await calculate('pt').click();
    await panel.getByRole('button',{name:'Iniciar navegação',exact:true}).waitFor();
    assert.equal(await panel.locator('[role="alert"]').count(),0);
    functional.push('JSON route requests in every travel mode; English and Portuguese request, authentication, permission and route errors; temporary server failure uses offline fallback; retry restores preview');
  }
  await routeTool.click();await panel.waitFor({state:'detached'});assert.equal(await routeTool.getAttribute('aria-pressed'),'false');
  functional.push('compiled workspace: nonoverlapping controls in portrait, landscape and desktop; small collapsed in-menu credits; offline map endpoint selection without geology, route preview, mobile panel, foreground guidance, recenter and stop; synthetic authorized API, real Ferrostar runtime');
}

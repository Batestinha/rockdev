import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function runWorkspaceNavigationChecks(page,{functional,output}){
  const panel=page.locator('.rockdev-navigation-panel');await panel.waitFor();
  assert.equal(await panel.evaluate(element=>element.open),false,'Navigation starts compact');
  const legend=page.locator('.rockdev-map-legend>summary');
  if(await legend.evaluate(element=>element.parentElement.open))await legend.click();
  const canvas=page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas');await canvas.waitFor();
  // Route endpoints must remain selectable without an unrelated geology pack.
  await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});
  for(const [action,position] of [['Route from here',{x:230,y:180}],['Route to here',{x:300,y:210}]]){
    await canvas.click({button:'right',position});await page.getByRole('menuitem',{name:action,exact:true}).click();
  }
  assert.equal(await panel.evaluate(element=>element.open),true,'Map selection opens navigation');
  await page.evaluate(async()=>{delete navigator.onLine;window.dispatchEvent(new Event('online'));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
  const contrasts=await panel.evaluate(element=>{
    const root=document.documentElement,previous=root.dataset.theme;
    const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const result=['light','dark'].map(theme=>{root.dataset.theme=theme;const css=getComputedStyle(element),a=luminance(css.color),b=luminance(css.backgroundColor);return {theme,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};});
    if(previous===undefined)delete root.dataset.theme;else root.dataset.theme=previous;return result;
  });
  for(const value of contrasts)assert(value.ratio>=4.5,'Readable navigation text in '+value.theme+' theme');
  await panel.getByRole('button',{name:'Calculate route',exact:true}).click();
  const start=panel.getByRole('button',{name:'Start navigation',exact:true});await start.waitFor({timeout:30000});
  assert.equal(await panel.locator('[role="alert"]').count(),0);
  // Exercise the real compiled workspace, including simultaneous expansion.
  for(const viewport of [{width:390,height:844},{width:360,height:740},{width:844,height:390},{width:1280,height:900}]){
    await page.setViewportSize(viewport);
    const credits=page.locator('.map-data-credits');
    assert.equal(await credits.evaluate(el=>el.open),false,'Credits start collapsed');
    assert.equal(await credits.locator('.map-attribution').isVisible(),false,'No permanent credits banner');
    for(const expanded of [false,true]){
      if(await legend.evaluate(el=>el.parentElement.open)!==expanded)await legend.click();
      await page.waitForTimeout(150);
      const a=await legend.boundingBox(),b=await panel.locator('summary').boundingBox();
      assert(a&&b&&a.y+a.height+4<=b.y,'Map and navigation summaries must never overlap');
      const box=await panel.boundingBox();
      assert(box&&box.x>=0&&box.x+box.width<=viewport.width+1&&box.y+box.height<=viewport.height+1,'Navigation stays inside the viewport');
      assert(await panel.getByRole('button',{name:'Start navigation',exact:true}).isVisible(),'Navigation actions remain reachable');
      if(expanded){
        await credits.locator('summary').click();
        await credits.locator('.map-attribution').waitFor({state:'visible'});
        assert(await credits.locator('a').count()>0,'Full linked attribution remains available');
        assert(await credits.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))<=11,'Credits stay compact');
        await credits.locator('summary').click();
      }
    }
    if(await legend.evaluate(el=>el.parentElement.open))await legend.click();
    await page.screenshot({path:join(output,`navigation-preview-${viewport.width}x${viewport.height}.png`)});
  }
  await page.setViewportSize({width:390,height:844});
  await start.click();await panel.getByRole('button',{name:'Recenter',exact:true}).waitFor();
  assert.equal(await page.locator('[data-map-renderer="maplibre"]:not([hidden])').count(),1);
  await page.screenshot({path:join(output,'navigation-active-mobile.png')});
  await panel.getByRole('button',{name:'Stop navigation',exact:true}).click();
  await panel.getByRole('button',{name:'Calculate route',exact:true}).waitFor();
  assert.equal(await panel.getByRole('button',{name:'Recenter',exact:true}).count(),0);
  await panel.locator('summary').click();assert.equal(await panel.evaluate(element=>element.open),false);
  functional.push('compiled workspace: nonoverlapping controls in portrait, landscape and desktop; small collapsed in-menu credits; offline map endpoint selection without geology, route preview, mobile panel, foreground guidance, recenter and stop; synthetic authorized API, real Ferrostar runtime');
}

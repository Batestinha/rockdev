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
  await page.setViewportSize({width:390,height:844});
  const box=await panel.boundingBox();assert(box&&box.x>=0&&box.x+box.width<=390&&box.height<500,'Navigation fits a narrow screen');
  await page.screenshot({path:join(output,'navigation-preview-mobile.png')});
  await start.click();await panel.getByRole('button',{name:'Recenter',exact:true}).waitFor();
  assert.equal(await page.locator('[data-map-renderer="maplibre"]:not([hidden])').count(),1);
  await page.screenshot({path:join(output,'navigation-active-mobile.png')});
  await panel.getByRole('button',{name:'Stop navigation',exact:true}).click();
  await panel.getByRole('button',{name:'Calculate route',exact:true}).waitFor();
  assert.equal(await panel.getByRole('button',{name:'Recenter',exact:true}).count(),0);
  await panel.locator('summary').click();assert.equal(await panel.evaluate(element=>element.open),false);
  functional.push('compiled workspace: offline map endpoint selection without geology, route preview, mobile panel, foreground guidance, recenter and stop; synthetic authorized API, real Ferrostar runtime');
}

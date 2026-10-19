import assert from 'node:assert/strict';

/** Credits live inside Map & layers; closed details reserve no map-edge band. */
export async function workspaceCreditGeometry(page){
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return page.evaluate(()=>{
    const credits=document.querySelector('.map-data-credits'),legend=document.querySelector('.rockdev-map-legend');
    if(!credits||!legend)throw Error('Workspace credits and controls are required');
    const cesium=credits.querySelector('.cesium-map-credits:not([hidden])');
    const content=cesium??credits.querySelector('.map-attribution');
    if(!content)throw Error('Attribution content is required');
    const frame=credits.closest('.rockdev-map-frame'),a=credits.getBoundingClientRect(),b=legend.getBoundingClientRect();
    const fab=document.querySelector('.workspace-bottom-navigation')??document.querySelector('.workspace-mobile-propose-fab'),f=fab?.getBoundingClientRect();
    const overlap=(x,y)=>Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))*Math.max(0,Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top));
    const visibleFab=f&&f.width>0&&f.height>0&&getComputedStyle(fab).visibility!=='hidden'?f:null;
    const expanded=legend.open&&credits.open;
    return {expanded,menuOpen:legend.open,creditsOpen:credits.open,insideMenu:legend.contains(credits),
      oneFooter:document.querySelectorAll('.map-data-credits').length===1&&(!cesium||cesium.querySelectorAll('.cesium-widget-credits').length===1),
      contentVisible:content.getBoundingClientRect().height>0&&expanded,
      height:a.height,fontSize:parseFloat(getComputedStyle(content).fontSize),text:content.textContent,
      links:content.querySelectorAll('a').length,images:[...content.querySelectorAll('img')].map(img=>({loaded:img.complete&&img.naturalWidth>0})),
      fitsWidth:!expanded||content.scrollWidth<=legend.clientWidth+1,
      withinViewport:b.left>=-1&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1,
      fabLegendOverlap:visibleFab?overlap(b,visibleFab):0,
      footerRect:a.toJSON(),legendRect:b.toJSON(),fabRect:visibleFab?.toJSON()??null,frameRect:frame.getBoundingClientRect().toJSON(),
      reservedHeight:getComputedStyle(frame).getPropertyValue('--map-credit-height').trim(),
      compact:matchMedia('(max-width:800px), (max-width:1000px) and (max-height:500px)').matches};
  });
}
export function assertCreditGeometry(layout){
  assert(layout.oneFooter&&layout.insideMenu,'One credit section must be inside Map & layers: '+JSON.stringify(layout));
  assert.equal(layout.reservedHeight,'','Credits must not reserve a permanent map-edge band');
  assert(layout.fontSize>=11&&layout.fontSize<=12,'Credits must remain small and readable');
  assert(layout.withinViewport&&layout.fitsWidth,'Map menu and wrapped credits must fit the viewport');
  assert.equal(layout.fabLegendOverlap,0,'Field navigation must not cover Map & layers');
  assert(layout.links>0&&layout.text.trim(),'Full linked attribution must remain available');
  if(layout.expanded){assert(layout.contentVisible);assert(layout.images.every(image=>image.loaded),'Provider logos must load');}
  else assert.equal(layout.contentVisible,false,'Collapsed credits must not create a banner');
  return layout;
}

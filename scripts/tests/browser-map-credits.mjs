import assert from 'node:assert/strict';

/** Actual rendered geometry, shared by fixture and live acceptance. Inspect
 * text fragments rather than just a wrapped link's enclosing rectangle. */
export async function workspaceCreditGeometry(page){
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return page.evaluate(()=>{
    const footer=document.querySelector('.map-unified-attribution'),legend=document.querySelector('.rockdev-map-legend');
    if(!footer||!legend)throw Error('Workspace footer and controls are required');
    const cesium=footer.querySelector('.cesium-map-credits:not([hidden])');
    const text=cesium?.querySelector('.cesium-credit-textContainer')??footer.querySelector('.map-attribution');
    if(!text)throw Error('Visible attribution text is required');
    const a=footer.getBoundingClientRect(),b=legend.getBoundingClientRect(),frame=footer.parentElement;
    const overlap=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
    const fab=document.querySelector('.workspace-mobile-propose-fab'),f=fab?.getBoundingClientRect();
    const visibleFab=f&&f.width>0&&f.height>0&&getComputedStyle(fab).visibility!=='hidden'?f:null;
    const clipped=[],coveredLinks=[];let fragments=0;
    const inspect=(rect,element,label)=>{
      if(rect.width<=0||rect.height<=0)return;fragments++;
      if(rect.left<a.left-1||rect.right>a.right+1||rect.top<a.top-1||rect.bottom>a.bottom+1)clipped.push(label);
      const link=element.closest('a');
      if(link&&!link.contains(document.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2)))coveredLinks.push(label);
    };
    const walker=document.createTreeWalker(cesium??text,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const node=walker.currentNode;if(!node.textContent.trim())continue;
      const range=document.createRange();range.selectNodeContents(node);
      for(const rect of range.getClientRects())inspect(rect,node.parentElement,node.textContent.trim().slice(0,100));
    }
    const images=[...(cesium??text).querySelectorAll('img')].filter(img=>img.getBoundingClientRect().width>0).map(img=>{
      inspect(img.getBoundingClientRect(),img,img.alt||'provider logo');return {alt:img.alt,loaded:img.complete&&img.naturalWidth>0};
    });
    return {visible:a.width>0&&a.height>0,oneFooter:document.querySelectorAll('.map-unified-attribution').length===1&&
        (!cesium||cesium.querySelectorAll('.cesium-widget-credits').length===1),
      clear:b.bottom+4<=a.top,overlap:overlap(a,b),fabOverlap:visibleFab?overlap(a,visibleFab):0,
      fabLegendOverlap:visibleFab?overlap(b,visibleFab):0,
      withinViewport:a.left>=-1&&a.right<=innerWidth+1&&a.top>=0&&a.bottom<=innerHeight+1,
      height:a.height,fontSize:parseFloat(getComputedStyle(text).fontSize),text:text.textContent,
      footerRect:a.toJSON(),legendRect:b.toJSON(),fabRect:visibleFab?.toJSON()??null,frameRect:frame.getBoundingClientRect().toJSON(),
      reservedHeight:getComputedStyle(frame).getPropertyValue('--map-credit-height'),
      compact:matchMedia('(max-width:800px), (max-width:1000px) and (max-height:500px)').matches,
      fragments,clipped,coveredLinks,images};
  });
}

export function assertCreditGeometry(layout){
  assert(layout.visible&&layout.oneFooter&&layout.clear&&layout.withinViewport,'Credits must remain visible and clear of controls: '+JSON.stringify(layout));
  assert(layout.fontSize>=11&&layout.fontSize<=12,'Required credits must remain readable: '+JSON.stringify(layout));
  assert(layout.height<=(layout.compact?96:48),'Credit footer must not take over the map: '+JSON.stringify(layout));
  assert.equal(layout.fabOverlap,0,'Propose must not cover attribution: '+JSON.stringify(layout));
  assert.equal(layout.fabLegendOverlap,0,'Propose must not cover Map & layers: '+JSON.stringify(layout));
  assert(layout.fragments>0&&layout.images.every(image=>image.loaded),'Credit text and logos must be rendered');
  assert.deepEqual(layout.clipped,[],'Credit text and logos must not be clipped');
  assert.deepEqual(layout.coveredLinks,[],'Every credit link must remain unobstructed');
  return layout;
}

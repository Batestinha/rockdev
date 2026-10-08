import type {Cesium3DTileset,Scene} from 'cesium';

/** Cesium's clamped labels query the same surface separately for every glyph.
 * Share exact, synchronous queries only within one scene phase. Never reuse a
 * height across tile traversal/render boundaries, camera frames or scenes.
 * This is display-only navigation state, not retained terrain/evidence data. */
export function shareCesiumFrameHeights(tileset:Cesium3DTileset,scene:Scene){
  const original=tileset.getHeight,heights=new Map<string,number|undefined>();
  const clear=()=>heights.clear();
  const remove=[scene.preUpdate.addEventListener(clear),scene.preRender.addEventListener(clear),
    scene.postRender.addEventListener(clear)];
  const getHeight:Cesium3DTileset['getHeight']=function(this:Cesium3DTileset,point,queryScene){
    if(queryScene!==scene)return original.call(this,point,queryScene);
    const key=point.longitude+','+point.latitude+','+point.height;
    if(heights.has(key))return heights.get(key);
    const height=original.call(this,point,queryScene);
    if(heights.size<4096)heights.set(key,height);
    return height;
  };
  tileset.getHeight=getHeight;
  return ()=>{remove.forEach(dispose=>dispose());clear();
    if(!tileset.isDestroyed()&&tileset.getHeight===getHeight)tileset.getHeight=original;};
}

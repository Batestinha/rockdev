import {Cartesian3,IntersectionTests,type BoundingSphere,type Cesium3DTileset,type Ray} from 'cesium';

type Frame={mode?:number;verticalExaggeration?:number;context?:{webgl2?:boolean}};
type Tile={parent?:Tile;refine:number;_selectionDepth:number;contentBoundingVolume:{boundingSphere:BoundingSphere};
  content?:{pick:(ray:Ray,frame:Frame,result:Cartesian3)=>Cartesian3|undefined}};
type Pick=(ray:Ray,frame:Frame,result?:Cartesian3)=>Cartesian3|undefined;
type NativeTiles={pick:Pick;_selectedTiles:Tile[];isSkippingLevelOfDetail:boolean;hasMixedContent:boolean;_enablePick:boolean};

/** Cesium 1.146 draws a selected replacement child over its selected ancestor
 * using stencil depth, even when the coarse ancestor is physically nearer.
 * Its CPU picker instead returns the first bounding-sphere candidate. Match the
 * displayed replacement hierarchy for mixed LOD queries; keep native triangle
 * intersection, transforms and the caller's bounded collision reader intact.
 * No provider geometry leaves the existing transient display cache. */
export function retainCesiumRefinementPicking(tileset:Cesium3DTileset){
  const target=tileset as unknown as NativeTiles,original=target.pick;
  const scratch=new Cartesian3();
  const pick:Pick=function(ray,frame,result){
    if(!target.isSkippingLevelOfDetail||!target.hasMixedContent)return original.call(tileset,ray,frame,result);
    if(!frame.context?.webgl2&&!target._enablePick)return undefined;
    const candidates=target._selectedTiles.filter(tile=>tile.content&&
      IntersectionTests.raySphere(ray,tile.contentBoundingVolume.boundingSphere));
    // Children precede selected ancestors, as in the native stencil traversal.
    candidates.sort((a,b)=>b._selectionDepth-a._selectionDepth);
    const covered=new Set<Tile>();let nearest=Infinity,hit=false;
    for(const tile of candidates){
      if(covered.has(tile))continue;
      const point=tile.content!.pick(ray,frame,scratch);
      if(!point)continue;
      // A child masks only replacement ancestors it actually intersects. A
      // bounding-volume overlap alone must not erase holes or adjacent terrain.
      for(let parent=tile.parent;parent&&parent.refine===1;parent=parent.parent)covered.add(parent);
      const distance=Cartesian3.distanceSquared(ray.origin,point);
      if(distance<nearest){nearest=distance;result=Cartesian3.clone(point,result);hit=true;}
    }
    return hit?result:undefined;
  };
  target.pick=pick;
  return()=>{if(!tileset.isDestroyed()&&target.pick===pick)target.pick=original;};
}

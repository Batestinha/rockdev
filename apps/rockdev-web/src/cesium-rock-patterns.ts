import {Cartesian2,Cartesian3,ClassificationType,Color,GeometryInstance,GroundPrimitive,Material,MaterialAppearance,
  PolygonGeometry,PolygonHierarchy,PrimitiveCollection,type Viewer} from 'cesium';
import {rockPatternCanvas,rockPatternId} from './rock-type-pattern.js';
import type {ThematicFeature} from './thematic-features.js';

type Pattern=ThematicFeature&{geometry:GeoJSON.Polygon|GeoJSON.MultiPolygon;rockTypeIds:readonly string[]};
const position=(coordinate:readonly number[])=>Cartesian3.fromDegrees(coordinate[0]!,coordinate[1]!);

export function isRockPatternFeature(f:ThematicFeature):f is Pattern{
  return !!f.mixed&&!!f.rockTypeIds?.length&&f.opacity>0&&(f.geometry.type==='Polygon'||f.geometry.type==='MultiPolygon');
}

/** Mixed rock-type stripes, drawn as unlit classification on the 3D tiles.
 * Entity image materials use a lit MaterialAppearance, which shades the
 * stripes by sun angle and slope; the 2D legend colours need flat shading. */
export class CesiumRockPatternFills {
  private readonly root=new PrimitiveCollection({destroyPrimitives:true});
  private current:PrimitiveCollection|undefined;
  private pending:PrimitiveCollection|undefined;
  private signature='';
  private readonly canvases=new Map<string,HTMLCanvasElement>();
  private readonly removeListener:()=>void;
  constructor(private readonly viewer:Viewer){
    viewer.scene.groundPrimitives.add(this.root);
    // Geology is the lowest dataset overlay (stack 0); keep it beneath the
    // entity-drawn land layers and workspace footprints.
    viewer.scene.groundPrimitives.lowerToBottom(this.root);
    this.removeListener=viewer.scene.postRender.addEventListener(()=>this.swapWhenReady());
  }
  static supported(viewer:Viewer){
    try{return GroundPrimitive.isSupported(viewer.scene)&&GroundPrimitive.supportsMaterials(viewer.scene);}catch{return false;}
  }
  /** Primitives awaiting their first ready frame; exposed for tests. */
  get pendingPrimitives(){return this.pending;}
  sync(features:readonly ThematicFeature[]){
    const patterns=features.filter(isRockPatternFeature);
    const signature=JSON.stringify(patterns.map(f=>[f.key,f.opacity,f.highlight,f.stack,f.rockTypeIds]));
    if(signature===this.signature)return;this.signature=signature;
    if(this.pending){this.root.remove(this.pending);this.pending=undefined;}
    const groups=new Map<string,{types:readonly string[];opacity:number;instances:GeometryInstance[]}>();
    for(const f of patterns){
      const key=rockPatternId(f.rockTypeIds)+'@'+f.opacity;let group=groups.get(key);
      if(!group)groups.set(key,group={types:f.rockTypeIds,opacity:f.opacity,instances:[]});
      for(const rings of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates){
        if((rings[0]?.length??0)<4)continue;
        group.instances.push(new GeometryInstance({geometry:new PolygonGeometry({
          polygonHierarchy:new PolygonHierarchy(rings[0]!.map(position),rings.slice(1).map(ring=>new PolygonHierarchy(ring.map(position)))),
          vertexFormat:MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat})}));
      }
    }
    const next=new PrimitiveCollection({destroyPrimitives:true});
    for(const group of groups.values()){
      if(!group.instances.length)continue;
      const id=rockPatternId(group.types);let image=this.canvases.get(id);
      if(!image){image=rockPatternCanvas(group.types);this.canvases.set(id,image);}
      next.add(new GroundPrimitive({geometryInstances:group.instances,classificationType:ClassificationType.CESIUM_3D_TILE,
        allowPicking:false,asynchronous:true,
        appearance:new MaterialAppearance({flat:true,translucent:true,material:Material.fromType('Image',{
          image,repeat:new Cartesian2(32,32),color:Color.WHITE.withAlpha(group.opacity)})})}));
    }
    if(!next.length){if(this.current)this.root.remove(this.current);this.current=undefined;next.destroy();this.viewer.scene.requestRender();return;}
    // Retire the previous stripes only once the replacement can draw, so a
    // viewport refresh does not blink the geology layer.
    this.pending=next;this.root.add(next);this.viewer.scene.requestRender();
  }
  private swapWhenReady(){
    const pending=this.pending;if(!pending)return;
    for(let i=0;i<pending.length;i++)if(!(pending.get(i) as GroundPrimitive).ready){this.viewer.scene.requestRender();return;}
    if(this.current)this.root.remove(this.current);
    this.current=pending;this.pending=undefined;this.viewer.scene.requestRender();
  }
  destroy(){
    this.removeListener();this.canvases.clear();
    if(!this.viewer.isDestroyed())this.viewer.scene.groundPrimitives.remove(this.root);
    this.current=this.pending=undefined;
  }
}

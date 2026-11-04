import {Cartesian3,Cartographic,ConstantPositionProperty,type Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';

type Anchor={point:Cartographic;position:ConstantPositionProperty;pending:boolean};
/** One terrain anchor per symbol position, not per label glyph. Native glyph
 * clamping registers thousands of callbacks (including pooled hidden glyphs).
 * Keep symbols fixed during gestures and refine them in small idle tasks. */
export class CesiumSurfaceAnchors {
  private readonly anchors=new Map<string,Anchor>();
  private readonly owners=new Map<string,Set<string>>();
  private current=new Set<string>();
  private moving=false;
  private active=true;
  private timer:ReturnType<typeof setTimeout>|undefined;
  private destroyed=false;
  private sampled=false;
  /** Called once a run of height sampling has finished and something moved. */
  onSettled:(()=>void)|undefined;
  private readonly remove:(()=>void)[];
  constructor(private readonly viewer:Viewer,private readonly getHeight:(point:Cartographic)=>number|undefined){
    this.remove=[observeCesiumCameraMotion(viewer,moving=>{this.moving=moving;if(moving)this.cancel();else this.refine();})];
  }
  begin(owner:string){this.current=new Set();this.owners.set(owner,this.current);}
  at(coordinate:readonly number[],owner?:string){
    const key=coordinate[0]+','+coordinate[1];(owner?this.owners.get(owner)??this.current:this.current).add(key);
    let anchor=this.anchors.get(key);
    if(!anchor){anchor={point:Cartographic.fromDegrees(coordinate[0]!,coordinate[1]!),
      position:new ConstantPositionProperty(),pending:true};this.anchors.set(key,anchor);}
    // An undefined position keeps the native visualizer hidden until sampled.
    return {position:anchor.position};
  }
  end(){
    const used=new Set([...this.owners.values()].flatMap(owner=>[...owner]));
    for(const key of this.anchors.keys())if(!used.has(key))this.anchors.delete(key);
    this.schedule();
  }
  /** Samples anchors added outside a begin/end pass. */
  sampleAdded(){this.schedule();}
  refine(){for(const anchor of this.anchors.values())anchor.pending=true;this.schedule();}
  setActive(active:boolean){this.active=active;if(active)this.refine();else this.cancel();}
  private cancel(){clearTimeout(this.timer);this.timer=undefined;}
  private schedule(){
    if(this.destroyed||!this.active||this.moving||this.timer!==undefined||!this.anchors.size)return;
    this.timer=setTimeout(()=>{this.timer=undefined;this.sample();},32);
  }
  private sample(){
    const v=this.viewer;if(this.destroyed||v.isDestroyed()||!this.active||this.moving)return;
    if(!v.useDefaultRenderLoop||document.hidden)return;
    const start=performance.now();let remaining=false,changed=false,samples=0;
    for(const anchor of this.anchors.values()){
      if(!anchor.pending)continue;
      // At most one expensive sample beyond a 4 ms budget. Give input and the
      // renderer a turn between batches; never rescan every glyph on a drag.
      if(samples>=2||performance.now()-start>=4){remaining=true;break;}
      samples++;
      anchor.pending=false;
      const height=this.getHeight(anchor.point);
      if(height===undefined||!Number.isFinite(height)||height < -1000||height > 10000)continue;
      anchor.position.setValue(Cartesian3.fromRadians(anchor.point.longitude,anchor.point.latitude,height));
      changed=true;
    }
    if(changed){this.sampled=true;v.scene.requestRender();}
    if(remaining)this.schedule();
    else if(this.sampled){this.sampled=false;this.onSettled?.();}
  }
  destroy(){this.destroyed=true;this.cancel();this.remove.forEach(remove=>remove());this.anchors.clear();this.owners.clear();}
}

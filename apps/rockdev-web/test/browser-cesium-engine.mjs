// Test-only wrapper: the production renderer still uses the real pinned engine.
export * from 'cesium-test-engine';
import {Viewer as RealViewer,Cesium3DTileset as RealTileset,Cartesian2,Cartesian3,SceneTransforms,Cartographic,Math as CMath,Matrix4,CustomDataSource,HeightReference,HeadingPitchRange} from 'cesium-test-engine';
export class Cesium3DTileset extends RealTileset {
  static async fromUrl(...args){
    try{
      const result=await RealTileset.fromUrl(...args);
      const nativeHeight=result.getHeight;
      window.cesiumFixture.compareCollisionHeights=()=>{
        const v=window.cesiumFixture.viewers[0];let compared=0,hits=0,maxError=0;
        for(let i=0;i<40;i++){
          const p=Cartographic.fromDegrees(-9.154+(i%8)*.001,38.747+Math.floor(i/8)*.001);
          const native=nativeHeight.call(result,p,v.scene),accelerated=result.getHeight(p,v.scene);
          if((native===undefined)!==(accelerated===undefined))return {exact:false,compared,hits,maxError};
          if(native!==undefined){hits++;maxError=Math.max(maxError,Math.abs(native-accelerated));}compared++;
        }return {exact:maxError===0,compared,hits,maxError};
      };
      // Model a continuously refining live stream: startup must use a rendered
      // surface, not wait for the all-detail initialTilesLoaded notification.
      result.initialTilesLoaded.raiseEvent=()=>{window.cesiumFixture.suppressedRefinementReady=true;};
      window.cesiumFixture.tilesets=(window.cesiumFixture.tilesets??[]).concat(result);
      window.cesiumFixture.facadePixel=()=>new Promise(resolve=>{
        const v=window.cesiumFixture.viewers[0],remove=v.scene.postRender.addEventListener(()=>{
          remove();const world=Matrix4.multiplyByPoint(result.root.transform,new Cartesian3(380,150,150),new Cartesian3());
          const point=SceneTransforms.worldToWindowCoordinates(v.scene,world),gl=v.canvas.getContext('webgl2'),pixel=new Uint8Array(4);
          if(!point||point.x<0||point.y<0||point.x>=v.canvas.clientWidth||point.y>=v.canvas.clientHeight)return resolve(null);
          gl.readPixels(Math.floor(point.x*v.canvas.width/v.canvas.clientWidth),v.canvas.height-1-Math.floor(point.y*v.canvas.height/v.canvas.clientHeight),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          resolve([...pixel]);
        });v.scene.requestRender();
      });
      window.cesiumFixture.probeCollisionBufferReads=()=>{
        const v=window.cesiumFixture.viewers[0],gl=v.canvas.getContext('webgl2'),original=gl.getBufferSubData;
        let reads=0;const heights=[];
        gl.getBufferSubData=function(...args){reads++;return original.apply(this,args);};
        try{for(let i=0;i<135;i++)heights.push(result.getHeight(Cartographic.fromDegrees(-9.15+i*1e-7,38.75),v.scene));}
        finally{gl.getBufferSubData=original;}
        return {reads,queries:heights.length,exact:heights.every(height=>height!==undefined&&Math.abs(height-100)<3)};
      };
      window.cesiumFixture.probeLabelHeightWork=async()=>{
        const v=window.cesiumFixture.viewers[0],source=new CustomDataSource('Owned label-height regression'),original=result.pick;
        let calls=0,maxCalls=0,frames=0;
        const reset=v.scene.preUpdate.addEventListener(()=>{calls=0;});
        result.pick=function(...args){calls++;maxCalls=Math.max(maxCalls,calls);return original.apply(this,args);};
        try{
          for(let i=0;i<40;i++)source.entities.add({id:'height-probe-'+i,position:Cartesian3.fromDegrees(-9.15,38.75),
            label:{text:'A long surface-clamped label with many separate glyphs',heightReference:HeightReference.CLAMP_TO_GROUND}});
          await v.dataSources.add(source);
          await new Promise(resolve=>{const remove=v.scene.postRender.addEventListener(()=>{
            if(++frames===8){remove();resolve();}else v.scene.requestRender();
          });v.scene.requestRender();});
          return {maxMeshScansPerFrame:maxCalls,frames,collision:result.enableCollision&&v.scene.screenSpaceCameraController.enableCollisionDetection};
        }finally{reset();result.pick=original;v.dataSources.remove(source,true);v.scene.requestRender();}
      };
      result.tileFailed.addEventListener(error=>window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(String(error.message)));
      return result;
    }catch(error){window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(String(error));throw error;}
  }
}
export class Viewer extends RealViewer {
  destroy(...args){window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(new Error('Fixture viewer destroyed').stack);return super.destroy(...args);}
  constructor(...args){super(...args);window.cesiumFixture.viewers.push(this);
    const controller=this.scene.screenSpaceCameraController,nativeUpdate=controller.update,
      nativeDepth=this.scene.pickPositionWorldCoordinates;let probe;
    controller.update=function(...args){if(probe)return this._scene.pickPositionWorldCoordinates(probe,new Cartesian3());return nativeUpdate.apply(this,args);};
    window.cesiumFixture.compareCameraRays=()=>{
      const tile=window.cesiumFixture.tilesets[0],scene=this.scene,gl=this.canvas.getContext('webgl2'),read=gl.readPixels;
      let reads=0,hits=0,maxError=0,compared=0,meshDepthReads=0,fallbacks=0,fallbackDepthReads=0;
      const outcome=exact=>({exact,compared,hits,maxError,meshDepthReads,fallbacks,fallbackDepthReads});
      gl.readPixels=function(...args){reads++;return read.apply(this,args);};
      try{
        for(let i=0;i<40;i++){
          probe=new Cartesian2(this.canvas.clientWidth*(.2+(i%8)*.075),this.canvas.clientHeight*(.35+Math.floor(i/8)*.08));
          const native=tile.pick(this.camera.getPickRay(probe),scene._frameState,new Cartesian3());
          // A no-mesh-hit ray deliberately retains native depth fallback.
          // Compare that fallback too, rather than assuming every sky/gap ray
          // must be undefined. Only actual mesh hits prohibit depth readbacks.
          const expected=native??nativeDepth.call(scene,probe,new Cartesian3()),before=reads,
            accelerated=controller.update();
          if(native){hits++;meshDepthReads+=reads-before;}
          else{fallbacks++;fallbackDepthReads+=reads-before;}
          if((expected===undefined)!==(accelerated===undefined))return outcome(false);
          if(expected)maxError=Math.max(maxError,Cartesian3.distance(expected,accelerated));compared++;
        }
        return outcome(maxError===0);
      }finally{probe=undefined;gl.readPixels=read;}
    };
    window.cesiumFixture.setPitch=degrees=>{
      const target=this.scene.pickPosition(new Cartesian2(this.canvas.clientWidth/2,this.canvas.clientHeight/2));
      if(!target)throw Error('Fixture pitch requires a real surface');
      const range=Cartesian3.distance(this.camera.positionWC,target);
      this.camera.lookAt(target,new HeadingPitchRange(this.camera.heading,-CMath.toRadians(degrees),range));
      this.camera.lookAtTransform(Matrix4.IDENTITY);this.scene.requestRender();
    };
    this.scene.renderError.addEventListener((_scene,error)=>{
      window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(String(error?.stack??error));
    });
    window.cesiumFixture.project=(lng,lat,height=100)=>{
      const p=SceneTransforms.worldToWindowCoordinates(this.scene,Cartesian3.fromDegrees(lng,lat,height));
      const r=this.canvas.getBoundingClientRect();return p?{x:p.x+r.left,y:p.y+r.top}:null;
    };
    window.cesiumFixture.drill=(lng,lat,height=100)=>{
      const p=SceneTransforms.worldToWindowCoordinates(this.scene,Cartesian3.fromDegrees(lng,lat,height));
      const result=this.scene.drillPick(p,32).map(value=>value.id?.id??value.id??null);this.scene.requestRender();return result;
    };
    window.cesiumFixture.pick=(x,y)=>{
      const p=this.scene.pickPosition(new Cartesian2(x,y));if(!p)return null;
      const c=Cartographic.fromCartesian(p);return [CMath.toDegrees(c.longitude),CMath.toDegrees(c.latitude),c.height];
    };
  }
}

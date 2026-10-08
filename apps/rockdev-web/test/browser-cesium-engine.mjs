// Test-only wrapper: the production renderer still uses the real pinned engine.
export * from 'cesium-test-engine';
import {Viewer as RealViewer,Cesium3DTileset as RealTileset,Cartesian2,Cartesian3,SceneTransforms,Cartographic,Math as CMath} from 'cesium-test-engine';
export class Cesium3DTileset extends RealTileset {
  static async fromUrl(...args){
    try{
      const result=await RealTileset.fromUrl(...args);
      // Model a continuously refining live stream: startup must use a rendered
      // surface, not wait for the all-detail initialTilesLoaded notification.
      result.initialTilesLoaded.raiseEvent=()=>{window.cesiumFixture.suppressedRefinementReady=true;};
      window.cesiumFixture.tilesets=(window.cesiumFixture.tilesets??[]).concat(result);
      result.tileFailed.addEventListener(error=>window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(String(error.message)));
      return result;
    }catch(error){window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(String(error));throw error;}
  }
}
export class Viewer extends RealViewer {
  destroy(...args){window.cesiumFixture.diagnostics=(window.cesiumFixture.diagnostics??[]).concat(new Error('Fixture viewer destroyed').stack);return super.destroy(...args);}
  constructor(...args){super(...args);window.cesiumFixture.viewers.push(this);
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

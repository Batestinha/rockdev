import {SceneTransforms,ConstantProperty,type Viewer,type CustomDataSource} from 'cesium';
/** Hide lower-priority source symbols at their own anchors. Never move or merge
 * place names into a cluster centroid. The shared selector bounds this to 250. */
export function retainOsmLabelCollisions(viewer:Viewer,source:CustomDataSource){
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
  return viewer.scene.preRender.addEventListener(()=>{
    if(!context)return;
    const occupied:{left:number;right:number;top:number;bottom:number}[]=[],time=viewer.clock.currentTime;
    for(const entity of [...source.entities.values].sort((a,b)=>Number(a.properties?.osmPriority?.getValue(time)??100)-Number(b.properties?.osmPriority?.getValue(time)??100)||String(a.properties?.osmIdentity?.getValue(time)??a.id).localeCompare(String(b.properties?.osmIdentity?.getValue(time)??b.id)))){
      if(!entity.label&&!entity.billboard)continue;
      const position=entity.position?.getValue(time),point=position?SceneTransforms.worldToWindowCoordinates(viewer.scene,position):undefined;
      let visible=Boolean(point&&point.x>=0&&point.y>=0&&point.x<=viewer.canvas.clientWidth&&point.y<=viewer.canvas.clientHeight);
      if(visible&&point){
        context.font=entity.label?.font?.getValue(time)??'600 16px "Noto Sans"';
        const lines=String(entity.label?.text?.getValue(time)??'').split('\n');
        const width=entity.label?Math.min(260,Math.max(...lines.map(line=>context.measureText(line).width)))+8:24,height=entity.label?lines.length*21+6:24;
        const bounds={left:point.x-width/2,right:point.x+width/2,top:point.y-height/2,bottom:point.y+height/2};
        visible=!occupied.some(box=>box.left<bounds.right&&box.right>bounds.left&&box.top<bounds.bottom&&box.bottom>bounds.top);
        if(visible)occupied.push(bounds);
      }
      for(const graphics of [entity.label,entity.billboard])if(graphics&&graphics.show?.getValue(time)!==visible)graphics.show=new ConstantProperty(visible);
    }
  });
}

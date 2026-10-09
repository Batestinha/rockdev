import assert from 'node:assert/strict';
import {firefoxSession} from './firefox-graphics-probe.mjs';
const ports=new WeakMap();
export const registerFirefoxPointer=(page,port)=>{if(port)ports.set(page,port);};
/** Standard WebDriver timed actions on this task's own Firefox. One timed
 * gesture avoids a driver/content/compositor round trip before every sample.
 * No DOM-dispatched input or camera mutation. Diagnostic until qualified. */
export async function firefoxPointerActions(page){
  const port=ports.get(page);assert(Number.isInteger(port),'Owned Firefox session port required');
  const {command,close}=await firefoxSession(port);
  try{
    const response=await command('WebDriver:GetWindowHandles'),handles=response.value??response;
    let selected;
    for(const handle of handles){
      await command('WebDriver:SwitchToWindow',{handle,focus:true});
      const probe=await command('WebDriver:ExecuteScript',{script:'return typeof window.__rockdevPanProbe === "object";',args:[],newSandbox:false,sandbox:null});
      if(probe.value){assert(!selected,'More than one instrumented test window');selected=handle;}
    }
    assert(selected,'Only the instrumented owned page may receive input');
    await command('WebDriver:SwitchToWindow',{handle:selected,focus:true});
    return {kind:'marionette-w3c-diagnostic',dispose:close,up:async()=>command('WebDriver:ReleaseActions'),
      drag:async({from,to,y,rotation,round,buttonDwellMs})=>{
        const move=(x,y,duration)=>({type:'pointerMove',origin:'viewport',x:Math.round(x),y:Math.round(y),duration});
        const button=rotation?1:0,actions=[move(from,y,0),{type:'pointerDown',button},{type:'pause',duration:buttonDwellMs}];
        for(let step=1;step<=45;step++)actions.push(move(from+(to-from)*step/45,
          y+(rotation?(round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12),17));
        actions.push({type:'pointerUp',button});
        await command('WebDriver:PerformActions',{actions:[{type:'pointer',id:'rockdev-navigation-mouse',parameters:{pointerType:'mouse'},actions}]});
      }};
  }catch(error){await close();throw error;}
}

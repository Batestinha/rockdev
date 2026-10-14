import assert from 'node:assert/strict';
import {firefoxSession} from './firefox-graphics-probe.mjs';
const ports=new WeakMap();
export const registerFirefoxPointer=(page,port)=>{if(port)ports.set(page,port);};
export const hasFirefoxPointer=page=>ports.has(page);
/** Standard WebDriver timed actions on this task's own Firefox. One timed
 * gesture avoids a driver/content/compositor round trip before every sample.
 * No DOM-dispatched input or camera mutation. Diagnostic until qualified. */
export async function firefoxPointerActions(page,{nativeStream=false,shiftKey=false,button:requestedButton}={}){
  assert(requestedButton===undefined||['left','middle'].includes(requestedButton));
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
    if(nativeStream){
      const chrome=async(name,parameters)=>{
        await command('Marionette:SetContext',{value:'chrome'});
        try{return await command(name,parameters);}finally{await command('Marionette:SetContext',{value:'content'});}
      };
      const up=()=>chrome('WebDriver:ExecuteScript',{script:'window.__rockdevNativePointer?.release();return true;',args:[],newSandbox:false,sandbox:null});
      return {kind:'firefox-native-60hz-v1',dispose:close,up,
        drag:async({from,to,y,rotation,round,buttonDwellMs})=>{
          const result=await chrome('WebDriver:ExecuteAsyncScript',{script:`
            const [gesture,done]=arguments,win=window,browser=win.gBrowser.selectedBrowser;
            const rect=browser.getBoundingClientRect(),button=gesture.button==='middle'?1:0,buttons=button===1?4:1;
            const wait=ms=>new Promise(resolve=>win.setTimeout(resolve,ms)),sent=[];
            let x=gesture.from,y=gesture.y,held=false;
            const send=(type,x,y,buttons,callback)=>{
              if(win.gBrowser.selectedBrowser!==browser)throw Error('Owned browser selection changed');
              if(x<0||y<0||x>rect.width||y>rect.height)throw Error('Pointer outside owned browser');
              win.synthesizeMouseEvent(type,Math.floor(x)+rect.left,Math.floor(y)+rect.top,
                {identifier:win.windowUtils.DEFAULT_MOUSE_POINTER_ID,button:type==='mousemove'?0:button,
                  buttons,clickCount:type==='mousemove'?0:1,modifiers:gesture.shiftKey?win.windowUtils.MODIFIER_SHIFT:0,pressure:0,inputSource:win.MouseEvent.MOZ_SOURCE_MOUSE},
                {isDOMEventSynthesized:true,isWidgetEventSynthesized:false,isAsyncEnabled:true,toWindow:true},callback);
            };
            const release=()=>{if(held){held=false;send('mouseup',x,y,0);}delete win.__rockdevNativePointer;};
            win.__rockdevNativePointer={release};
            (async()=>{
              await new Promise(resolve=>send('mousemove',x,y,0,resolve));
              held=true;await new Promise(resolve=>send('mousedown',x,y,buttons,resolve));
              if(gesture.buttonDwellMs)await wait(gesture.buttonDwellMs);
              const started=win.performance.now(),lateness=[];
              for(let step=1;step<=45;step++){
                const due=started+step*(1000/60),remaining=due-win.performance.now();if(remaining>0)await wait(remaining);
                x=gesture.from+(gesture.to-gesture.from)*step/45;
                y=gesture.y+(gesture.rotation?(gesture.round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12);
                const at=win.performance.now();lateness.push(Math.max(0,at-due));
                sent.push({x:Math.floor(x),y:Math.floor(y),epochMs:win.performance.timeOrigin+due,dispatchedEpochMs:win.performance.timeOrigin+at});
                send('mousemove',x,y,buttons);
              }
              await new Promise(resolve=>send('mouseup',x,y,0,resolve));held=false;delete win.__rockdevNativePointer;
              done({sent,lateness});
            })().catch(error=>{release();done({error:error.message});});
          `,args:[{from,to,y,rotation,round,buttonDwellMs,shiftKey,button:requestedButton??(rotation?'middle':'left')}],newSandbox:false,sandbox:null,scriptTimeout:15000});
          const value=result.value??result;assert(!value.error,value.error);return value;
        }};
    }
    assert(!shiftKey&&requestedButton===undefined,'Modified input requires the qualified native stream');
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

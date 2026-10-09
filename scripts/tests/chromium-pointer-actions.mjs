import assert from 'node:assert/strict';

// Canvas navigation is not HTML drag-and-drop. Playwright 1.63's left-button
// mouse.move installs utility-world drag listeners and awaits renderer work
// before each native move; middle-button moves bypass that path. Dispatch the
// same trusted Chromium mouse events directly, without those per-move probes.
// The caller still records scheduled dispatch time, awaits every acknowledgement,
// and accounts for every coalesced movement at an actual camera-changing frame.
export async function chromiumPointerActions(page,{shiftKey=false}={}){
  const session=await page.context().newCDPSession(page);
  let x=0,y=0,button='none',buttons=0,disposed=false;
  const send=type=>session.send('Input.dispatchMouseEvent',{type,x,y,button,buttons,modifiers:shiftKey?8:0,
    timestamp:(performance.timeOrigin+performance.now())/1000,
    ...(type==='mouseMoved'?{force:buttons?.5:0}:{clickCount:1})});
  const up=async()=>{
    if(disposed||!buttons)return;
    buttons=0;try{await send('mouseReleased');}finally{button='none';}
  };
  return {
    kind:'chromium-native-60hz-v1',
    async move(nextX,nextY){
      assert(!disposed&&Number.isFinite(nextX)&&Number.isFinite(nextY));
      x=nextX;y=nextY;await send('mouseMoved');
    },
    async down(options){
      assert(!disposed&&!buttons&&['left','middle'].includes(options.button));
      button=options.button;buttons=button==='left'?1:4;await send('mousePressed');
    },
    up,
    async dispose(){if(disposed)return;try{await up();}finally{disposed=true;await session.detach();}},
  };
}

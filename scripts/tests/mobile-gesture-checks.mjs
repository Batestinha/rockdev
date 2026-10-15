// Real two-finger input and geometric response checks. Camera assignment is
// used only to reset each independent case; assertions observe native frames.
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
export async function mobileGestureChecks({page,cdp,webdriver,output}){
  const setup=await page.evaluate(()=>{
    const v=window.cliffFixture?.viewer??window.__mobileDetail?.v,map=window.__mobileDetail?.map;
    const element=v?v.canvas:map,w=element.ownerDocument.defaultView;
    const offset=v?{x:0,y:0}:document.querySelector('[data-map-renderer="google-maps"] iframe').getBoundingClientRect();
    const r=element.getBoundingClientRect(),box={x:r.x+offset.x,y:r.y+offset.y,width:r.width,height:r.height};
    const xyz=p=>({x:p.x,y:p.y,z:p.z});
    const initial=v?{destination:xyz(v.camera.positionWC),orientation:{direction:xyz(v.camera.directionWC),up:xyz(v.camera.upWC)}}:
      {center:{lat:map.center.lat,lng:map.center.lng,altitude:map.center.altitude},range:map.range,heading:map.heading,tilt:map.tilt,roll:map.roll};
    const target=v?v.scene.pickPosition({x:v.canvas.clientWidth/2,y:v.canvas.clientHeight/2}):undefined;
    if(v&&!target)throw Error('A loaded central surface is required for the gesture test');
    const read=()=>v?{position:xyz(v.camera.positionWC),range:Math.hypot(v.camera.positionWC.x-target.x,v.camera.positionWC.y-target.y,v.camera.positionWC.z-target.z),heading:v.camera.heading*180/Math.PI,pitch:v.camera.pitch*180/Math.PI}:
      {position:{x:map.cameraPosition.lng*87000,y:map.cameraPosition.lat*111320,z:map.cameraPosition.altitude},range:map.range,heading:map.heading,pitch:map.tilt-90};
    let active=false,frames=[],events=[],raf;
    const frame=()=>{if(active){frames.push({at:w.performance.now(),...read()});if(frames.length>4000)throw Error('Gesture trace exceeds bound');}raf=w.requestAnimationFrame(frame);};frame();
    const input=e=>{if(active&&e.composedPath().includes(element)&&events.length<4000)events.push({type:e.type,trusted:e.isTrusted,id:e.pointerId,x:e.clientX,y:e.clientY,at:w.performance.now()});};
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel'])w.document.addEventListener(type,input,true);
    window.__gestureProof={read,start:()=>{frames=[];events=[];active=true;},stop:()=>{active=false;return {frames,events};},
      reset:()=>{active=false;if(v){v.camera.setView(initial);v.scene.requestRender();}else{map.stopCameraAnimation();Object.assign(map,initial);}},
      destroy:()=>{active=false;w.cancelAnimationFrame(raf);for(const type of ['pointerdown','pointermove','pointerup','pointercancel'])w.document.removeEventListener(type,input,true);}};
    return {box,initial:read(),zoomFactor:v?.scene.screenSpaceCameraController.zoomFactor};
  });
  const box=setup.box,cx=box.x+box.width*.5,cy=box.y+box.height*.55;
  const two=(radius,angle=0,dx=0,dy=0)=>[-1,1].map((s,id)=>({id:id+1,x:cx+dx+s*radius*Math.cos(angle),y:cy+dy+s*radius*Math.sin(angle)}));
  async function gesture(points,{stagger=true}={}){
    if(webdriver){
      const n=points.length,actions=[0,1].map(i=>({type:'pointer',id:'gesture-'+i,parameters:{pointerType:'touch'},actions:[
        {type:'pointerMove',origin:'viewport',x:Math.round(points[0][i].x),y:Math.round(points[0][i].y)},
        ...(i===0?[{type:'pointerDown',button:0},{type:'pause',duration:40}]:[{type:'pause',duration:0},{type:'pointerDown',button:0}]),
        ...points.slice(1).map(pair=>({type:'pointerMove',origin:'viewport',duration:18,x:Math.round(pair[i].x),y:Math.round(pair[i].y)})),
        ...(stagger?(i===0?[{type:'pointerUp',button:0},{type:'pause',duration:40}]:[{type:'pause',duration:40},{type:'pointerUp',button:0}]):[{type:'pointerUp',button:0}])]}));
      await webdriver.performActions(actions);return;
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points[0].slice(0,1)});await page.waitForTimeout(40);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points[0]});
    for(const pair of points.slice(1)){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pair});await page.waitForTimeout(18);}
    if(stagger){await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:points.at(-1).slice(1)});await page.waitForTimeout(40);}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  const delta=(a,b)=>((a-b+540)%360)-180;
  const result={setup,cases:[],passed:false};
  async function run(name,points,verify,repeat=1){
    await page.evaluate(()=>window.__gestureProof.reset());await page.waitForTimeout(1200);
    const before=await page.evaluate(()=>window.__gestureProof.read());await page.evaluate(()=>window.__gestureProof.start());
    for(let i=0;i<repeat;i++){if(i)await page.waitForTimeout(150);await gesture(points);}await page.waitForTimeout(700);
    const after=await page.evaluate(()=>window.__gestureProof.read()),trace=await page.evaluate(()=>window.__gestureProof.stop());
    const metrics={zoomLevels:Math.log2(before.range/after.range),pitchDelta:after.pitch-before.pitch,headingDelta:delta(after.heading,before.heading),
      pitchSpan:Math.max(...trace.frames.map(f=>f.pitch))-Math.min(...trace.frames.map(f=>f.pitch)),
      headingSpan:Math.max(...trace.frames.map(f=>delta(f.heading,before.heading)))-Math.min(...trace.frames.map(f=>delta(f.heading,before.heading))),
      trustedInputs:trace.events.filter(e=>e.trusted).length,untrustedInputs:trace.events.filter(e=>!e.trusted).length};
    const checks=verify(metrics);checks.trusted=metrics.trustedInputs>=Math.min(20,points.length*2)&&metrics.untrustedInputs===0;
    const c={name,before,after,metrics,checks,passed:Object.values(checks).every(Boolean)};result.cases.push(c);
    await writeFile(join(output,name+'-trace.json'),JSON.stringify(trace));console.log(JSON.stringify(c));
  }
  const steps=fn=>Array.from({length:41},(_,i)=>fn(i/40));
  try{
    for(const [name,angle] of [['horizontal',0],['vertical',Math.PI/2],['diagonal',Math.PI/4]])
      await run('pinch-out-'+name,steps(t=>two(40+60*t,angle)),m=>({usefulZoom:m.zoomLevels>1&&m.zoomLevels<1.7,noAccidentalTilt:Math.abs(m.pitchDelta)<2,noAccidentalRotation:Math.abs(m.headingDelta)<2}));
    await run('fast-pinch-out',Array.from({length:4},(_,i)=>two(40+60*i/3)),m=>({usefulZoom:m.zoomLevels>1&&m.zoomLevels<1.7,noAccidentalTilt:Math.abs(m.pitchDelta)<2}));
    await run('two-consecutive-pinches',steps(t=>two(40+60*t)),m=>({usefulZoom:m.zoomLevels>2.3&&m.zoomLevels<3.1,noAccidentalTilt:Math.abs(m.pitchDelta)<2}),2);
    await run('pinch-in',steps(t=>two(100-60*t)),m=>({usefulZoom:m.zoomLevels< -1&&m.zoomLevels> -1.7,noAccidentalTilt:Math.abs(m.pitchDelta)<2,noAccidentalRotation:Math.abs(m.headingDelta)<2}));
    await run('pinch-reversal',steps(t=>two(40+60*t)).concat(steps(t=>two(100-60*t)).slice(1)),m=>({reversible:Math.abs(m.zoomLevels)<.15,noAccidentalTilt:Math.abs(m.pitchDelta)<2}));
    await run('two-finger-tilt',steps(t=>two(50,0,0,80*t)),m=>({usefulTilt:Math.abs(m.pitchDelta)>15&&Math.abs(m.pitchDelta)<35,noAccidentalZoom:Math.abs(m.zoomLevels)<.2,noAccidentalRotation:Math.abs(m.headingDelta)<2}));
    await run('two-finger-horizontal',steps(t=>two(50,0,80*t,0)),m=>({usefulRotation:Math.abs(m.headingDelta)>12&&Math.abs(m.headingDelta)<40,noAccidentalZoom:Math.abs(m.zoomLevels)<.2,noAccidentalTilt:Math.abs(m.pitchDelta)<2}));
    await run('two-finger-twist',steps(t=>two(50,t*Math.PI/6)),m=>({usefulRotation:Math.abs(m.headingDelta)>20&&Math.abs(m.headingDelta)<40,noAccidentalZoom:Math.abs(m.zoomLevels)<.2,noAccidentalTilt:Math.abs(m.pitchDelta)<2}));
    await run('tilt-reversal',steps(t=>two(50,0,0,80*t)).concat(steps(t=>two(50,0,0,80-80*t)).slice(1)),m=>({responsive:m.pitchSpan>15,reversible:Math.abs(m.pitchDelta)<2,noAccidentalZoom:Math.abs(m.zoomLevels)<.2}));
    if(await page.evaluate(()=>!!window.__mobileDetail?.map)){
      // Pick a loaded cliff above the centre, before any single-finger pan can
      // accidentally clear a stale native pointer left by the multi-touch gesture.
      await page.evaluate(()=>{const m=window.__mobileDetail.map;window.__immediateGestureTaps=[];
        window.__gestureTapListener=e=>{window.__immediateGestureTaps.push(e.type);e.preventDefault();e.stopImmediatePropagation();};
        m.addEventListener('gmp-click',window.__gestureTapListener,{capture:true});});
      const y=box.y+box.height*.35;
      if(webdriver)await page.touchscreen.tap(cx,y);
      else{await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:cx,y}]});await page.waitForTimeout(80);await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
      await page.waitForTimeout(500);const taps=await page.evaluate(()=>{window.__mobileDetail.map.removeEventListener('gmp-click',window.__gestureTapListener,true);return window.__immediateGestureTaps;});
      result.cases.push({name:'immediate-native-tap-after-two-finger-release',passed:taps.length===1,taps});
      await page.screenshot({path:join(output,'immediate-gesture-tap.png')});
    }
    await page.evaluate(()=>window.__gestureProof.reset());await page.waitForTimeout(1200);
    const beforePan=await page.evaluate(()=>window.__gestureProof.read());
    if(webdriver)await page.touchscreen.drag(cx-30,cy,60,0);
    else{
      for(let i=0;i<=30;i++){await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[{id:1,x:cx-30+i*2,y:cy}]});await page.waitForTimeout(20);}
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    await page.waitForTimeout(700);const afterPan=await page.evaluate(()=>window.__gestureProof.read());
    const panDistance=Math.hypot(...['x','y','z'].map(k=>afterPan.position[k]-beforePan.position[k]));
    result.cases.push({name:'single-finger-pan-after-multi-touch',passed:panDistance>.5,panDistance});
    if(await page.evaluate(()=>!!window.__mobileDetail?.map)){
      await page.evaluate(()=>{const m=window.__mobileDetail.map;m.center={lng:-9.121,lat:38.4345,altitude:80};m.range=400;m.tilt=0;
        window.__gestureNativeTaps=[];m.addEventListener('gmp-click',e=>window.__gestureNativeTaps.push(e.type),{capture:true});});
      await page.waitForTimeout(5000);
      if(webdriver)await page.touchscreen.tap(cx,cy);
      else{await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:cx,y:cy}]});await page.waitForTimeout(80);await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
      await page.waitForTimeout(500);const taps=await page.evaluate(()=>window.__gestureNativeTaps);
      result.cases.push({name:'native-map-tap-after-multi-touch',passed:taps.length===1,taps});
      await page.screenshot({path:join(output,'native-gesture-tap.png')});
    }
    result.passed=result.cases.every(c=>c.passed);return result;
  }finally{
    await page.evaluate(()=>window.__gestureProof.destroy());await writeFile(join(output,'mobile-gestures.json'),JSON.stringify(result,null,2)+'\n');
  }
}

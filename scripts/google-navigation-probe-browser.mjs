// Headless negative-control qualification of instrumentation, never Google
// provider acceptance. The synthetic map owns every rendered triangle.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium} from 'playwright-core';
import {installGoogleRenderFrameProbe} from './lib/google-render-frame-probe.mjs';
import {installGoogleLiveObserver} from './lib/google-live-observer.mjs';
import {measureGoogleNavigation,googleMapFrame} from './tests/google-map-navigation.mjs';
import {browserLaunchOptions} from './tests/browser-rendering-profile.mjs';
import {assertNavigationBudget} from './tests/browser-map-pan.mjs';

const output=process.argv[2];assert(output&&output===resolve(output));process.umask(0o077);await mkdir(output);
function ownedScene(){
  class Map extends HTMLElement{
    center={lng:-9,lat:38,altitude:0};cameraPosition={lng:-9,lat:38,altitude:500};range=500;heading=10;tilt=45;
    constructor(){super();const root=this.attachShadow({mode:'closed'}),canvas=document.createElement('canvas');
      canvas.width=700;canvas.height=480;canvas.style.cssText='width:100%;height:100%';root.append(canvas);
      const footer=document.createElement('div');footer.style.cssText='position:absolute;bottom:0;left:0;color:white;background:black;height:30px;font-size:12px';
      const label=document.createElement('span');label.textContent='Synthetic Google attribution';footer.append(label);
      const terms=document.createElement('a');terms.href='#terms';terms.textContent='Terms';footer.append(terms);root.append(footer);
      const gl=canvas.getContext('webgl2');if(!gl)throw Error('WebGL2 required');
      const shader=(kind,source)=>{const value=gl.createShader(kind);gl.shaderSource(value,source);gl.compileShader(value);if(!gl.getShaderParameter(value,gl.COMPILE_STATUS))throw Error('Owned shader invalid');return value;};
      const program=gl.createProgram();gl.attachShader(program,shader(gl.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0,1);}'));
      gl.attachShader(program,shader(gl.FRAGMENT_SHADER,'#version 300 es\nprecision mediump float;uniform vec4 colour;out vec4 c;void main(){c=colour;}'));
      gl.linkProgram(program);gl.useProgram(program);const colour=gl.getUniformLocation(program,'colour');
      let held=false,lastX,lastY,pending=false;
      const draw=()=>{pending=false;gl.uniform4f(colour,.2+Math.abs(this.cameraPosition.lng)%1,.4,.6,1);gl.drawArrays(gl.TRIANGLES,0,3);};
      const request=()=>{if(pending)return;pending=true;if(window.ownedMode==='stall')setTimeout(draw,220);else requestAnimationFrame(draw);};
      canvas.addEventListener('pointerdown',event=>{held=true;lastX=event.clientX;lastY=event.clientY;canvas.setPointerCapture(event.pointerId);});
      canvas.addEventListener('pointerup',()=>{held=false;});
      canvas.addEventListener('pointermove',event=>{
        if(!held)return;const dx=event.clientX-lastX,dy=event.clientY-lastY;lastX=event.clientX;lastY=event.clientY;
        this.cameraPosition={...this.cameraPosition,lng:this.cameraPosition.lng+dx*.00001,lat:this.cameraPosition.lat+dy*.00001};
        if(event.shiftKey){this.heading+=dx*.2;this.tilt+=dy*.4;}
        this.dispatchEvent(new Event('gmp-camerapositionchange'));
        if(window.ownedMode!=='no-draw')request();
      });
      requestAnimationFrame(()=>{
        const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(256*256*4));draw();
        const event=new Event('gmp-steadychange');Object.defineProperty(event,'isSteady',{value:true});this.dispatchEvent(event);
      });
    }
  }
  window.ownedMode='normal';customElements.define('gmp-map-3d',Map);document.body.append(new Map());
}
const html='<!doctype html><style>html,body{margin:0}gmp-map-3d{display:block;position:relative;width:700px;height:480px}</style><body><script>('+ownedScene.toString()+')()</script></body>';
const server=createServer((request,response)=>{
  response.setHeader('content-type','text/html');response.end(request.url==='/frame'?html:
    '<!doctype html><div data-map-renderer="google-maps" style="margin:67px 0 0 53px"><iframe src="/frame" style="border:0;width:700px;height:480px"></iframe></div>');
});
let browser,passed=false,failure;const checks=[],errors=[];
try{
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  browser=await chromium.launch(browserLaunchOptions('chromium',{software:true}));
  const context=await browser.newContext({viewport:{width:850,height:650}});
  await context.addInitScript(installGoogleLiveObserver);await context.addInitScript(installGoogleRenderFrameProbe);
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+server.address().port);const frame=await googleMapFrame(page);
  await frame.locator('gmp-map-3d').waitFor();
  await frame.waitForFunction(()=>{const s=window.__rockdevGoogleLive.snapshot();return s.steady&&s.textures>0&&s.draws>0;});
  const observer=await frame.evaluate(()=>({snapshot:window.__rockdevGoogleLive.snapshot(),credits:window.__rockdevGoogleLive.credits(),
    closed:document.querySelector('gmp-map-3d').shadowRoot===null}));
  assert(observer.closed&&observer.snapshot.sameNative&&observer.snapshot.connected);
  assert(observer.credits.credits.some(credit=>credit.text==='Synthetic Google attribution'));
  assert(observer.credits.credits.some(credit=>credit.terms));
  checks.push({name:'closed-native-shadow-observer-and-credit-inspection',passed:true,detail:observer});
  await frame.evaluate(()=>window.__rockdevGoogleLive.suspendCounters());
  for(const gesture of ['pan','rotation']){
    const metrics=await measureGoogleNavigation(page,{gesture});checks.push({name:'native-input-'+gesture,metrics,passed:true});
  }
  await frame.evaluate(()=>{window.ownedMode='no-draw';});
  await assert.rejects(measureGoogleNavigation(page),/Every dispatched native movement must reach the camera/);
  checks.push({name:'camera-events-without-draw-fail',passed:true});
  await frame.evaluate(()=>{window.ownedMode='stall';});
  const stalled=await measureGoogleNavigation(page);assert.throws(()=>assertNavigationBudget(stalled),/budget exceeded/);
  checks.push({name:'real-draw-stalls-fail-unchanged-budget',metrics:stalled,passed:true});
  assert.deepEqual(errors,[]);passed=true;
}catch(error){failure=String(error.stack??error).slice(0,3000);process.exitCode=1;}
finally{
  await browser?.close();if(server.listening)await new Promise(done=>server.close(done));
  const report={passed,failure,checks,errors,paidStarts:0,liveGoogle:false,hardwarePerformance:false,
    scope:'Instrumentation negative controls in a real headless browser with owned synthetic WebGL, including a closed shadow root and iframe coordinate offset.'};
  await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}

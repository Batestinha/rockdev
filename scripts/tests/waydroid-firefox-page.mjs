// A small WebDriver adapter for the same browser journeys on real Android Firefox.
// No mobile viewport emulation and no access to existing Firefox profiles.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function waydroidFirefox({binary,runtime,serial,proxy}){
  assert.equal(serial,'192.168.240.112:5555','Select the recorded Waydroid device explicitly');
  await mkdir(runtime,{recursive:true,mode:0o700});
  const reserve=createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));
  const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  // Android's scoped external storage rejects profile pushes. The dedicated
  // internal test_root is readable by GeckoView and removed by geckodriver.
  const child=spawn(binary,['--host','127.0.0.1','--port',String(port),'--android-storage','internal','--log','fatal'],{stdio:'ignore',env:{...process.env,TMPDIR:runtime}});
  const base='http://127.0.0.1:'+port;let session,url='about:blank';
  async function request(path,body){
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
    const value=(await r.json()).value;if(!r.ok)throw Error('WebDriver command failed: '+(value?.error??r.status)+(path==='/session'?': '+String(value?.message??'').slice(0,1000):''));return value;
  }
  async function close(){try{if(session)await fetch(base+'/session/'+session,{method:'DELETE',signal:AbortSignal.timeout(15000)});}finally{child.kill('SIGTERM');}}
  try{
    for(let i=0;i<100;i++){if(await request('/status').catch(()=>false))break;await pause(100);}
    const result=await request('/session',{capabilities:{alwaysMatch:{browserName:'firefox',...(proxy?{acceptInsecureCerts:true,proxy:{proxyType:'manual',httpProxy:proxy,sslProxy:proxy,noProxy:['localhost','127.0.0.1']}}:{}),'moz:firefoxOptions':{
      androidPackage:'org.mozilla.firefox',androidDeviceSerial:serial,
      // Mozilla bug 2064671: continuous onboarding otherwise leaves WebDriver
      // attached to an invisible GeckoView. This flag is for automation only.
      androidIntentArguments:['-a','android.intent.action.VIEW','-d','https://rockdev.topomare.de','--ez','automationtest','true'],
      prefs:{'browser.shell.checkDefaultBrowser':false}}}}});
    session=result.sessionId;
    await writeFile(join(runtime,'session-resource.json'),JSON.stringify({sessionId:session,serial,profile:result.capabilities['moz:profile'],browserVersion:result.capabilities.browserVersion})+'\n');
    const command=(path,body)=>request('/session/'+session+path,body);
    // Fenix can retain a background GeckoView tab. Select the visible browser
    // window, then verify its actual Android surface instead of emulating one.
    let visibleWindow=false;
    for(let attempt=0;attempt<50&&!visibleWindow;attempt++){
      for(const handle of await command('/window/handles')){
        await command('/window',{handle});
        if(await command('/execute/sync',{script:'return innerWidth > 0 && innerHeight > 0;',args:[]})){visibleWindow=true;break;}
      }
      if(!visibleWindow)await pause(200);
    }
    assert(visibleWindow,'Firefox must expose a real visible Android viewport');
    async function evaluate(fn,arg){return command('/execute/async',{script:`const done=arguments[arguments.length-1];Promise.resolve((${fn.toString()})(arguments[0])).then(v=>done({ok:true,value:v}),()=>done({ok:false}));`,args:[arg??null]}).then(r=>{assert(r.ok,'Browser evaluation failed');return r.value;});}
    const refreshUrl=async()=>{url=await command('/url');return url;};
    const locator=selector=>{
      async function element(){
        const until=Date.now()+30000;
        while(Date.now()<until){
          const r=await command('/execute/sync',{script:'return [...document.querySelectorAll(arguments[0])].find(e => e.getClientRects().length > 0) || null;',args:[selector]});
          if(r)return r['element-6066-11e4-a52e-4f735466cecf'];
          await pause(100);
        }
        throw Error('Visible browser element did not appear');
      }
      const api={first:()=>api,isVisible:async()=>{await refreshUrl();return evaluate(s=>[...document.querySelectorAll(s)].some(e=>e.getClientRects().length>0),selector);},
        textContent:async()=>{await element();return evaluate(s=>[...document.querySelectorAll(s)].find(e=>e.getClientRects().length>0)?.textContent??null,selector);},
        click:async()=>{const id=await element();await command('/element/'+id+'/click',{});await refreshUrl();},
        fill:async text=>{const id=await element();await command('/element/'+id+'/clear',{});await command('/element/'+id+'/value',{text});},
        check:async()=>{const id=await element();if(!await command('/element/'+id+'/selected'))await command('/element/'+id+'/click',{});},
        waitFor:async({timeout=45000}={})=>{const until=Date.now()+timeout;while(Date.now()<until){if(await api.isVisible().catch(()=>false))return;await pause(100);}throw Error('Browser element did not become visible');}};
      return api;
    };
    let mousePoint={x:0,y:0};
    const pointer=(type,actions)=>command('/actions',{actions:[{type:'pointer',id:'fixture-'+type,parameters:{pointerType:type},actions}]});
    const move=(x,y,duration=0)=>({type:'pointerMove',origin:'viewport',x:Math.round(x),y:Math.round(y),duration});
    const page={evaluate,locator,url:()=>url,goto:async target=>{await command('/url',{url:target});await refreshUrl();},
      touchscreen:{tap:async(x,y)=>pointer('touch',[move(x,y),{type:'pointerDown',button:0},{type:'pause',duration:100},{type:'pointerUp',button:0}]),
        tilt:async(x,y,dy,radius=45)=>command('/actions',{actions:[-1,1].map((sign,index)=>({type:'pointer',id:'tilt-'+index,parameters:{pointerType:'touch'},actions:[move(x+sign*radius,y),{type:'pointerDown',button:0},...Array.from({length:60},(_,step)=>move(x+sign*radius,y+dy*(step+1)/60,25)),{type:'pointerUp',button:0}]}))}),
        drag:async(x,y,dx,dy)=>pointer('touch',[move(x,y),{type:'pointerDown',button:0},...Array.from({length:45},(_,step)=>move(x+dx*(step+1)/45,y+dy*(step+1)/45,33)),{type:'pointerUp',button:0}]),
        rotate:async(x,y,radius)=>command('/actions',{actions:[-1,1].map((sign,index)=>({type:'pointer',id:'rotate-'+index,parameters:{pointerType:'touch'},actions:[move(x+sign*radius,y),{type:'pointerDown',button:0},...Array.from({length:45},(_,step)=>{const angle=.6*(step+1)/45;return move(x+sign*radius*Math.cos(angle),y+sign*radius*Math.sin(angle),33);}),{type:'pointerUp',button:0}]}))}),
        pinch:async(x,y,from,to)=>command('/actions',{actions:[-1,1].map((sign,index)=>({type:'pointer',id:'pinch-'+index,parameters:{pointerType:'touch'},actions:[move(x+sign*from,y),{type:'pointerDown',button:0},...Array.from({length:12},(_,step)=>move(x+sign*(from+(to-from)*(step+1)/12),y,35)),{type:'pointerUp',button:0}]}))})},
      mouse:{move:async(x,y)=>{mousePoint={x,y};await pointer('mouse',[move(x,y)]);},
        down:async()=>pointer('mouse',[{type:'pointerDown',button:0}]),up:async()=>pointer('mouse',[{type:'pointerUp',button:0}]),
        click:async(x,y)=>{mousePoint={x,y};await pointer('mouse',[move(x,y),{type:'pointerDown',button:0},{type:'pointerUp',button:0}]);}},
      keyboard:{press:async key=>{const value={Tab:'\uE004',Escape:'\uE00C',Enter:'\uE007',Space:' '}[key];assert(value);
        await command('/actions',{actions:[{type:'key',id:'fixture-keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});}},
      waitForTimeout:async ms=>{await pause(ms);await refreshUrl();},
      waitForURL:async predicate=>{const end=Date.now()+45000;while(Date.now()<end){if(predicate(new URL(await refreshUrl())))return;await pause(100);}throw Error('Browser navigation timed out');},
      screenshot:async({path})=>{await writeFile(path,Buffer.from(await command('/screenshot'),'base64'));},
      goBack:async()=>{await command('/back',{});await refreshUrl();}};
    return {page,close,performActions:actions=>command('/actions',{actions}),version:result.capabilities.browserVersion,profile:result.capabilities['moz:profile']};
  }catch(error){await close();throw error;}
}

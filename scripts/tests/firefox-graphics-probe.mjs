import {createConnection,createServer} from 'node:net';
import {once} from 'node:events';

export async function unusedLoopbackPort(){
  const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;
}

/** Read graphics from our own disposable Firefox, before login. Playwright's
 * content bridge cannot safely navigate privileged about:support. Marionette
 * reads only allowlisted graphics fields; no profile, account or preference data
 * leaves this browser. The debugging listener is loopback-only and task-owned. */
export async function firefoxSession(port){
  const socket=createConnection({host:'127.0.0.1',port}),pending=new Map();let bytes=Buffer.alloc(0),nextId=0;
  socket.on('data',chunk=>{
    bytes=Buffer.concat([bytes,chunk]);
    while(bytes.length){
      const colon=bytes.indexOf(58);if(colon<0)return;
      const size=Number(bytes.subarray(0,colon).toString());if(!Number.isSafeInteger(size)||size>1024*1024){socket.destroy();return;}
      if(bytes.length<colon+1+size)return;
      const packet=JSON.parse(bytes.subarray(colon+1,colon+1+size).toString());bytes=bytes.subarray(colon+1+size);
      if(Array.isArray(packet)&&packet[0]===1){const request=pending.get(packet[1]);if(!request)continue;pending.delete(packet[1]);
        clearTimeout(request.timer);if(packet[2])request.reject(new Error('Firefox graphics diagnostic command failed: '+packet[2].error));else request.resolve(packet[3]);}
    }
  });
  const fail=()=>{for(const request of pending.values()){clearTimeout(request.timer);request.reject(Error('Firefox graphics diagnostic socket closed'));}pending.clear();};
  socket.on('error',fail);socket.on('close',fail);
  const command=(name,parameters={})=>new Promise((resolve,reject)=>{
    const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(Error('Firefox graphics diagnostic timed out: '+name));},15000);
    pending.set(id,{resolve,reject,timer});const packet=Buffer.from(JSON.stringify([0,id,name,parameters]));
    socket.write(Buffer.concat([Buffer.from(String(packet.length)+':'),packet]));
  });
  const close=async()=>{try{await command('WebDriver:DeleteSession');}finally{socket.destroy();fail();}};
  try{
    await once(socket,'connect');
    await command('WebDriver:NewSession',{capabilities:{alwaysMatch:{}}});
    return {command,close};
  }catch(error){socket.destroy();fail();throw error;}
}
export async function firefoxGraphics(port){
  const {command,close}=await firefoxSession(port);
  try{
    await command('Marionette:SetContext',{value:'chrome'});
    const result=await command('WebDriver:ExecuteAsyncScript',{script:`
      const done=arguments[arguments.length-1];
      ChromeUtils.importESModule('resource://gre/modules/Troubleshoot.sys.mjs').Troubleshoot.snapshot().then(snapshot=>{
        const g=snapshot.graphics;done({compositor:g.windowLayerManagerType,renderer:g.webgl2Renderer,
          webglVersion:g.webgl2Version,acceleratedWindows:g.numAcceleratedWindows});
      });`,args:[],newSandbox:true,sandbox:'system',scriptTimeout:10000});
    await command('Marionette:SetContext',{value:'content'});
    return result.value??result;
  }finally{await close();}
}

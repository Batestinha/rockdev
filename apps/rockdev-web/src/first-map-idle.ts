/** Work that must not compete with the first map load (the automatic offline vault download, 11-20) waits until a
 * workspace map has first drawn everything it was asked to (MapLibre 'idle'), or at most `maximumWaitMs`, and then for
 * the browser to be idle. */
let drawn=false;
const waiting=new Set<()=>void>();
export function markFirstMapIdle(){
  if(drawn)return;drawn=true;
  for(const resume of [...waiting])resume();
}
export function afterFirstMapIdle(maximumWaitMs:number):Promise<void>{
  if(drawn)return Promise.resolve();
  return new Promise(resolve=>{
    const resume=()=>{clearTimeout(timer);waiting.delete(resume);resolve();};
    const timer=setTimeout(resume,maximumWaitMs);waiting.add(resume);
  });
}
export function whenBrowserIdle(timeoutMs:number):Promise<void>{
  return new Promise(resolve=>{
    if(typeof requestIdleCallback==='function')requestIdleCallback(()=>resolve(),{timeout:timeoutMs});
    else setTimeout(resolve,0);
  });
}
/** For tests only. */
export function resetFirstMapIdle(){drawn=false;waiting.clear();}

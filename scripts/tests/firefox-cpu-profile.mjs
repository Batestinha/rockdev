import assert from 'node:assert/strict';
import {firefoxSession} from './firefox-graphics-probe.mjs';

// Run inside the owned browser. Raw profiles contain URLs and must never cross
// the debugging connection or be written to disk. Export only bounded timings
// and sanitized code locations; no pages, marker payloads, or network records.
export function summarizeFirefoxProfile(profile,windows=[]){
  const clean=value=>String(value??'').replace(/(?:https?|file|resource|chrome):\/\/[^\s)]+/gu,value=>{
    const match=/\/(?:assets|cesium)\/([^?\s)]+)/u.exec(value);return match?match[1]:'[URL]';
  }).replace(/\beyJ[\w.-]+/gu,'[private]').replace(/[A-Za-z0-9_-]{64,}/gu,'[private]').slice(0,160);
  const top=map=>[...map].sort((a,b)=>b[1]-a[1]).slice(0,40).map(([name,samples])=>({name,samples}));
  const threads=[];
  const walk=p=>{
    for(const t of p.threads??[]){
      const self=new Map(),inclusive=new Map(),categories=new Map(),markers=new Map();
      const ss=t.samples?.schema,st=t.stackTable,ft=t.frameTable,strings=t.stringTable;
      if(!ss||!st||!ft||!strings)continue;
      let selectedSamples=0;
      for(const sample of t.samples.data){
        const epoch=p.meta.startTime+sample[ss.time];
        if(windows.length&&!windows.some(w=>epoch>=w.startEpochMs&&epoch<=w.endEpochMs))continue;
        selectedSamples++;
        let id=sample[ss.stack],leaf=true;const seen=new Set();
        for(let depth=0;id!==null&&id!==undefined&&depth<128;depth++){
          const stack=st.data[id],frame=ft.data[stack[st.schema.frame]],raw=strings[frame[ft.schema.location]];
          id=stack[st.schema.prefix];
          if(/^0x[0-9a-f]+$/iu.test(raw??''))continue;
          const name=clean(raw);if(leaf){self.set(name,(self.get(name)??0)+1);leaf=false;
            const category=p.meta?.categories?.[frame[ft.schema.category]]?.name??'Unknown';
            categories.set(category,(categories.get(category)??0)+1);}
          if(!seen.has(name)){seen.add(name);inclusive.set(name,(inclusive.get(name)??0)+1);}
        }
      }
      const ms=t.markers?.schema;
      for(const m of t.markers?.data??[]){
        const name=clean(m[ms.data]?.type??'unknown'),value=markers.get(name)??{count:0,totalMs:0,maxMs:0};
        value.count++;const start=m[ms.startTime],end=m[ms.endTime],duration=end-start;
        if(typeof start==='number'&&typeof end==='number'&&Number.isFinite(duration)&&duration>=0){
          value.totalMs+=duration;value.maxMs=Math.max(value.maxMs,duration);}
        markers.set(name,value);
      }
      threads.push({name:clean(t.name),processType:clean(t.processType),samples:t.samples.data.length,selectedSamples,
        self:top(self),inclusive:top(inclusive),categories:top(categories),
        markers:[...markers].sort((a,b)=>b[1].totalMs-a[1].totalMs).slice(0,30).map(([type,value])=>({type,...value}))});
    }
    for(const child of p.processes??[])walk(child);
  };walk(profile);return {diagnosticOnly:true,version:profile.meta?.version,interval:profile.meta?.interval,windows,threads};
}

export async function startFirefoxCpuProfile(port){
  assert(Number.isInteger(port),'An owned Firefox port is required');
  const execute=async script=>{
    const {command,close}=await firefoxSession(port);
    try{
      await command('Marionette:SetContext',{value:'chrome'});
      const result=await command('WebDriver:ExecuteAsyncScript',{script,args:[],newSandbox:true,sandbox:'system',scriptTimeout:12000});
      assert(!result.value?.error,'Owned Firefox profiler operation failed');return result.value??result;
    }finally{await close();}
  };
  await execute(`const done=arguments[arguments.length-1];
    if(Services.profiler.IsActive()){done({error:true});}
    else Services.profiler.StartProfiler(1000000,1,['js','stackwalk','cpu','threads'].filter(f=>Services.profiler.GetFeatures().includes(f)),
      ['GeckoMain','Compositor','Renderer','CanvasRenderer']).then(()=>done({started:true}),()=>done({error:true}));`);
  let finished=false;
  return async(windows=[])=>{
    assert(!finished);finished=true;
    assert(windows.length<=20&&windows.every(w=>Number.isFinite(w.startEpochMs)&&Number.isFinite(w.endEpochMs)));
    return execute(`const done=arguments[arguments.length-1];
      (async()=>{try{await Services.profiler.Pause();const raw=await Services.profiler.getProfileDataAsync();
        const summary=(${summarizeFirefoxProfile.toString()})(raw,${JSON.stringify(windows)});done(summary);
      }catch{done({error:true});}finally{await Services.profiler.StopProfiler();}})();`);
  };
}

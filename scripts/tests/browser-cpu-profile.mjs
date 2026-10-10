import {basename} from 'node:path';

// Diagnostic only: retain aggregate sampled stacks, never script source,
// response bodies, complete URLs, headers, or a browser profile.
export function summarizeCpuProfile(profile){
  const nodes=new Map(profile.nodes.map(node=>[node.id,node]));
  const parents=new Map();for(const node of profile.nodes)for(const child of node.children??[])parents.set(child,node.id);
  const self=new Map(),inclusive=new Map();let totalUs=0;
  for(let i=0;i<profile.samples.length;i++){
    const id=profile.samples[i],us=profile.timeDeltas[i]??0;totalUs+=us;self.set(id,(self.get(id)??0)+us);
    const seen=new Set();for(let at=id;at!==undefined&&!seen.has(at);at=parents.get(at)){
      seen.add(at);inclusive.set(at,(inclusive.get(at)??0)+us);
    }
  }
  const frames=[...nodes].map(([id,node])=>{
    const frame=node.callFrame;let source='';
    try{source=basename(new URL(frame.url).pathname);}catch{}
    return {name:frame.functionName.slice(0,100),source:source.slice(0,150),line:frame.lineNumber+1,
      selfMs:(self.get(id)??0)/1000,inclusiveMs:(inclusive.get(id)??0)/1000};
  });
  return {diagnosticOnly:true,totalMs:totalUs/1000,samples:profile.samples.length,
    self:frames.toSorted((a,b)=>b.selfMs-a.selfMs).slice(0,35),
    inclusive:frames.toSorted((a,b)=>b.inclusiveMs-a.inclusiveMs).slice(0,35)};
}

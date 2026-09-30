import {ROCKDEV_DRAWPILE_ORIGIN,RockdevDrawpileFrameEventSchema,RockdevDrawpileWorkflowAssetsSchema,
  type RockdevEditorLaunchResponse} from '@topomare/rockdev-contracts';
import {IncrementalSha256} from './sha256-incremental.js';

export function trustedDrawpileFrameEvent(event:Pick<MessageEvent,'origin'|'source'|'data'>,frame:Window|null|undefined,
  workflowId:string,launch?:Pick<RockdevEditorLaunchResponse,'launchId'|'problemId'>){
  if(!frame||event.source!==frame||event.origin!==ROCKDEV_DRAWPILE_ORIGIN)return undefined;
  const result=RockdevDrawpileFrameEventSchema.safeParse(event.data);if(!result.success||result.data.workflowId!==workflowId)return undefined;
  const message=result.data;
  if(message.type==='INITIALIZED')return message;
  if((message.type==='ERROR'||message.type==='FATAL_ERROR')&&!message.launchId)return launch?undefined:message;
  if(!launch||message.launchId!==launch.launchId||message.problemId!==launch.problemId)return undefined;
  return message;
}
export function validateDrawpileScopedLaunch(launch:RockdevEditorLaunchResponse){
  const url=new URL(launch.editorUrl),entries=[...url.searchParams.entries()];
  if(url.origin!==ROCKDEV_DRAWPILE_ORIGIN||url.username||url.password||url.hash||
    !/^\/(?:drawpile\/(?:releases\/[a-f0-9]{64}\/index\.html)?)?$/u.test(url.pathname)||entries.length!==5||
    entries.map(e=>e[0]).join(',')!=='session,launch,problem,code,layer'||
    !/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(entries[0]![1])||entries[1]![1]!==launch.launchId||entries[2]![1]!==launch.problemId||
    !/^R[0-9]{3,}$/u.test(entries[3]![1])||!/^[1-9][0-9]{0,6}$/u.test(entries[4]![1])||Number(entries[4]![1])>8388607)
    throw Error('The topo launch does not match its scoped native target. Resume the draft from RockDev.');
  return launch;
}
export async function loadDrawpileWorkflowEntry(signal:AbortSignal){
  const response=await fetch(`${ROCKDEV_DRAWPILE_ORIGIN}/drawpile/workflow-assets.json`,{
    credentials:'omit',mode:'cors',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal,
  });
  if(!response.ok||!response.body)throw Error('The topo editor application is unavailable.');
  const reader=response.body.getReader();let bytes=new Uint8Array(0);
  try{for(;;){const next=await reader.read();if(next.done)break;
    if(bytes.length+next.value.length>16384)throw Error('The topo application manifest is too large.');
    const joined=new Uint8Array(bytes.length+next.value.length);joined.set(bytes);joined.set(next.value,bytes.length);bytes=joined;}}
  finally{await reader.cancel().catch(()=>undefined);}
  const manifest=RockdevDrawpileWorkflowAssetsSchema.parse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes)));
  if(new IncrementalSha256().update(new TextEncoder().encode(JSON.stringify(manifest.files))).digestHex()!==manifest.applicationSha256)
    throw Error('The topo application manifest failed its integrity check.');
  return new URL(manifest.entryPath,ROCKDEV_DRAWPILE_ORIGIN).toString();
}

/// <reference lib="webworker" />
import {readNavigationAsset} from './navigation-storage.js';
import workerUrl from 'routewasm/worker?url';
const networkFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,self.location.href);
  const match=/^\/offline-navigation\/([-a-f0-9]{36})\/(.+)$/u.exec(url.pathname);
  if(match){
    try{return new Response(await readNavigationAsset(match[1]!,match[2]!),{headers:{'content-type':match[2]!.endsWith('.json')?'application/json':'application/octet-stream'}});}
    catch(error){return new Response(error instanceof Error?error.message:'Navigation area unavailable',{status:404});}
  }
  if(url.origin===self.location.origin&&url.pathname.startsWith('/navigation-runtime/'))return networkFetch(input,init);
  throw Error('Offline navigation cannot fetch external graph data');
};
// The SDK marks its package side-effect free. Loading its bundled worker as an
// asset preserves the message listener that a bare import would lose in Rollup.
await import(/* @vite-ignore */ workerUrl);
self.postMessage({type:'ROCKDEV_ROUTING_READY'});

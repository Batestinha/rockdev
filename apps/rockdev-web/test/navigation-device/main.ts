import {loadFerrostar} from '../../src/ferrostar-loader.js';
import {RockdevNavigationController} from '../../src/navigation-controller.js';
import fixture from '../fixtures/navigation/valhalla-osrm.json?raw';
import {NavigationDatasetSchema,type NavigationRequest} from '@topomare/rockdev-contracts';
import {installNavigationDataset,installedNavigationDatasets,readNavigationAsset,removeNavigationDataset,sha256} from '../../src/navigation-storage.js';
import {createNavigationProvider} from '../../src/navigation-provider.js';
import {hashPortableBlob} from '../../src/offline-pmtiles.js';
const output=document.querySelector('#result')!;
const details:Record<string,unknown>={qualificationVersion:2,label:new URL(location.href).searchParams.get('device')??'desktop',userAgent:navigator.userAgent,
  secure:window.isSecureContext,isolated:crossOriginIsolated,startedAt:new Date().toISOString()};
const checkpoint=(stage:string)=>{details.stage=stage;output.textContent=JSON.stringify(details,null,2);console.info('qualification',stage);};
const report=async()=>{output.textContent=JSON.stringify(details,null,2);document.title=details.passed?'PASSED · Rockdev navigation':'FAILED · Rockdev navigation';
  localStorage.setItem('rockdev-navigation-qualification-result',JSON.stringify(details));
  await fetch('/__result',{method:'POST',body:JSON.stringify(details)}).catch(()=>{});};
if(new URL(location.href).searchParams.get('mode')==='cleanup'){
  if(!['localhost','127.0.0.1'].includes(location.hostname)||location.port!=='5177')throw Error('Cleanup is restricted to the owned qualification origin');
  const owned=new Set(['valhalla-ab16f00a7e1f0c117f61c7b53b198050','valhalla-39ee890bbd258ce2c28cbf5372cdb2aa']);
  const removed=[];for(const area of await installedNavigationDatasets())if(owned.has(area.dataset.datasetId)){
    await removeNavigationDataset(area.id);removed.push({id:area.id,datasetId:area.dataset.datasetId});
  }
  const removedCaches=[];for(const name of await caches.keys())if(name.startsWith('workbox-precache-v2-')&&name.includes(':5177/')){
    await caches.delete(name);removedCaches.push(name);
  }
  for(const registration of await navigator.serviceWorker.getRegistrations())if(new URL(registration.scope).origin===location.origin)await registration.unregister();
  localStorage.removeItem('rockdev-navigation-qualification-result');
  Object.assign(details,{cleanup:true,removed,removedCaches,remainingNavigationAreas:(await installedNavigationDatasets()).length,passed:true});
  output.textContent=JSON.stringify(details,null,2);document.title='CLEANED · Rockdev navigation';
  await fetch('/__result',{method:'POST',body:JSON.stringify(details)});
}else if(new URL(location.href).searchParams.get('mode')==='report'){
  Object.assign(details,JSON.parse(localStorage.getItem('rockdev-navigation-qualification-result')??'{}'));
  await report();
}else try{
  const directory=await navigator.storage.getDirectory(),name='rockdev-navigation-qualification-'+crypto.randomUUID();
  try{const file=await directory.getFileHandle(name,{create:true}),writer=await file.createWritable();await writer.write('navigation test');await writer.close();
    if(await(await file.getFile()).text()!=='navigation test')throw Error('OPFS readback failed');details.opfs='passed';}
  finally{await directory.removeEntry(name);}
  const started=performance.now(),core=await loadFerrostar();details.ferrostarLoadMs=Math.round(performance.now()-started);
  let callback:PositionCallback|undefined,cleared=0,routes=0;
  const geo={watchPosition:(fn:PositionCallback)=>{callback=fn;return 1;},clearWatch:()=>{cleared++;}} as unknown as Geolocation;
  const instructions=new Set<string>(),distances:number[]=[];
  const controller=new RockdevNavigationController({route:async()=>{routes++;return new TextEncoder().encode(fixture);},stop:()=>{}},state=>{
    if(state.instruction)instructions.add(state.instruction);if(state.progress)distances.push(state.progress.distanceRemaining);
  },geo,async()=>core);
  await controller.preview({origin:[-93.2,44.9],destination:[-93.3,45],mode:'walking',language:'en-US'});
  if(controller.state.phase!=='PREVIEW')throw Error(controller.state.error??'Preview failed');
  const route=controller.state.route!;details.routeSteps=route.steps.length;details.routeDistance=route.distance;
  controller.start();
  for(const point of [...route.geometry,...Array(10).fill(route.geometry.at(-1))]){callback!({coords:{longitude:point.lng,latitude:point.lat,accuracy:5},timestamp:Date.now()} as GeolocationPosition);}
  details.instructions=instructions.size;details.guidancePhase=controller.state.phase;
  if(instructions.size<2||distances.length<2)throw Error('Guidance did not advance through maneuvers');
  if(String(controller.state.phase)!=='ARRIVED')throw Error('Guidance did not reach arrival');
  controller.stop();if(cleared!==1||controller.state.pending||String(controller.state.phase)!=='IDLE')throw Error('Stop did not release navigation');
  details.stop='passed';
  await controller.preview({origin:[-93.2,44.9],destination:[-93.3,45],mode:'walking',language:'en-US'});controller.start();
  const point=route.geometry[0]!;
  for(let i=0;i<4;i++)callback!({coords:{longitude:point.lng+.002,latitude:point.lat+.002,accuracy:5},timestamp:Date.now()} as GeolocationPosition);
  await new Promise(resolve=>setTimeout(resolve,50));details.rerouteRequests=routes-2;controller.stop();
  if(routes<3)throw Error('Deviation did not request a new route');
  const mode=new URL(location.href).searchParams.get('mode');
  if(mode==='offline-install'||mode==='offline-restart'){
    details.mode=mode;
    if(mode==='offline-install'){
      const dataset=NavigationDatasetSchema.parse(await(await fetch('/__navigation/navigation-dataset.json')).json());
      const prior=JSON.parse(localStorage.getItem('rockdev-navigation-qualification-result')??'{}');
      for(const area of await installedNavigationDatasets())if(area.dataset.datasetId===prior.datasetId&&area.dataset.datasetId!==dataset.datasetId)
        await removeNavigationDataset(area.id);
      checkpoint('download');const bundle=await(await fetch('/__navigation/'+dataset.bundle.url.split('/').at(-1))).blob();
      checkpoint('verify bundle');
      if(await hashPortableBlob(bundle,1024**3)!==dataset.bundle.sha256)throw Error('Fixture bundle failed integrity');
      checkpoint('install');
      const installed=await installNavigationDataset(dataset,new AbortController().signal,undefined,bundle);
      details.datasetId=installed.dataset.datasetId;details.installedBytes=dataset.bundle.byteSize;
      // Storage failures must remain recoverable without changing saved-pack IDs.
      const directory=await(await navigator.storage.getDirectory()).getDirectoryHandle('rockdev-navigation-v1');
      const area=await directory.getDirectoryHandle(installed.id),asset=dataset.assets[0]!;
      const writer=await(await area.getFileHandle(asset.path.replaceAll('/','_'))).createWritable();
      await writer.write('damaged');await writer.close();
      let rejected=false;try{await readNavigationAsset(installed.id,asset.path);}catch{rejected=true;}
      if(!rejected)throw Error('Corrupt navigation data was accepted');
      checkpoint('repair');const repaired=await installNavigationDataset(dataset,new AbortController().signal,undefined,bundle);
      if(repaired.id!==installed.id)throw Error('Repair changed saved-map references');
      checkpoint('quota');const estimate=navigator.storage.estimate.bind(navigator.storage);
      try{
        navigator.storage.estimate=async()=>({quota:1,usage:1});
        const reused=await installNavigationDataset(dataset,new AbortController().signal,undefined,bundle);
        if(reused.id!==installed.id)throw Error('Valid data cannot be reused with full storage');
        let quota=false;try{await installNavigationDataset({...dataset,datasetId:dataset.datasetId+'-quota'},new AbortController().signal,undefined,bundle);}catch(error){quota=String(error).includes('not enough');}
        if(!quota)throw Error('Insufficient storage was not rejected');
      }finally{navigator.storage.estimate=estimate;}
      details.storageRecovery={corruptionRejected:true,repairPreservesId:true,quotaRejected:true,fullStorageReuse:true};
      // This module uses top-level await, so registration cannot wait for load.
      checkpoint('cache app');await navigator.serviceWorker.register('/sw.js');
      const sw=await navigator.serviceWorker.ready;
      await new Promise<void>(resolve=>{if(sw.active)resolve();else sw.addEventListener('updatefound',()=>resolve(),{once:true});});
      details.serviceWorker=sw.active?.state;
    }
    const installed=(await installedNavigationDatasets())[0];if(!installed)throw Error('No navigation area survived restart');
    details.datasetId=installed.dataset.datasetId;
    await readNavigationAsset(installed.id,'config.json');
    const provider=createNavigationProvider(()=>false),results=[];
    for(const mode of ['car','walking','cycling'] as const){
      checkpoint('route '+mode);
      const request:NavigationRequest={origin:[-9.1011,38.4438],destination:[-9.084,38.4486],mode,language:'pt-PT'};
      const before=performance.now(),bytes=await provider.route(request,new AbortController().signal),result=JSON.parse(new TextDecoder().decode(bytes));
      if(result.code!=='Ok'||!(result.routes?.[0]?.distance>0))throw Error('Offline '+mode+' route failed');
      results.push({mode,distance:result.routes[0].distance,steps:result.routes[0].legs[0].steps.length,milliseconds:Math.round(performance.now()-before)});
    }
    details.offlineRoutes=results;
    if(installed.dataset.coverage.west<-30){
      const regions=[['Lisbon',[-9.1397,38.7149],[-9.1369,38.7077]],['Sintra',[-9.3966,38.7967],[-9.39,38.7974]],
        ['Estrela',[-7.612,40.3218],[-7.5867,40.3284]],['Madeira',[-16.9084,32.6486],[-16.918,32.644]],
        ['Azores',[-25.6673,37.7391],[-25.6773,37.7381]]] as const;
      const routes=[];for(const [name,origin,destination] of regions){
        checkpoint('region '+name);
        const bytes=await provider.route({origin:[...origin],destination:[...destination],mode:'walking',language:'pt-PT'},new AbortController().signal);
        const result=JSON.parse(new TextDecoder().decode(bytes));
        if(result.code!=='Ok'||!(result.routes?.[0]?.distance>0))throw Error('Regional route failed: '+name);
        routes.push({name,distance:result.routes[0].distance});
      }details.regionalRoutes=routes;
      checkpoint('long car route');
      const before=performance.now(),longRoute=JSON.parse(new TextDecoder().decode(await provider.route({origin:[-9.1397,38.7149],
        destination:[-8.6109,41.1496],mode:'car',language:'pt-PT'},new AbortController().signal)));
      if(longRoute.code!=='Ok'||!(longRoute.routes?.[0]?.distance>250_000))throw Error('Lisbon to Porto car route failed');
      details.longCarRoute={distance:longRoute.routes[0].distance,milliseconds:Math.round(performance.now()-before)};
    }
    checkpoint('reroute');
    let recalculations=0;
    const active=new RockdevNavigationController({route:(request,signal)=>{recalculations++;return provider.route(request,signal);},stop:()=>provider.stop()},()=>{},geo,async()=>core);
    await active.preview({origin:[-9.1011,38.4438],destination:[-9.084,38.4486],mode:'walking',language:'pt-PT'});
    if(active.state.phase!=='PREVIEW')throw Error(active.state.error??'Offline preview failed');
    const initialGeometry=JSON.stringify(active.state.route!.geometry),start=active.state.route!.geometry[0]!;
    active.start();for(let i=0;i<4;i++)callback!({coords:{longitude:start.lng+.003,latitude:start.lat+.003,accuracy:5},timestamp:Date.now()} as GeolocationPosition);
    const deadline=performance.now()+90_000;
    while(active.state.pending&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    details.offlineReroute={requests:recalculations,geometryChanged:JSON.stringify(active.state.route?.geometry)!==initialGeometry};
    if(recalculations!==2||active.state.pending||active.state.error||JSON.stringify(active.state.route?.geometry)===initialGeometry)throw Error(active.state.error??'Offline reroute failed');
    active.stop();provider.stop();
  }
  details.passed=true;details.finishedAt=new Date().toISOString();
}catch(error){details.passed=false;details.error=error instanceof Error?error.stack:String(error);}
await report();

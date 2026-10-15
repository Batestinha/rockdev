import {ROCK_TYPES_OVERLAY_ID,type OverlayLayerV2} from '@topomare/rockdev-contracts';
import {offlineRockTypeRegion} from './offline-geology.js';
import type {OsmViewport} from './osm-overlay-features.js';
import type {ThematicFeature} from './thematic-features.js';
import RockVectorWorker from './offline-rock-vectors-worker.ts?worker&inline';
export function offlineRockLayer():OverlayLayerV2|undefined{
  const region=offlineRockTypeRegion();if(!region)return;
  return {id:ROCK_TYPES_OVERLAY_ID,key:'geology.rock-types',title:'Rock types',group:'CUSTOM',color:'#b7a594',snapshotId:region.releaseId,
    displayReleaseId:region.releaseId,geologyRevision:region.revision,sourceBindings:[{kind:'GEOLOGY',releaseId:region.releaseId,revision:region.revision}],
    status:'READY',failure:null,selectable:true,sourceUrl:'https://geoportal.lneg.pt/',metadataUrl:null,attribution:'LNEG',license:'Retained LNEG source terms',
    acquiredAt:region.observedAt,sourceDate:null,featureCount:region.features.length,tiles:'offline-rock-vectors://saved'};
}
export function loadOfflineRockVectors(view:OsmViewport,signal:AbortSignal):Promise<ThematicFeature[]>{
  const region=offlineRockTypeRegion();if(!region)return Promise.resolve([]);signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new RockVectorWorker(),timer=setTimeout(()=>finish(undefined,Error('Saved rock geometry timed out')),25000);
    function finish(features?:ThematicFeature[],error?:unknown){clearTimeout(timer);signal.removeEventListener('abort',abort);worker.terminate();error?reject(error):resolve(features??[]);}
    function abort(){finish(undefined,signal.reason??new DOMException('Aborted','AbortError'));}
    signal.addEventListener('abort',abort,{once:true});worker.onerror=()=>finish(undefined,Error('Saved rock geometry worker failed'));
    worker.onmessage=(event:MessageEvent<{features?:ThematicFeature[];error?:string}>)=>finish(event.data.features,event.data.error?Error(event.data.error):undefined);
    worker.postMessage({kind:'region',region});worker.postMessage({kind:'render',view});
  });
}

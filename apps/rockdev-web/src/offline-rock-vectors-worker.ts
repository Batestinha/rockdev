import {OfflineLnegRegionSchema,type OfflineLnegRegion} from '@topomare/rockdev-contracts';
import {offlineRockVectors} from './offline-rock-vectors-core.js';
import type {OsmViewport} from './osm-overlay-features.js';
let region:OfflineLnegRegion|undefined;
self.onmessage=(event:MessageEvent<{kind:'region';region:OfflineLnegRegion}|{kind:'render';view:OsmViewport}>)=>{
  try{if(event.data.kind==='region')region=OfflineLnegRegionSchema.parse(event.data.region);
    else{if(!region)throw Error('No saved geology');self.postMessage({features:offlineRockVectors(region,event.data.view)});}
  }catch(error){self.postMessage({error:error instanceof Error?error.message:'Saved rock geometry unavailable'});}
};

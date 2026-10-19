import {offlineCarta,offlineCartaArtifact} from './offline-geology.js';
import {LnegSheetCodeSchema,Sha256Schema} from '@topomare/rockdev-contracts';

// Historical documents come from an opened immutable bundle. Connectivity must
// never silently replace that interpretation with a different live revision.
export const cartaArtifactUrl=(sha256:string)=>offlineCartaArtifact(Sha256Schema.parse(sha256));
export async function loadLocalCarta(code:string){
  const safe=LnegSheetCodeSchema.parse(code);
  try{return offlineCarta(safe);}
  catch{throw Error('This retained sheet is not available on this device. Open Map & layers to use current geological maps.');}
}

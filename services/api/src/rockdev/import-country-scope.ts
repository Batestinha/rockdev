import {locateAdministrativeAreas} from '@topomare/rockexplorer/map/administrative-areas';
import {geographyProfile} from './geography-profile.js';

export const isCountryScopedImport=(pipeline:string)=>pipeline==='OSM_FEATURES'||pipeline==='ESPELEO_PT';

/** Regional extracts include neighbouring-country features. Their download extent is not the configured
 * import territory. Keep coordinates/provenance intact and apply the same country rule to staging and map reads. */
export function importCountryAllowed(pipeline:string,country:string|null,countries:readonly string[]|undefined=geographyProfile()?.imports?.countryCodes){
  return !isCountryScopedImport(pipeline)||!countries?.length||(country!==null&&countries.includes(country.replace(/^country:/u,'')));
}

/** Undefined means the pipeline has no country restriction; an empty set means no point is in scope. */
export async function allowedImportCountryKeys(pipeline:string,points:ReadonlyMap<string,[number,number]>,
  countries:readonly string[]|undefined=geographyProfile()?.imports?.countryCodes):Promise<ReadonlySet<string>|undefined>{
  if(!isCountryScopedImport(pipeline)||!countries?.length)return undefined;
  if(!points.size)return new Set<string>();
  const located=await locateAdministrativeAreas(points);
  return new Set([...points.keys()].filter(key=>importCountryAllowed(pipeline,located.get(key)?.country.id??null,countries)));
}

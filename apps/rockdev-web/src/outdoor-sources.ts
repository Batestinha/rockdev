export {outsideOutdoorFilter} from '@topomare/rockexplorer/map/outdoor-sources';
import {outdoorSources as sharedSources} from '@topomare/rockexplorer/map/outdoor-sources';
import type {RockdevMapCatalog,OutdoorVectorSourceV1} from '@topomare/rockdev-contracts';
/** Source credentials and archive receipts retain their Rockdev contract type. */
export const outdoorSources=(catalog:RockdevMapCatalog|undefined)=>sharedSources(catalog) as OutdoorVectorSourceV1[];

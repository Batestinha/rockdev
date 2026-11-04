export * from '@topomare/rockexplorer/map/place-artwork';
import type {SearchAreaProspect} from '@topomare/rockdev-contracts';
/** The application retains the domain fields beyond the shared presentation. */
export const placeProspect=(place:object):SearchAreaProspect|undefined=>(place as {prospect?:SearchAreaProspect}).prospect;

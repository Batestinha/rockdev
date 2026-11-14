export * from '@topomare/rockexplorer/map/place-artwork';
import type {SearchAreaProspect} from '@topomare/rockdev-contracts';
/** The application retains the domain fields beyond the shared presentation. */
export const placeProspect=(place:object):SearchAreaProspect|undefined=>{const value=place as {prospect?:SearchAreaProspect;record?:{searchArea?:{target:'BOULDER'|'CLIFF'}}};return value.prospect??(value.record?.searchArea?{origin:'MANUAL',areaType:null,foundBoulders:0,target:value.record.searchArea.target==='CLIFF'?'CLIFFS':'BOULDERS'}:undefined);};

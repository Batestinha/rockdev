import {z} from 'zod';
import {CatalogEntityReferenceV2Schema,CatalogPitchChangeV2Schema,CatalogRouteChangeV2Schema} from './catalog-v2.js';
import {CatalogPlaceChangeV3Schema} from './catalog-v3.js';
import {CatalogDrawpileTopoChangeV4Schema,CatalogProblemChangeV4Schema,CatalogProposalEnvelopeV4Schema,
  CATALOG_V4_FAMILY_CONTRACTS,CatalogCapabilitiesV4Schema} from './catalog-v4.js';
import {CatalogRockdevAccessFeatureChangeV5Schema} from './catalog-access-v5.js';
import {MAX_CATALOG_PROPOSAL_CHANGES,MAX_CATALOG_TOPOS_PER_PROPOSAL} from './catalog-shared.js';

export const CATALOG_PROPOSAL_V6_CONTRACT='topomare.rockdb.catalog-proposal.v6' as const;
export const CATALOG_CAPABILITIES_V6_CONTRACT='topomare.rockdb.catalog-capabilities.v6' as const;
export const CatalogProposalChangeV6Schema=z.union([CatalogPlaceChangeV3Schema,CatalogProblemChangeV4Schema,
  CatalogRouteChangeV2Schema,CatalogPitchChangeV2Schema,CatalogDrawpileTopoChangeV4Schema,CatalogRockdevAccessFeatureChangeV5Schema]);
export type CatalogProposalChangeV6=z.infer<typeof CatalogProposalChangeV6Schema>;
export function catalogChangeReferencesV6(change:CatalogProposalChangeV6):z.infer<typeof CatalogEntityReferenceV2Schema>[] {
  if('placeKind' in change)return change.parent?[change.parent]:[];
  if('boulder' in change)return [change.boulder];
  if('routeType' in change)return [change.place];
  if('pitchNumber' in change)return [change.route];
  if('lines' in change)return change.lines.map(line=>line.problem);
  if(change.featureKind==='PARKING')return change.servedPlaces;
  if(change.featureKind==='SECTOR_MARKER')return [change.place];
  return [change.parking,...change.owners.map(owner=>owner.sector)];
}
export const CatalogProposalEnvelopeV6Schema=CatalogProposalEnvelopeV4Schema.innerType().extend({schemaVersion:z.literal(6),
  contract:z.literal(CATALOG_PROPOSAL_V6_CONTRACT),changes:z.array(CatalogProposalChangeV6Schema).min(1).max(MAX_CATALOG_PROPOSAL_CHANGES),
}).strict().superRefine((envelope,ctx)=>{
  const issue=(message:string,index?:number)=>ctx.addIssue({code:'custom',message,path:index===undefined?['changes']:['changes',index]});
  const changes=new Map(envelope.changes.map(change=>[change.localRef,change])),versions=new Map<string,number>();
  if(changes.size!==envelope.changes.length)issue('Proposal local references must be unique');
  const targets=envelope.changes.flatMap(change=>change.targetCatalogEntityId?.toLowerCase()??[]);
  if(new Set(targets).size!==targets.length)issue('One proposal cannot target an entity twice');
  if(envelope.changes.filter(change=>change.entityKind==='TOPO').length>MAX_CATALOG_TOPOS_PER_PROPOSAL)issue('Proposal exceeds the topo batch bound');
  const approachIds=envelope.changes.flatMap(change=>'paths' in change?[change.approachId]:[]);
  if(new Set(approachIds).size!==approachIds.length)issue('One proposal cannot split a shared approach identity');
  envelope.changes.forEach((change,index)=>{
    if((change.targetCatalogEntityId===undefined)!==(change.baseCatalogVersion===undefined))issue('Catalog target and base version must be supplied together',index);
    if('lines' in change){
      if(new Set(change.lines.map(line=>line.layerId)).size!==change.lines.length||
        new Set(change.lines.map(line=>line.problem.kind==='SOURCE'?`S:${line.problem.localRef}`:`C:${line.problem.catalogEntityId.toLowerCase()}`)).size!==change.lines.length)
        issue('Each topo layer and logical problem may appear only once',index);
      for(const line of change.lines)if(line.problem.kind==='SOURCE'){
        const problem=changes.get(line.problem.localRef);if(!problem||!('boulder' in problem)||line.label!==problem.stableCode)
          issue('Drawpile layer titles must equal the immutable problem stable code',index);
      }
    }
    for(const reference of catalogChangeReferencesV6(change)){
      if(reference.kind==='CATALOG'){
        const key=reference.catalogEntityId.toLowerCase(),previous=versions.get(key);
        if(previous!==undefined&&previous!==reference.catalogVersion)issue('Accepted references cannot have conflicting versions',index);
        versions.set(key,reference.catalogVersion);continue;
      }
      const target=changes.get(reference.localRef);let compatible=!!target&&target.localRef!==change.localRef;
      if('placeKind' in change)compatible&&=!!target&&'placeKind' in target;
      else if('boulder' in change)compatible&&=!!target&&'placeKind' in target&&target.placeKind==='BOULDER';
      else if('routeType' in change)compatible&&=!!target&&'placeKind' in target;
      else if('pitchNumber' in change)compatible&&=!!target&&'routeType' in target;
      else if('lines' in change)compatible&&=!!target&&'boulder' in target;
      else if(change.featureKind==='PARKING')compatible&&=!!target&&'placeKind' in target&&['AREA','SECTOR'].includes(target.placeKind);
      else if(change.featureKind==='SECTOR_MARKER')compatible&&=!!target&&'placeKind' in target&&target.placeKind==='SECTOR';
      else if(reference===change.parking)compatible&&=!!target&&'featureKind' in target&&target.featureKind==='PARKING';
      else compatible&&=!!target&&'placeKind' in target&&target.placeKind==='SECTOR';
      if(!compatible)issue('Source reference must resolve to the required proposed entity kind',index);
    }
  });
});
export type CatalogProposalEnvelopeV6=z.infer<typeof CatalogProposalEnvelopeV6Schema>;
export const CATALOG_V6_FAMILY_CONTRACTS={...CATALOG_V4_FAMILY_CONTRACTS,ACCESS_FEATURE:'topomare.rockdb.catalog-access-feature.v5'} as const;
export const CatalogCapabilitiesV6Schema=CatalogCapabilitiesV4Schema.innerType().extend({schemaVersion:z.literal(6),
  contract:z.literal(CATALOG_CAPABILITIES_V6_CONTRACT),proposalContract:z.literal(CATALOG_PROPOSAL_V6_CONTRACT)}).strict().superRefine((value,ctx)=>{
    if(new Set(value.families.map(family=>family.family)).size!==value.families.length||
      value.families.some(family=>family.contract!==CATALOG_V6_FAMILY_CONTRACTS[family.family]))
      ctx.addIssue({code:'custom',message:'Capabilities must advertise unique exact family contracts'});
  });
export type CatalogCapabilitiesV6=z.infer<typeof CatalogCapabilitiesV6Schema>;
export function requireCatalogCapabilitiesV6(envelope:CatalogProposalEnvelopeV6,input:unknown){
  const capabilities=CatalogCapabilitiesV6Schema.parse(input),families=new Set(capabilities.families.map(family=>family.family));
  for(const change of envelope.changes){const family=change.entityKind==='TOPO'?'ROCKDEV_TOPO':change.entityKind;
    if(!families.has(family))throw Error(`RockDB does not advertise the required ${family} contract`);}
  return capabilities;
}

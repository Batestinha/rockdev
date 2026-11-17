import {describe,expect,it} from 'vitest';
import type {RockdevPlaceInventoryItem,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {inventorySections,inventoryTrail,offlineInventory} from '../src/place-inventory-model.js';

const point={type:'Point' as const,coordinates:[-9.1,38.4] as [number,number]};
const root='00000000-0000-4000-8000-000000000001';
const candidate:RockdevPlaceInventoryItem={recordType:'CANDIDATE',candidateId:'00000000-0000-4000-8000-000000000002',
  objectId:'00000000-0000-4000-8000-000000000003',name:'Potential boulder',kind:'BOULDER',lifecycle:'UNREVIEWED',
  parentPlaceId:root,location:point,score:.7,breadcrumbs:[{placeId:root,name:'Arrábida',kind:'REGION'}]};
const standalone:RockdevPlaceInventoryItem={recordType:'PLACE',placeId:'00000000-0000-4000-8000-000000000004',name:'Loose block',
  kind:'BOULDER',featureKind:'BOULDER',source:'DIRECT',lifecycle:'DEVELOPMENT_STARTED',parentPlaceId:null,location:point,breadcrumbs:[]};
const region:RockdevPlaceInventoryItem={recordType:'PLACE',placeId:root,name:'Arrábida',kind:'REGION',source:'DIRECT',
  lifecycle:'DEVELOPMENT_STARTED',parentPlaceId:null,location:point,breadcrumbs:[]};

describe('place inventory presentation',()=>{
  it('groups nested candidates under their root and keeps ungrouped records visible',()=>{
    const sections=inventorySections([standalone,candidate]);
    expect(sections.map(section=>section.label)).toEqual(['Arrábida','Standalone and ungrouped']);
    expect(inventoryTrail(candidate)).toBe('Arrábida › Potential boulder');
  });
  it('groups each region with its descendants when the region itself is present',()=>{
    expect(inventorySections([region,candidate,standalone]).map(section=>[section.label,section.entries.length]))
      .toEqual([['Arrábida',2],['Standalone and ungrouped',1]]);
  });
  it('retains downloaded saved places offline with parent breadcrumbs and lifecycle filters',()=>{
    const cached=[{...region,lifecycle:'SCOUTED',labelPoint:point},{...standalone,parentPlaceId:root}] as unknown as RockdevPlaceV4[];
    const entries=offlineInventory(cached,'',undefined,undefined);
    expect(entries).toMatchObject([{recordType:'PLACE',placeId:root},{recordType:'PLACE',placeId:standalone.placeId,
      breadcrumbs:[{placeId:root,name:'Arrábida'}]}]);
    expect(offlineInventory(cached,'block','CLIFF',undefined)).toEqual([]);
    expect(offlineInventory(cached,'',undefined,'DEVELOPMENT_STARTED')).toMatchObject([{recordType:'PLACE',placeId:standalone.placeId}]);
  });
});

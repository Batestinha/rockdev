import {expect,it} from 'vitest';
import {inventoryCoordinate,inventoryProvenance,inventoryGeology} from '../src/inventory-row-model.js';
import type {RockdevPlaceInventoryItem} from '@topomare/rockdev-contracts';

const actor='00000000-0000-4000-8000-000000000001';
const place:RockdevPlaceInventoryItem={recordType:'PLACE',placeId:'00000000-0000-4000-8000-000000000002',name:'Area',kind:'AREA',
  source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',parentPlaceId:null,location:{type:'Point',coordinates:[-9.1,38.4]},breadcrumbs:[],
  createdAt:'2026-09-18T10:00:00Z',createdById:actor,lastHumanEditAt:null,lastHumanEditorId:null};

it('labels container coordinates as its label point and credits a resolved creator',()=>{
  expect(inventoryCoordinate(place)).toBe('Label point 38.400000, -9.100000');
  expect(inventoryProvenance(place,new Map([[actor,'A. Climber']]))).toContain('Created by A. Climber');
});
it('keeps a degraded map result explicit in Browse',()=>{
  expect(inventoryGeology({coordinate:[-9.1,38.4],status:'MAPPED',degradedFallback:true,boundaryUncertain:false,
    units:[{unitId:'CGP1M:1',name:'Granite',lithology:'granite',age:'Carboniferous',scaleDenominator:1_000_000,
      sourceId:'lneg-cgp1m',sourceSha256:'a'.repeat(64),boundary:false}]})).toBe('Granite · 1:1,000,000 · degraded fallback');
});
it('labels Browse geology from the selected LNEG OGC feature',()=>{
  expect(inventoryGeology({coordinate:[-9.1,38.4],status:'MAPPED',selectedScale:200000,maps:[],
    units:[{collectionId:'cgp200k-prt-lneg-en-200k-lithology',featureId:'7',scale:200000,
      name:'Jurassic limestone',lithology:'limestone',age:'Jurassic'}]}))
    .toBe('Jurassic limestone · LNEG 1:200,000');
});

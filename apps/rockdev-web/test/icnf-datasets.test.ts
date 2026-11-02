import {describe,expect,it} from 'vitest';
import {icnfDatasetKeys,readIcnfDatasets,thematicLayerShown,withIcnfDatasets} from '../src/thematic-preferences.js';
const tiles='/v2/rockdev/overlays/a/b/tiles/{z}/{x}/{y}.mvt';
const layers=[{key:'icnf.composite',tiles},{key:'icnf.rnap',tiles:'/x'},{key:'icnf.ramsar',tiles:'/y'},{key:'land.ownership',tiles:'/z'}];
describe('ICNF datasets feed the ICNF overlay',()=>{
 it('lists only the datasets',()=>expect(icnfDatasetKeys(layers)).toEqual(['icnf.rnap','icnf.ramsar']));
 it('keeps the published tiles while all are on',()=>expect(withIcnfDatasets(layers,['icnf.rnap','icnf.ramsar'],2)[0]!.tiles).toBe(tiles));
 it('asks the server for only the chosen datasets, in a stable order',()=>{
  const drawn=withIcnfDatasets(layers,['icnf.rnap'],2);expect(drawn[0]!.tiles).toBe(`${tiles}?sources=icnf.rnap`);expect(drawn[3]).toBe(layers[3]);
  expect(withIcnfDatasets([layers[0]!],['icnf.rnap','icnf.ramsar'],3)[0]!.tiles).toBe(`${tiles}?sources=icnf.ramsar%2Cicnf.rnap`);
 });
 it('hides the overlay when none are on, and never draws a dataset alone',()=>{
  expect(thematicLayerShown('icnf.composite',true,0)).toBe(false);expect(thematicLayerShown('icnf.composite',true,3)).toBe(true);
  expect(thematicLayerShown('icnf.rnap',true,3)).toBe(false);expect(thematicLayerShown('land.ownership',true,0)).toBe(true);
 });
 it('moves rock types to the geological map online, keeping them for saved areas',()=>{
  expect(thematicLayerShown('geology.rock-types',true,1)).toBe(false);expect(thematicLayerShown('geology.rock-types',false,1)).toBe(true);
 });
 it('starts with every dataset when nothing valid is saved',()=>{
  expect(readIcnfDatasets({getItem:()=>null})).toBeUndefined();expect(readIcnfDatasets({getItem:()=>'{bad'})).toBeUndefined();expect(readIcnfDatasets({getItem:()=>'["icnf.rnap"]'})).toEqual(['icnf.rnap']);
 });
});

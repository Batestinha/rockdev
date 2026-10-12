import {createHash} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {canonicalJson,ScanningSourceImportFeatureSchema} from '@topomare/rockdev-contracts';
import {hashScanningSourceFeature,parseScanningSourceFeature} from '../src/rockdev/scanning-source-feature-codec.js';

const ring=[[-9,38],[-8,38],[-8,39],[-9,38]];
const packet=(geometry:unknown)=>({id:' feature ',name:' Area ',properties:{z:-0,a:1e-8,'🪨':{é:'Arrábida',a:true}},geometry});
describe('bounded source feature codec',()=>{
  it.each([{type:'Point',coordinates:[-9,38]},{type:'Polygon',coordinates:[ring]},
    {type:'MultiPolygon',coordinates:[[ring],[ring]]}])('matches the public contract and retained canonical digest for $type',geometry=>{
    const value=packet(geometry),parsed=parseScanningSourceFeature(value),expected=ScanningSourceImportFeatureSchema.parse(value);
    expect(parsed).toEqual(expected);expect(parsed.geometry).toBe(geometry);
    const hash=createHash('sha256');hashScanningSourceFeature(hash,parsed);
    expect(hash.digest('hex')).toBe(createHash('sha256').update(canonicalJson(expected)+'\n').digest('hex'));
  });
  it.each([
    null,{}, {type:'LineString',coordinates:ring},{type:'Point',coordinates:[0,0,1]},
    {type:'Point',coordinates:[NaN,0]},{type:'Point',coordinates:[Infinity,0]},
    {type:'Point',coordinates:[181,0]},{type:'Point',coordinates:[0,-91]},
    {type:'Point',coordinates:['0',0]},{type:'Point',coordinates:[0,0],extra:true},
    {type:'Polygon',coordinates:[]},{type:'Polygon',coordinates:[ring.slice(0,3)]},
    {type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1]]]},
    {type:'Polygon',coordinates:[[...ring,[1,NaN],ring[0]]]},
    {type:'MultiPolygon',coordinates:[]},{type:'MultiPolygon',coordinates:[[]]},
  ])('rejects invalid geometry just as the public contract does: %j',geometry=>{
    expect(ScanningSourceImportFeatureSchema.safeParse(packet(geometry)).success).toBe(false);
    expect(()=>parseScanningSourceFeature(packet(geometry))).toThrow();
  });
  it('keeps byte-identical digests across streaming buffer boundaries',()=>{
    const points=Array.from({length:5000},(_,i)=>[-9+.01*Math.cos(i),38+.01*Math.sin(i)]);points.push(points[0]!);
    const value=parseScanningSourceFeature(packet({type:'Polygon',coordinates:[points]})),hash=createHash('sha256');
    hashScanningSourceFeature(hash,value);
    expect(hash.digest('hex')).toBe(createHash('sha256').update(canonicalJson(value)+'\n').digest('hex'));
  });
});

import {describe,it,expect} from 'vitest';
import {diffResult,reconcileOsmXml,parseOsmXml,OsmClient} from '../src/rockdev/osm-client.js';
const request='<osmChange version="0.6"><create><node id="-1" lat="38" lon="-9"/><node id="-2" lat="38.001" lon="-9"/><way id="-3"><nd ref="-1"/><nd ref="-2"/><tag k="highway" v="path"/></way></create></osmChange>';
const download='<osmChange version="0.6"><create><node id="101" version="1" lat="38" lon="-9"/><node id="102" version="1" lat="38.001" lon="-9"/><way id="101" version="1"><nd ref="101"/><nd ref="102"/><tag k="highway" v="path"/></way></create></osmChange>';
describe('bounded OSM upload and reconciliation',()=>{
 it('binds every response mapping to the exact submitted operation',()=>{
  const result='<diffResult><node old_id="-1" new_id="101" new_version="1"/><node old_id="-2" new_id="102" new_version="1"/><way old_id="-3" new_id="101" new_version="1"/></diffResult>';
  expect(diffResult(result,request)).toHaveLength(3);expect(()=>diffResult(result.replace('old_id="-2"','old_id="-9"'),request)).toThrow('match');
 });
 it('reconciles a lost acknowledgement without uploading again, including overlapping node and way IDs',()=>{
  expect(reconcileOsmXml(request,download)).toEqual([{type:'node',oldId:-1,id:101,version:1},{type:'node',oldId:-2,id:102,version:1},{type:'way',oldId:-3,id:101,version:1}]);
  expect(()=>reconcileOsmXml(request,download.replace('v="path"','v="track"'))).toThrow('ambiguous');
  expect(()=>reconcileOsmXml(request,'<osmChange/>')).toThrow('exactly match');
 });
 it('rejects document entities and unapproved server origins',()=>{
  expect(()=>parseOsmXml('<!DOCTYPE osm [<!ENTITY x SYSTEM "file:///secret">]><osm>&x;</osm>')).toThrow('Unsupported');
  expect(()=>new OsmClient('https://untrusted.example')).toThrow();
 });
});

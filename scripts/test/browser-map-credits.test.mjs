import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertCreditGeometry} from '../tests/browser-map-credits.mjs';

const good=()=>({visible:true,oneFooter:true,clear:true,withinViewport:true,fontSize:11,height:90,compact:true,
  fabOverlap:0,fabLegendOverlap:0,fragments:10,images:[{loaded:true}],clipped:[],coveredLinks:[]});
test('readable full credits retain the existing mobile and desktop height gates',()=>{
  assertCreditGeometry(good());assertCreditGeometry({...good(),compact:false,height:48});
  for(const patch of [{height:107.375},{compact:false,height:49},{fontSize:10},{fontSize:13}])
    assert.throws(()=>assertCreditGeometry({...good(),...patch}));
});
test('offscreen, overlapping, clipped, missing or covered attribution never qualifies',()=>{
  for(const patch of [{fabOverlap:1},{fabLegendOverlap:1},{clear:false},{visible:false},{withinViewport:false},{oneFooter:false},
    {fragments:0},{images:[{loaded:false}]},{clipped:['DGT']},{coveredLinks:['Google Maps']}])
    assert.throws(()=>assertCreditGeometry({...good(),...patch}));
});

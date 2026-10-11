import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertCreditGeometry} from '../tests/browser-map-credits.mjs';
const good=()=>({expanded:false,oneFooter:true,insideMenu:true,reservedHeight:'',fontSize:11,withinViewport:true,
  fitsWidth:true,fabLegendOverlap:0,links:2,text:'OpenStreetMap · DGT',contentVisible:false,images:[]});
test('credits remain available inside the menu without a persistent banner',()=>{
  assertCreditGeometry(good());assertCreditGeometry({...good(),expanded:true,contentVisible:true});
  for(const patch of [{insideMenu:false},{oneFooter:false},{reservedHeight:'40px'},{contentVisible:true},{links:0},{text:''}])
    assert.throws(()=>assertCreditGeometry({...good(),...patch}));
});
test('unreadable, overflowing or obscured map credits fail the browser check',()=>{
  for(const patch of [{fontSize:10},{fontSize:13},{withinViewport:false},{fitsWidth:false},{fabLegendOverlap:1},
    {expanded:true,contentVisible:false},{expanded:true,contentVisible:true,images:[{loaded:false}]}])
    assert.throws(()=>assertCreditGeometry({...good(),...patch}));
});

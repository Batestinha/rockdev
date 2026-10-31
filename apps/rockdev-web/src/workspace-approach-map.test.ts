import {describe,it,expect} from 'vitest';
import {approachMapDraft} from './workspace-approach-map.js';

describe('main-map access editing geometry',()=>{
  it('keeps paths open, endpoints exact and interior Free vertices editable',()=>{
    const value=approachMapDraft({editing:true,center:[-9,38],free:true,endpoints:[{id:'parking',name:'Parking',coordinate:[-9,38]},{id:'entry',name:'Entry',coordinate:[-8.99,38]}],
      drawing:{sections:[{mode:'FREE',coordinates:[[-9,38],[-8.995,38.001],[-8.99,38]]}],anchors:[[-8.99,38]]}});
    expect(value.data.features.map(f=>f.geometry.type)).toEqual(['LineString']);
    expect(value.vertices.filter(v=>v.drag).map(v=>v.drag)).toEqual([{section:0,vertex:1}]);
    expect(value.vertices.filter(v=>!v.drag).slice(0,2).map(v=>v.coordinate)).toEqual([[-9,38],[-8.99,38]]);
  });
  it('shows the owning Sector, pending anchors, preview and Follow snapping radius',()=>{
    const value=approachMapDraft({editing:true,center:[-9,38],radiusMetres:25,free:true,footprint:{type:'Polygon',coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38]]]},
      drawing:{sections:[],anchors:[[-9,38],[-8.995,38]]},candidate:{mode:'FREE',coordinates:[[-9,38],[-8.995,38]]}});
    expect(value.data.features.map(f=>f.properties?.kind)).toEqual(['anchors','candidate','sector','radius','radius']);
  });
  it('never exposes editable vertices in a historical read-only path',()=>{
    const value=approachMapDraft({editing:true,center:[-9,38],readOnly:true,free:true,drawing:{sections:[{mode:'FREE',coordinates:[[-9,38],[-8.995,38],[-8.99,38]]}],anchors:[[-8.99,38],[-8.98,38]]}});
    expect(value.vertices.every(v=>!v.drag)).toBe(true);
  });
  it('numbers one continuous path across committed sections and the active end',()=>{
    const a:[number,number]=[-9,38],b:[number,number]=[-8.999,38],c:[number,number]=[-8.998,38],d:[number,number]=[-8.997,38];
    const value=approachMapDraft({editing:true,center:a,free:true,freeFinalEndpoint:true,drawing:{sections:[{mode:'FREE',coordinates:[a,b]},{mode:'FREE',coordinates:[b,c]}],anchors:[c,d]}});
    expect(value.vertices.map(v=>v.text)).toEqual(['1','2','3','4']);
    expect(value.vertices.map(v=>v.coordinate)).toEqual([a,b,c,d]);
    expect(new Set(value.vertices.map(v=>v.text)).size).toBe(value.vertices.length);
  });
  it('lets users drag Follow waypoints while preserving the fixed parking start',()=>{
    const value=approachMapDraft({editing:true,center:[-9,38],free:false,drawing:{sections:[],mode:'FOLLOW',anchors:[[-9,38],[-8.999,38],[-8.998,38]]}});
    expect(value.vertices.filter(v=>v.drag).map(v=>v.drag)).toEqual([{section:-1,vertex:1},{section:-1,vertex:2}]);
  });

});

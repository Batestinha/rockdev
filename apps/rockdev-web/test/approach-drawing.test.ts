import {describe,it,expect} from 'vitest';
import {approachLength,type ApproachCoordinate} from '@topomare/rockdev-contracts';
import {addApproachAnchor,approachDrawingHistory,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex,
  redoApproachDrawing,undoApproachDrawing,approachSnapRadiusRing,attachApproachDrawingStart,setDirectParkingConnection,keepMatchedPrefix} from '../src/approach-drawing.js';
import {runApproachWorker} from '../src/approach-network-worker-core.js';
import {authoringNetworkFixture} from './approach-network-fixture.js';
describe('mixed approach drawing',()=>{
  it('starts routing at the first clicked point, preserves later points, and undoes the parking connector atomically',()=>{
    const parking:ApproachCoordinate=[-9,38],first:ApproachCoordinate=[-8.999,38],second:ApproachCoordinate=[-8.998,38];
    let h=approachDrawingHistory(parking);h=addApproachAnchor(h,first);h=addApproachAnchor(h,second);
    const direct=setDirectParkingConnection(h,true);
    expect(direct.present.sections[0]?.coordinates).toEqual([parking,first]);
    expect(direct.present.sections[0]?.mode==='FREE'&&direct.present.sections[0].path?.classification).toBe('OFF_PATH');
    expect(direct.present.anchors).toEqual([first,second]);expect(undoApproachDrawing(direct).present).toEqual(h.present);
    expect(setDirectParkingConnection(direct,false).present.anchors).toEqual([parking,first,second]);
    const ready=setDirectParkingConnection(approachDrawingHistory(parking),true),clicked=addApproachAnchor(ready,first);
    expect(clicked.present.anchors).toEqual([first]);expect(undoApproachDrawing(clicked).present).toEqual(ready.present);
  });
  it('preserves a routed prefix when a missing final section is drawn manually',async()=>{
    const network=authoringNetworkFixture(),start:ApproachCoordinate=[-9.085,38.445],end:ApproachCoordinate=[-9.084,38.445],final:ApproachCoordinate=[-9.084,38.444];
    let h=approachDrawingHistory(start);h=addApproachAnchor(h,end);h=addApproachAnchor(h,final);
    const result=await runApproachWorker({requestId:crypto.randomUUID(),network:network.selection.binding,manifest:network.manifest,anchors:[start,end],radiusMetres:25},[{shardId:network.shard.shardId,blob:new Blob([network.bytes])}]);
    if(result.section.mode!=='FOLLOW')throw Error('Expected OSM-only match');
    const tail=keepMatchedPrefix(h,result.section);expect(tail.present.sections).toEqual([result.section]);expect(tail.present.anchors).toEqual([end,final]);
    expect(completeApproachDrawing(commitApproachSection(tail,'FREE').present,start,final)).toHaveLength(2);
    expect(undoApproachDrawing(tail).present).toEqual(h.present);
  });
  it('attaches optional parking without replacing an unfinished path or claiming a physical trail',()=>{
    let h=approachDrawingHistory(undefined);h=addApproachAnchor(h,[-9,38]);h=addApproachAnchor(h,[-8.999,38]);
    const attached=attachApproachDrawingStart(h,[-9.001,38]);expect(attached.present.anchors).toEqual(h.present.anchors);
    const connector=attached.present.sections[0]!;expect(connector.mode==='FREE'&&connector.path?.classification).toBe('OFF_PATH');
    expect(completeApproachDrawing(commitApproachSection(attached,'FREE').present,[-9.001,38])).toHaveLength(2);
    expect(undoApproachDrawing(attached).present).toEqual(h.present);
  });
  it('commits Free and Follow sections in order, preserves exact endpoints, and restores undo/redo',async()=>{
    const network=authoringNetworkFixture(),start:ApproachCoordinate=[-9.0851,38.445],anchor:ApproachCoordinate=[-9.085,38.445],end:ApproachCoordinate=[-9.084,38.445];
    let h=approachDrawingHistory(start);h=addApproachAnchor(h,anchor);h=commitApproachSection(h,'FREE');h=addApproachAnchor(h,end);
    expect(()=>completeApproachDrawing(h.present,start,end)).toThrow('Commit the current section');
    const preview=await runApproachWorker({requestId:crypto.randomUUID(),network:network.selection.binding,manifest:network.manifest,
      anchors:h.present.anchors,radiusMetres:25},[{shardId:network.shard.shardId,blob:new Blob([network.bytes])}]);
    if(preview.section.mode!=='FOLLOW')throw Error('Expected OSM-only match');
    h=commitApproachSection(h,'FOLLOW',preview.section);
    const complete=completeApproachDrawing(h.present,start,end);expect(complete.map(s=>s.mode)).toEqual(['FREE','FOLLOW']);
    expect(complete[0]!.coordinates[0]).toEqual(start);expect(complete.at(-1)!.coordinates.at(-1)).toEqual(end);
    expect(complete[1]!.mode==='FOLLOW'&&complete[1]!.network).toEqual(network.selection.binding);
    const undone=undoApproachDrawing(h);expect(undone.present.sections).toHaveLength(1);expect(redoApproachDrawing(undone).present).toEqual(h.present);
    expect(()=>dragFreeApproachVertex(h,1,1,[-9.0845,38.4451])).toThrow('Follow vertices stay fixed');
  });
  it('edits Free interior vertices while keeping exact endpoint anchors and metre-based radius',()=>{
    const start:ApproachCoordinate=[-9,38],end:ApproachCoordinate=[-8.998,38];
    let h=approachDrawingHistory(start);h=addApproachAnchor(h,[-8.999,38]);h=addApproachAnchor(h,end);h=commitApproachSection(h,'FREE');
    const edited=dragFreeApproachVertex(h,0,1,[-8.999,38.0001]);
    expect(completeApproachDrawing(edited.present,start,end)[0]!.coordinates).toEqual([start,[-8.999,38.0001],end]);
    expect(()=>dragFreeApproachVertex(h,0,0,[-9.001,38])).toThrow('Shared endpoints');
    expect(undoApproachDrawing(edited).present).toEqual(h.present);
    for(const radius of [1,25,100]){const ring=approachSnapRadiusRing(start,radius);expect(ring).toHaveLength(49);
      for(const point of ring)expect(approachLength([start,point])).toBeCloseTo(radius,3);}
    expect(()=>approachSnapRadiusRing(start,101)).toThrow('1 to 100');
  });
  it('keeps only the parking start fixed when the final endpoint is free',()=>{
    const start:ApproachCoordinate=[-9,38],arrival:ApproachCoordinate=[-8.998,38],moved:ApproachCoordinate=[-8.9975,38.0002];
    let history=approachDrawingHistory(start);history=addApproachAnchor(history,arrival);history=commitApproachSection(history,'FREE');
    const edited=dragFreeApproachVertex(history,0,1,moved,true);
    expect(completeApproachDrawing(edited.present,start)[0]!.coordinates).toEqual([start,moved]);
    expect(()=>completeApproachDrawing(edited.present,start,arrival)).toThrow('shared segment joined');
    expect(()=>dragFreeApproachVertex(history,0,1,moved)).toThrow('Shared endpoints');
  });
});

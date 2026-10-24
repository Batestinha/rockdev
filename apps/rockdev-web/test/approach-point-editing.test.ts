import {approachPointNumbers} from '../src/approach-point-numbers.js';
import {matchApproachNetwork} from '../src/approach-combined-network.js';
import {describe,it,expect,vi} from 'vitest';
import type {ApproachCoordinate,ApproachSection} from '@topomare/rockdev-contracts';
import {approachDrawingHistory,undoApproachDrawing,completeApproachDrawing} from '../src/approach-drawing.js';
import {editSavedApproachPoint,savedPointMovable,savedPointRemovable} from '../src/approach-point-editing.js';
import {authoringNetworkFixture} from './approach-network-fixture.js';
import {runApproachWorker} from '../src/approach-network-worker-core.js';
const a:ApproachCoordinate=[-9.085,38.445],b:ApproachCoordinate=[-9.0845,38.445],c:ApproachCoordinate=[-9.084,38.445];
const revise=vi.fn();
describe('saved approach point editing',()=>{
 it('moves a join in both sections atomically and preserves parking and undo',async()=>{
  const h=approachDrawingHistory(a,[{mode:'FREE',coordinates:[a,b]},{mode:'FREE',coordinates:[b,c]}]),moved:ApproachCoordinate=[b[0],b[1]+.0001];
  const match=vi.fn();const next=await editSavedApproachPoint(h,{section:1,vertex:0,kind:'move',coordinate:moved},{allowStart:false,allowEnd:true,match,revise});
  expect(completeApproachDrawing(next.present,a).map(s=>s.coordinates)).toEqual([[a,moved],[moved,c]]);
  expect(match).not.toHaveBeenCalled();expect(undoApproachDrawing(next).present).toEqual(h.present);
  expect(savedPointMovable(h.present,0,0,false,true)).toBe(false);expect(savedPointMovable(h.present,1,0,false,true)).toBe(true);
  await expect(editSavedApproachPoint(h,{section:0,vertex:0,kind:'move',coordinate:moved},{allowStart:false,allowEnd:true,match,revise})).rejects.toThrow('parking');
 });
 it('rematches saved OSM waypoints instead of changing coordinates behind retained edge evidence',async()=>{
  const f=authoringNetworkFixture();const match=async(anchors:ApproachCoordinate[])=>runApproachWorker({requestId:crypto.randomUUID(),network:f.selection.binding,manifest:f.manifest,anchors,radiusMetres:25},[{shardId:f.shard.shardId,blob:new Blob([f.bytes])}]);
  const initial=await match([a,b,c]);const h=approachDrawingHistory(a,[initial.section]);
  const moved:ApproachCoordinate=[-9.0844,38.445];const next=await editSavedApproachPoint(h,{section:0,vertex:1,kind:'move',coordinate:moved},{allowStart:false,allowEnd:true,match,revise});
  const sections=completeApproachDrawing(next.present,a);expect(sections.every(s=>s.mode==='FOLLOW')).toBe(true);
  expect(sections.flatMap((s,i)=>s.mode==='FOLLOW'?i?s.anchors.slice(1):s.anchors:[])).toEqual([a,moved,c]);
  expect(h.present.sections).toEqual([initial.section]);
 });
 it('rematches a shared trail reference, keeps the source untouched and retains the draft on failure',async()=>{
  const section={mode:'FREE',coordinates:[a,b,c],traversal:{fromNodeId:crypto.randomUUID(),toNodeId:crypto.randomUUID(),fromOccurrence:0,toOccurrence:0}} as ApproachSection;
  const h=approachDrawingHistory(a,[section]),copy=structuredClone(h),match=vi.fn(async()=>{throw Error('No nearby trail');});
  await expect(editSavedApproachPoint(h,{section:0,vertex:1,kind:'move',coordinate:[b[0],b[1]+.01]},{allowStart:false,allowEnd:true,match,revise})).rejects.toThrow('No nearby trail');
  expect(match).toHaveBeenCalledOnce();expect(h).toEqual(copy);
 });
 it('inserts and removes saved interior points without changing the remaining route',async()=>{
  const h=approachDrawingHistory(a,[{mode:'FREE',coordinates:[a,c]}]),options={allowStart:false,allowEnd:true,match:vi.fn(),revise};
  const inserted=await editSavedApproachPoint(h,{section:0,vertex:0,kind:'insert',coordinate:b},options);
  expect(inserted.present.sections[0]!.coordinates).toEqual([a,b,c]);
  const removed=await editSavedApproachPoint(inserted,{section:0,vertex:1,kind:'remove'},options);
  expect(removed.present.sections[0]!.coordinates).toEqual([a,c]);
 });
 it('moves a routed join once, keeps consecutive numbers, and deletes it across sections',async()=>{
  const f=authoringNetworkFixture();
  const match=vi.fn(async(anchors:ApproachCoordinate[])=>matchApproachNetwork([f.shard],f.selection.binding,anchors,25,[]));
  const initial=await match([a,b,c]),h=approachDrawingHistory(a,initial.sections);
  match.mockClear();
  const next=await editSavedApproachPoint(h,{section:1,vertex:0,kind:'move',coordinate:[b[0],b[1]+.00008]},
    {allowStart:false,allowEnd:true,match,revise});
  expect(match).toHaveBeenCalledOnce();expect(approachPointNumbers(next.present).count).toBe(3);
  expect(completeApproachDrawing(next.present,a).every(s=>s.mode==='FOLLOW')).toBe(true);
  const removed=await editSavedApproachPoint(next,{section:1,vertex:0,kind:'remove'},
    {allowStart:false,allowEnd:true,match,revise});
  expect(approachPointNumbers(removed.present).count).toBe(2);
  const reopened=approachDrawingHistory(a,completeApproachDrawing(removed.present,a));
  expect(approachPointNumbers(reopened.present).count).toBe(2);
  expect(undoApproachDrawing(removed).present).toEqual(next.present);
 });
 it('removes a saved drawn join and cannot delete pinned parking or reduce a path to one point',async()=>{
  const h=approachDrawingHistory(a,[{mode:'FREE',coordinates:[a,b]},{mode:'FREE',coordinates:[b,c]}]),options={allowStart:false,allowEnd:true,match:vi.fn(),revise};
  const next=await editSavedApproachPoint(h,{section:1,vertex:0,kind:'remove'},options);
  expect(completeApproachDrawing(next.present,a).flatMap(s=>s.coordinates)).toEqual([a,c]);
  expect(savedPointRemovable(h.present,0,0,false,true)).toBe(false);
  expect(savedPointRemovable(next.present,0,1,false,true)).toBe(false);
 });
 it('groups a derived snap endpoint with its waypoint instead of hiding a number underneath another',async()=>{
  const f=authoringNetworkFixture(),off:ApproachCoordinate=[a[0],a[1]+.0001];
  const match=async(anchors:ApproachCoordinate[])=>matchApproachNetwork([f.shard],f.selection.binding,anchors,25,[]);
  const initial=await match([off,b,c]),h=approachDrawingHistory(off,initial.sections);
  expect(approachPointNumbers(h.present).count).toBe(3);
  expect(savedPointMovable(h.present,1,0,false,true)).toBe(false);
  const tiny=approachDrawingHistory(a,[{mode:'FREE',coordinates:[a,b]},{mode:'FREE',coordinates:[b,[b[0]+1e-8,b[1]]]},{mode:'FREE',coordinates:[[b[0]+1e-8,b[1]],c]}]);
  expect(approachPointNumbers(tiny.present).count).toBe(3);
 });

 it('deletes the exit waypoint after a parking connector, including its derived snap point',async()=>{
  const f=authoringNetworkFixture(),exit:ApproachCoordinate=[a[0],a[1]+.0001],parking:ApproachCoordinate=[a[0]-.0004,a[1]+.0004];
  const match=async(anchors:ApproachCoordinate[])=>matchApproachNetwork([f.shard],f.selection.binding,anchors,25,[]);
  const initial=await match([exit,b,c]);
  const h=approachDrawingHistory(parking,[{mode:'FREE',coordinates:[parking,exit]},...initial.sections]);
  expect(approachPointNumbers(h.present).count).toBe(4);
  const next=await editSavedApproachPoint(h,{section:2,vertex:0,kind:'remove'},{allowStart:false,allowEnd:true,match,revise});
  expect(approachPointNumbers(next.present).count).toBe(3);
  const sections=completeApproachDrawing(next.present,parking);
  expect(sections[0]!.coordinates).toEqual([parking,b]);expect(sections.at(-1)!.coordinates.at(-1)).toEqual(c);
 });

});

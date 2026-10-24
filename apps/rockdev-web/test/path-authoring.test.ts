import {describe,it,expect,vi} from 'vitest';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
import {readTrailResponse,TrailRequestError} from '../src/trail-api.js';
import {approachDrawingHistory,addApproachAnchor,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex} from '../src/approach-drawing.js';
import {appendTrackFix,newPathTrack,trackSection} from '../src/path-tracks.js';
import {approachMapDraft} from '../src/workspace-approach-map.js';
const at='2026-10-17T12:00:00.000Z';
describe('common path authoring',()=>{
 it('turns plain-text gateway failures into retryable trail errors without parsing them as JSON',async()=>{
  await expect(readTrailResponse(new Response('Bad Gateway',{status:502}))).rejects.toMatchObject({status:502,message:expect.stringContaining('drawing is retained')});
  await expect(readTrailResponse(new Response('<html>upstream error</html>',{status:200}))).rejects.toThrow('unreadable response');
 });
 it('joins draw sections in order, saves an active section and preserves the fixed parking start',()=>{
  let h=approachDrawingHistory([-9,38]);h=addApproachAnchor(h,[-8.999,38]);h=commitApproachSection(h,'FREE');h=addApproachAnchor(h,[-8.998,38]);
  const result=completeApproachDrawing(commitApproachSection(h,'FREE').present,[-9,38]);expect(result).toHaveLength(2);expect(result[0]!.coordinates.at(-1)).toEqual(result[1]!.coordinates[0]);
  expect(()=>dragFreeApproachVertex(h,-1,0,[-10,38])).toThrow('fixed');
 });
 it('does not draw an implicit straight route when Follow has no route preview',()=>{
  const h=approachDrawingHistory([-9,38]);h.present.anchors.push([-8.99,38.01]);
  expect(approachMapDraft({center:[-9,38],drawing:h.present,free:false}).data.features.filter(f=>f.geometry.type==='LineString')).toHaveLength(0);
  const drawing=approachMapDraft({center:[-9,38],drawing:h.present,free:true,editing:true});expect(drawing.vertices.map(v=>v.text)).toEqual(['1','2']);
 });
 it('keeps saved and historical paths visible without handles outside the editor',()=>{
  const h=approachDrawingHistory([-9,38],[{mode:'FREE',coordinates:[[-9,38],[-8.99,38]]}]);
  const reading=approachMapDraft({center:[-9,38],drawing:h.present,readOnly:true});
  expect(reading.vertices).toEqual([]);expect(reading.data.features.every(f=>f.geometry.type==='LineString')).toBe(true);
  const editing=approachMapDraft({center:[-9,38],drawing:h.present,editing:true,readOnly:true});
  expect(editing.vertices.map(v=>v.text)).toEqual(['1','2']); // A pending match disables dragging without flashing away the handles.
 });
 it('records raw accuracy and gaps without joining separate segments',()=>{
  let track=newPathTrack('GPS',{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at});
  track=appendTrackFix(track,{coordinate:[-9,38],accuracy:75,timestamp:Date.parse(at)});
  track=appendTrackFix(track,{coordinate:[-8.999,38],accuracy:4,timestamp:Date.parse(at)+2000});
  track=appendTrackFix(track,{coordinate:[-8.998,38],accuracy:6,timestamp:Date.parse(at)+40000});
  expect(track.segments).toHaveLength(2);expect(track.segments[0]!.fixes[0]!.accuracyMetres).toBe(75);
  const section=trackSection(track,0,0,1,'11111111-1111-4111-8111-111111111111');expect(section.coordinates).toHaveLength(2);expect(section.path.evidence.trackId).toBe(track.trackId);
  expect(()=>trackSection(track,0,0,2,'11111111-1111-4111-8111-111111111111')).toThrow('continuous');
 });
});

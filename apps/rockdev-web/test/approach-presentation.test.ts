import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {ApproachSectionSchema,approachLength,type ApproachCoordinate,type ApproachPathRecordV3,type ApproachSection} from '@topomare/rockdev-contracts';
import {approachPathPresentation,approachOverlayPieces,approachOverlaySignature,sectorPresentedPath} from '../src/approach-sector-clip.js';
import {accessLinePieces,googleAccessLinePieces} from '../src/access-line-pieces.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function follow(coordinates:ApproachCoordinate[],connectors:ApproachCoordinate[][]=[]):ApproachSection{
  return ApproachSectionSchema.parse({mode:'FOLLOW',coordinates,anchors:[coordinates[0],coordinates.at(-1)],
    network:{releaseId:'retained-fixture',manifestSha256:'a'.repeat(64)},radiusMetres:10,steps:[],connectors:connectors.map(coordinates=>({mode:'FREE',coordinates}))});
}
function fixture(parts:ApproachSection[][]){
  const segments=parts.map((sections,i)=>({segmentId:id(i+1),revision:1,sections})),coordinates=parts.flatMap((sections,i)=>{
    const points=sections.flatMap((section,j)=>j?section.coordinates.slice(1):section.coordinates);return i?points.slice(1):points;
  });
  const path:ApproachPathRecordV3={pathId:id(100),segmentIds:segments.map(segment=>segment.segmentId),coordinates,
    distanceMetres:approachLength(coordinates),notes:'',characteristics:[],geometryRevision:1,notesRevision:1,characteristicsRevision:1};
  return {approach:{segments},path};
}
const join=(pieces:readonly {coordinates:ApproachCoordinate[]}[])=>pieces.flatMap((piece,i)=>i?piece.coordinates.slice(1):piece.coordinates);
const terminal={outcome:'CROSSED' as const,cut:null,extensionId:null,route:null,gapMetres:0,outlineSha256:'b'.repeat(64)};

describe('Rockdev uses the owner approach presentation',()=>{
  it('keeps small FOLLOW bends and explicit connector ranges on the same vertices',()=>{
    const points:ApproachCoordinate[]=[[-9,38],[-8.9999,38],[-8.9999,38.00003],[-8.99995,38.00003],[-8.9999,38.0001]];
    const f=fixture([[follow(points,[points.slice(0,2)])]]),before=structuredClone(f),resolved=approachPathPresentation(f.approach,f.path)!;
    expect(resolved).toEqual({coordinates:points,connectorRanges:[[0,1]]});
    expect(join(approachOverlayPieces(f.approach,f.path))).toEqual(points);
    expect(sectorPresentedPath(f.path,id(200),undefined,f.approach)!.coordinates).toEqual(points);
    expect(f).toEqual(before);
  });
  it('keeps ranges aligned after start and cut remove original part boundaries',()=>{
    const parking:ApproachCoordinate=[-9,38],oldJoin:ApproachCoordinate=[-8.9998,38.0001],start:ApproachCoordinate=[-8.9996,38],bend:ApproachCoordinate=[-8.9996,38.0001],end:ApproachCoordinate=[-8.999,38.0001],cut:ApproachCoordinate=[-8.9993,38.0001];
    const f=fixture([[follow([parking,oldJoin])],[follow([oldJoin,start,bend,end])]]);
    f.path.terminal={...terminal,start:{segment:1,at:start},cut:{segment:1,at:cut}};
    f.path.presentedCoordinates=[parking,end]; // A stale older reader's smoothed projection must not override the sections.
    const expected=[parking,start,bend,cut],resolved=approachPathPresentation(f.approach,f.path)!;
    expect(resolved).toEqual({coordinates:expected,connectorRanges:[[0,1]]});
    expect(join(approachOverlayPieces(f.approach,f.path))).toEqual(expected);
    expect(approachOverlayPieces(f.approach,f.path)).toHaveLength(1);
    expect(sectorPresentedPath(f.path,id(200),undefined,f.approach)!.coordinates).toEqual(expected);
  });
  it('slices repeated loop boundaries in traversal order without removing the loop or making a chord',()=>{
    const p:ApproachCoordinate=[-9,38],a:ApproachCoordinate=[-8.999,38],b:ApproachCoordinate=[-8.9989,38.0001],c:ApproachCoordinate=[-8.998,38];
    const f=fixture([[follow([p,a,b,a],[[p,a]])],[follow([a,c],[[a,c]])]]),pieces=approachOverlayPieces(f.approach,f.path);
    expect(pieces.map(piece=>piece.coordinates)).toEqual([[p,a],[a,b,a],[a,c]]);
    expect(join(pieces)).toEqual([p,a,b,a,c]);
    expect(pieces.map(piece=>piece.connectorRanges)).toEqual([[[0,1]],[],[[0,1]]]);
  });
  it('preserves adopted attachments before the later terminal cut',()=>{
    const p:ApproachCoordinate=[-9,38],joinPoint:ApproachCoordinate=[-8.999,38],discarded:ApproachCoordinate=[-8.998,38],a:ApproachCoordinate=[-8.999,38.001],end:ApproachCoordinate=[-8.998,38.001],cut:ApproachCoordinate=[-8.9985,38.001];
    const f=fixture([[follow([p,joinPoint,discarded])],[follow([joinPoint,a,end])]]);
    f.path.terminal={...terminal,adoptedIds:[id(2)],adoptedJoins:[{segment:0,nextSegment:1,at:joinPoint}],cut:{segment:1,at:cut}};
    expect(join(approachOverlayPieces(f.approach,f.path))).toEqual([p,joinPoint,a,cut]);
  });
  it('matches the canonical stale-trim policy and rejects unavailable or disconnected parts',()=>{
    const p:ApproachCoordinate=[-9,38],a:ApproachCoordinate=[-8.999,38],b:ApproachCoordinate=[-8.998,38],f=fixture([[follow([p,a])],[follow([a,b])]]);
    // A stored cut that is not on the drawn walk is not answered with the whole walk (core 2.5.1, c0fd2f8): it would run past
    // the border, so nothing is drawn and the owner's border audit reports it. A cut on the walk is kept.
    f.path.terminal={...terminal,cut:{segment:1,at:[-7,40]}};
    expect(approachPathPresentation(f.approach,f.path)).toBeUndefined();expect(approachOverlayPieces(f.approach,f.path)).toEqual([]);
    f.path.terminal={...terminal,cut:{segment:1,at:b}};
    expect(approachPathPresentation(f.approach,f.path)!.coordinates).toEqual([p,a,b]);
    f.approach.segments[1]!.sections=[follow([[-8.999,38.1],b])];
    expect(approachPathPresentation(f.approach,f.path)).toBeUndefined();expect(approachOverlayPieces(f.approach,f.path)).toEqual([]);
    expect(sectorPresentedPath(f.path,id(200),undefined,f.approach)).toBeUndefined();
    f.approach.segments.pop();expect(approachPathPresentation(f.approach,f.path)).toBeUndefined();
    expect(sectorPresentedPath(f.path,id(200),undefined,f.approach)).toBeUndefined();
  });
  it('leaves only an inconsistent connector route unavailable while keeping its neighbour unchanged',()=>{
    const p:ApproachCoordinate=[-9,38],a:ApproachCoordinate=[-8.999,38],b:ApproachCoordinate=[-8.998,38],
      good=fixture([[follow([p,a,b])]]),bad=fixture([[follow([p,a,b],[[p,[-8,39]]])]]),before=structuredClone([good,bad]);
    const presentations=[good,bad].map(f=>sectorPresentedPath(f.path,id(200),undefined,f.approach));
    expect(presentations[0]!.coordinates).toEqual([p,a,b]);expect(presentations[1]).toBeUndefined();
    expect(approachOverlayPieces(bad.approach,bad.path)).toEqual([]);expect([good,bad]).toEqual(before);
  });
  it('does not merge solid and connector alternatives that happen to use identical coordinates',()=>{
    const coordinates:ApproachCoordinate[]=[[-9,38],[-8.999,38]];
    expect(approachOverlaySignature({coordinates,connectorRanges:[]})).not.toBe(approachOverlaySignature({coordinates,connectorRanges:[[0,1]]}));
  });
  it('does not fall back to a stale full route when the resolved trim has no traversable length',()=>{
    const p:ApproachCoordinate=[-9,38],a:ApproachCoordinate=[-8.999,38],f=fixture([[follow([p,a])]]);
    f.path.terminal={...terminal,cut:{segment:0,at:p}};
    expect(sectorPresentedPath(f.path,id(200),undefined,f.approach)).toBeUndefined();
  });
  it('retains the independently verified mapped route and only its explicit parking gap',()=>{
    const data=JSON.parse(readFileSync(new URL('./fixtures/approach-network-presentation.json',import.meta.url),'utf8'));
    const coordinates=data.coordinates as ApproachCoordinate[],f=fixture([[follow(coordinates,[coordinates.slice(0,2)])]]);
    const resolved=approachPathPresentation(f.approach,f.path)!;
    expect(resolved.coordinates).toEqual(coordinates);expect(resolved.connectorRanges).toEqual([[0,1]]);
    expect(approachLength(resolved.coordinates)).toBeCloseTo(data.lengthMetres,6);
    const pieces=accessLinePieces(resolved);
    expect(pieces.filter(piece=>piece.connector).map(piece=>piece.coordinates)).toEqual([coordinates.slice(0,2)]);
    expect(approachLength(pieces[0]!.coordinates)).toBeCloseTo(data.freeConnectorMetres,6);
    expect(googleAccessLinePieces(resolved).filter(piece=>!piece.connector).flatMap(piece=>piece.coordinates)).toEqual(coordinates.slice(1));
    let cursor=-1;
    for(const checkpoint of data.checkpoints){const next=coordinates.findIndex((point,index)=>index>cursor&&point[0]===checkpoint.coordinate[0]&&point[1]===checkpoint.coordinate[1]);expect(next).toBeGreaterThan(cursor);cursor=next;}
  });
});

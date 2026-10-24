import {describe,expect,it} from 'vitest';
import {approachExposureStars,approachSteepnessStars,approachElevationPoints,approachElevationSummary,approachGradeSummary,approachEdgeKey,approachLength,
  type ApproachSection,type ApproachNetworkEdge,type PathSectionMetadata} from '../src/index.js';
const id='00000000-0000-4000-8000-000000000001';
const metadata=(sacScale?:PathSectionMetadata['attributes']['sacScale']):PathSectionMetadata=>({schemaVersion:1,segmentId:id,revision:1,
  classification:'PHYSICAL_PATH',sources:[{sourceId:'survey',edition:'1',kind:'SURVEY',permission:'ALLOWED',recordedAt:'2026-10-17T12:00:00Z'}],
  evidence:{method:'ON_SITE',notes:'',photoIds:[]},attributes:{...(sacScale?{sacScale}:{})},derivedFrom:[]});
const points=(count:number)=>Array.from({length:count},(_,i)=>({coordinate:[i/1000,0] as [number,number],distanceMetres:i*10}));

describe('approach effort and SAC evidence',()=>{
  it('follows bends, includes both endpoints, and caps sampling of long dense paths',()=>{
    const route:[number,number][]=[[0,0],[.001,0],[.001,.001]],samples=approachElevationPoints(route,20);
    expect(samples[0]!.coordinate).toEqual(route[0]);expect(samples.at(-1)!.coordinate).toEqual(route.at(-1));
    expect(samples.every(p=>p.coordinate[1]===0||p.coordinate[0]===.001)).toBe(true);
    expect(samples.at(-1)!.distanceMetres).toBeCloseTo(approachLength(route),6);
    expect(approachElevationPoints([[0,0],[.5,0]],1)).toHaveLength(2048);
    expect(()=>approachElevationPoints([[0,0],[0,0]])).toThrow();
  });
  it('accumulates intervening climbs and descents even when the endpoints have the same height',()=>{
    const heights=[100,100,120,140,140,120,100,100,110,120,120,110,100,100];
    expect(approachElevationSummary(points(heights.length),heights)).toMatchObject({status:'COMPLETE',ascentMetres:60,descentMetres:60});
    const forward=[100,100,130,130,120,120,150,150];
    const a=approachElevationSummary(points(forward.length),forward),b=approachElevationSummary(points(forward.length),[...forward].reverse());
    expect(a.ascentMetres).toBe(b.descentMetres);expect(a.descentMetres).toBe(b.ascentMetres);
  });
  it('suppresses small oscillations and never bridges missing or invalid elevations',()=>{
    expect(approachElevationSummary(points(7),[100,100.5,99.5,100.5,99.5,100.5,100])).toMatchObject({ascentMetres:0,descentMetres:0});
    for(const missing of [null,NaN,Infinity])expect(approachElevationSummary(points(5),[100,110,missing,120,100]))
      .toMatchObject({status:'PARTIAL',ascentMetres:null,descentMetres:null,sampledFraction:.5});
    expect(approachElevationSummary(points(2),[null,null]).status).toBe('UNAVAILABLE');
    expect(()=>approachElevationSummary(points(3),[100,110])).toThrow();
  });
  it('retains a short difficult authored section and reports unknown distance separately',()=>{
    const sections:ApproachSection[]=[
      {mode:'FREE',coordinates:[[0,0],[.01,0]],path:metadata('hiking')},
      {mode:'FREE',coordinates:[[.01,0],[.0101,0]],path:metadata('alpine_hiking')},
      {mode:'FREE',coordinates:[[.0101,0],[.011,0]]},
    ];
    const summary=approachGradeSummary(sections);
    expect(summary).toMatchObject({highestKnownGrade:'T4',complete:false,ungradedSections:1});
    expect(summary.ungradedMetres).toBeCloseTo(approachLength(sections[2]!.coordinates));
    expect(summary.distribution.map(s=>s.grade)).toEqual(['T1','T4']);
    expect(approachExposureStars(summary)).toBe(1);
    expect(approachExposureStars(approachGradeSummary([]))).toBeUndefined();
  });
  it('rates sustained slopes without mistaking a missing elevation or one noisy sample for a gentle route',()=>{
    const sample=points(11);
    const gentle=approachElevationSummary(sample,sample.map(p=>100+p.distanceMetres*.05));
    const steep=approachElevationSummary(sample,sample.map(p=>100+p.distanceMetres*.2));
    expect(gentle.steepestGradePercent).toBeCloseTo(5);expect(approachSteepnessStars(gentle)).toBe(3);
    expect(steep.steepestGradePercent).toBeCloseTo(20);expect(approachSteepnessStars(steep)).toBe(1);
    expect(approachSteepnessStars(approachElevationSummary(sample,sample.map((p,i)=>i===5?null:100)))).toBeUndefined();
    expect(approachSteepnessStars(approachElevationSummary(sample,sample.map((p,i)=>i===5?130:100)))).toBe(3);
  });
  it('resolves partial and reverse OSM traversal only against its pinned release',()=>{
    const edge:ApproachNetworkEdge={edgeId:'edge-1',wayId:'1',fromNode:'1',toNode:'2',nodeIds:['1','2'],
      coordinates:[[0,0],[.004,0]],direction:'BOTH',tags:{highway:'path',sac_scale:'demanding_mountain_hiking'}};
    const section:ApproachSection={mode:'FOLLOW',network:{releaseId:'fixture',manifestSha256:'a'.repeat(64)},radiusMetres:25,
      anchors:[[.003,0],[.001,0]],steps:[{edgeId:edge.edgeId,fromFraction:.75,toFraction:.25}],coordinates:[[.003,0],[.001,0]],connectors:[]};
    expect(approachGradeSummary([section])).toMatchObject({highestKnownGrade:null,complete:false});
    const edges=new Map([[approachEdgeKey('fixture','a'.repeat(64),edge.edgeId),edge]]);
    const result=approachGradeSummary([section],edges);
    expect(result).toMatchObject({highestKnownGrade:'T3',complete:true});
    expect(result.distribution[0]!.distanceMetres).toBeCloseTo(approachLength(edge.coordinates)/2);
    expect(approachGradeSummary([{...section,network:{...section.network,manifestSha256:'b'.repeat(64)}}],edges).complete).toBe(false);
  });
});

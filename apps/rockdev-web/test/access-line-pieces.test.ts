import {describe,it,expect,vi} from 'vitest';
import {accessLineFeatures} from '@topomare/rockexplorer/map/access-presentation';
import {accessLinePieces,connectorDashFragments,googleAccessLinePieces,googleAccessOverlaySupported} from '../src/access-line-pieces.js';
import {approachPreviewHeights,approachPreviewLines} from '../src/approach-preview-geometry.js';

describe('shared access geometry across renderers',()=>{
  it('uses the same exact solid and connector vertices as MapLibre',()=>{
    const coordinates:[number,number][]=[[-9,38],[-8.9999,38],[-8.9999,38.00003],[-8.99995,38.00003],[-8.9999,38.0001]];
    const line={coordinates,connectorRanges:[[0,1]] as [number,number][]},snapshot=structuredClone(line);
    const shared=accessLineFeatures({id:'route',name:'Route',...line});
    expect(accessLinePieces(line)).toEqual(shared.map(feature=>({coordinates:(feature.geometry as GeoJSON.LineString).coordinates,connector:feature.properties!.connector})));
    expect(accessLinePieces(line)[1]!.coordinates).toEqual(coordinates.slice(1));
    expect(googleAccessLinePieces(line).filter(piece=>!piece.connector)).toEqual([{coordinates:coordinates.slice(1),connector:false}]);
    expect(line).toEqual(snapshot);
  });
  it('keeps a connector corner inside a visible dash instead of drawing across it',()=>{
    const coordinates:[number,number][]=[[0,0],[0,.00001],[.001,.00001]],fragments=connectorDashFragments(coordinates);
    expect(fragments.flat()).toContainEqual(coordinates[1]);
    for(const fragment of fragments)for(let i=1;i<fragment.length;i++){
      const a=fragment[i-1]!,b=fragment[i]!;
      expect(a[0]===b[0]||a[1]===b[1]).toBe(true);
    }
  });
  it('bounds Google objects for the maximum range count without replacing followed pieces',()=>{
    const coordinates:[number,number][]=Array.from({length:257},(_,i)=>[-9+i*.001,38]);
    const connectorRanges:[number,number][]=Array.from({length:128},(_,i)=>[i*2,i*2+1]);
    const parts=googleAccessLinePieces({coordinates,connectorRanges});
    expect(parts.filter(piece=>piece.connector).length).toBeLessThanOrEqual(256);
    expect(parts.length).toBeLessThanOrEqual(385);
    expect(parts.filter(piece=>!piece.connector)).toHaveLength(128);
  });
  it('preserves valid ranges above the old shared limit and explicitly declines an over-budget Google line',()=>{
    const coordinates:[number,number][]=Array.from({length:259},(_,i)=>[-9+i*.001,38]);
    const connectorRanges:[number,number][]=Array.from({length:129},(_,i)=>[i*2,i*2+1]),line={coordinates,connectorRanges};
    expect(accessLinePieces(line).filter(piece=>piece.connector)).toHaveLength(129);
    expect(googleAccessOverlaySupported([line])).toBe(false);
    expect(()=>googleAccessLinePieces(line)).toThrow('Continue in 2D');
  });
  it('bounds total Google objects and vertices across the view, including labels and parking markers',()=>{
    const ordinary={coordinates:[[-9,38],[-8.999,38]] as [number,number][]};
    expect(googleAccessOverlaySupported([ordinary],1)).toBe(true);
    expect(googleAccessOverlaySupported(Array.from({length:2050},()=>ordinary))).toBe(false);
    expect(googleAccessOverlaySupported([],4097)).toBe(false);
    const long={coordinates:Array.from({length:65_536},(_,i)=>[-9+i*.000001,38] as [number,number])};
    expect(googleAccessOverlaySupported(Array.from({length:5},()=>long))).toBe(false);
  });
  it('preserves all editor vertices while bounding height probes independently',()=>{
    const coordinates:[number,number][]=Array.from({length:2049},(_,i)=>[-9+i*.000001,38+(i%2)*.00001]);
    const feature:GeoJSON.Feature={type:'Feature',properties:{mode:'FOLLOW',kind:'section',source:'osm'},geometry:{type:'LineString',coordinates}};
    const lines=approachPreviewLines([feature]),sample=vi.fn((point:[number,number])=>point[0]*1000),heights=approachPreviewHeights(lines,sample);
    expect(lines[0]!.points).toEqual(coordinates);expect(lines[0]!.source).toBe('osm');
    expect(sample).toHaveBeenCalledTimes(512);expect(heights.size).toBe(coordinates.length);
    expect(heights.get(coordinates[1]!.join(','))).toBeCloseTo(coordinates[1]![0]*1000,8);
    expect(coordinates).toHaveLength(2049);
  });
  it('handles missing terrain heights without losing horizontal geometry',()=>{
    const points:[number,number][]=[[-9,38],[-8.999,38],[-8.998,38]];
    const heights=approachPreviewHeights([{points}],()=>Number.NaN,2);
    expect([...heights.values()]).toEqual([undefined,undefined,undefined]);
  });
});

import {describe,expect,it} from 'vitest';
import {preserveGoogleGroundTarget} from '../src/google-camera-anchor.js';
describe('terrain-resolved Google camera target',()=>{
  it('repairs relative-flight coordinate adjustment without discarding the resolved altitude',()=>{
    const map={center:{lng:-9.091,lat:38.4419478,altitude:148.52}};
    expect(preserveGoogleGroundTarget(map,[-9.091,38.442])).toBe(true);
    expect(map.center).toEqual({lng:-9.091,lat:38.442,altitude:148.52});
  });
  it('does not generate another SDK update for a matching target',()=>{
    const center={lng:-9.091,lat:38.442,altitude:148.52},map={center};
    expect(preserveGoogleGroundTarget(map,[-9.091,38.442])).toBe(false);expect(map.center).toBe(center);
  });
  it('retains altitude exposed by an SDK prototype getter',()=>{
    class Centre {lat=38.4;lng=-9.1;get altitude(){return 148.52;}}
    const map:{center:{lat:number;lng:number;altitude?:number}}={center:new Centre()};
    expect(Object.keys(map.center)).not.toContain('altitude');
    preserveGoogleGroundTarget(map,[-9.091,38.442]);expect(map.center.altitude).toBe(148.52);
  });
  it('rejects invalid target coordinates and never invents a ground altitude',()=>{
    const map={center:{lng:-9,lat:39}};
    expect(preserveGoogleGroundTarget(map,[NaN,39])).toBe(false);
    expect(preserveGoogleGroundTarget(map,[-8,40])).toBe(true);expect(map.center).toEqual({lng:-8,lat:40});
  });
});

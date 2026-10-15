import {afterEach,describe,it,expect,vi} from 'vitest';
import {MapLocationService,compassHeading,smoothHeading,type LocationEnvironment} from '../src/map-location-service.js';
import {locationCamera,locationCircle,googleLocationHeading} from '../src/map-location-artwork.js';
import {MapCameraHandoff} from '../src/map-camera-handoff.js';
const disposals:Array<()=>void>=[];
afterEach(()=>{for(const dispose of disposals.splice(0))dispose();vi.useRealTimers();});
function fixture(){
  vi.useFakeTimers();vi.setSystemTime(100000);
  let fix:PositionCallback=()=>{},error:PositionErrorCallback=()=>{};
  const geolocation={watchPosition:vi.fn((success:PositionCallback,fail:PositionErrorCallback|null|undefined)=>{fix=success;error=fail??(()=>{});return 17;}),clearWatch:vi.fn()};
  const target=new EventTarget(),permission=vi.fn(async()=> 'granted');
  const env:LocationEnvironment={geolocation,target:target as Window,secure:true,now:Date.now,screenAngle:()=>0,
    orientation:{requestPermission:permission} as unknown as LocationEnvironment['orientation']};
  const service=new MapLocationService(env);disposals.push(()=>service.dispose());
  const emit=(heading:number|null=null,timestamp=Date.now())=>fix({timestamp,coords:{longitude:-8,latitude:40,accuracy:8,heading,speed:1}} as GeolocationPosition);
  const orient=(heading:number)=>{const event=new Event('deviceorientation');Object.assign(event,{webkitCompassHeading:heading,webkitCompassAccuracy:5});target.dispatchEvent(event);};
  return {service,geolocation,permission,emit,orient,error:(code:number)=>error({code,message:'fixture'} as GeolocationPositionError)};
}
describe('shared map location',()=>{
  it('shares one watcher and keeps navigation alive when standalone display is disabled',()=>{
    const f=fixture(),standalone=f.service.acquire(),navigation=vi.fn(),id=f.service.geolocation.watchPosition(navigation);
    expect(f.geolocation.watchPosition).toHaveBeenCalledTimes(1);f.emit(120);expect(navigation).toHaveBeenCalledTimes(1);
    standalone.release();expect(f.geolocation.clearWatch).not.toHaveBeenCalled();f.emit();expect(navigation).toHaveBeenCalledTimes(2);
    f.service.geolocation.clearWatch(id);expect(f.geolocation.clearWatch).toHaveBeenCalledWith(17);expect(f.service.getSnapshot()).toEqual({status:'IDLE'});
  });
  it('requests compass permission synchronously, limits headings to 10 Hz, and never feeds compass updates to navigation',async()=>{
    const f=fixture(),nav=vi.fn();f.service.geolocation.watchPosition(nav);
    const permission=f.service.requestCompassAccess();expect(f.permission).toHaveBeenCalledTimes(1);await permission;
    await f.service.requestCompassAccess();expect(f.permission).toHaveBeenCalledTimes(1);
    f.emit(90);f.orient(359);expect(f.service.getSnapshot().heading).toBe(359);
    f.orient(1);expect(f.service.getSnapshot().heading).toBe(359);vi.advanceTimersByTime(100);f.orient(1);
    expect(f.service.getSnapshot().heading).toBeCloseTo(359.6);expect(nav).toHaveBeenCalledTimes(1);
  });
  it('retains GPS when compass permission is denied and uses travel heading',async()=>{
    const f=fixture();f.permission.mockResolvedValue('denied');f.service.acquire();await f.service.requestCompassAccess();f.emit(270);f.orient(90);
    expect(f.service.getSnapshot().heading).toBe(270);expect(f.service.getStatus()).toBe('READY');
  });
  it('marks stale fixes after 30 seconds and hides direction, with pause/resume and cleanup',async()=>{
    const f=fixture(),owner=f.service.acquire();await f.service.requestCompassAccess();f.emit(45);vi.advanceTimersByTime(31000);
    expect(f.service.getSnapshot()).toMatchObject({status:'STALE'});expect(f.service.getSnapshot().heading).toBeUndefined();
    owner.setActive(false);expect(f.geolocation.clearWatch).toHaveBeenCalledTimes(1);owner.setActive(true);expect(f.geolocation.watchPosition).toHaveBeenCalledTimes(2);
    owner.release();f.orient(10);expect(f.service.getSnapshot()).toEqual({status:'IDLE'});
  });
  it('allows a deliberate retry after permission changes',()=>{
    const f=fixture();f.service.acquire();f.error(1);expect(f.service.getStatus()).toBe('DENIED');f.service.retry();
    expect(f.geolocation.watchPosition).toHaveBeenCalledTimes(2);f.emit();expect(f.service.getStatus()).toBe('READY');
  });
  it('handles missing, nonabsolute and invalid headings and smooths north crossing',()=>{
    expect(compassHeading({alpha:90,beta:0,gamma:0,absolute:true},0)).toBeCloseTo(270);
    expect(compassHeading({alpha:0,beta:0,gamma:0,absolute:true},90)).toBeCloseTo(90);
    expect(compassHeading({alpha:90,beta:0,gamma:0,absolute:false},0)).toBeUndefined();
    expect(compassHeading({alpha:null,beta:0,gamma:0,absolute:true},0)).toBeUndefined();
    expect(smoothHeading(1,359)).toBeCloseTo(.4);
  });
  it('preserves bearing and tilt, fits coarse fixes, and issues explicit location camera requests',()=>{
    const fix={coordinate:[-8,40] as [number,number],accuracy:8,timestamp:0},camera={center:[-9,39] as [number,number],zoom:18,bearing:80,tilt:65};
    const shifted=locationCamera(camera,fix,400,800,300);expect(shifted).toMatchObject({zoom:18,bearing:80,tilt:65});
    expect(shifted.center[0]).toBeLessThan(fix.coordinate[0]);expect(shifted.center[1]).toBeLessThan(fix.coordinate[1]);
    expect(locationCamera(camera,fix,400,800)).toEqual({...camera,center:fix.coordinate});
    expect(locationCamera({...camera,zoom:10},fix,400,800).zoom).toBe(16);
    expect(locationCamera(camera,{...fix,accuracy:5000},400,800,300).zoom).toBeLessThan(16);
    const bridge=new MapCameraHandoff('CESIUM_3D',camera);expect(bridge.recenterLocation(fix,400,800)).toMatchObject({origin:'LOCATION',revision:1,bearing:80,tilt:65});
    expect(googleLocationHeading(fix,90,{center:{lng:-8,lat:40},range:1000,heading:90,tilt:60})).toBeCloseTo(0);
    expect(locationCircle(fix).coordinates[0]).toHaveLength(65);
  });
});

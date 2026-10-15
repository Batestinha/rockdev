import {locationCamera} from './map-location-artwork.js';
import type {LocationFix} from './map-location-service.js';
import type {MapCamera,MapCameraRequest,MapViewMode} from './map-view-policy.js';
export type CameraReader=()=>MapCamera|undefined;
const valid=(camera:MapCamera)=>camera.center.length===2&&[...camera.center,camera.zoom,camera.bearing].every(Number.isFinite)&&
  Math.abs(camera.center[0])<=180&&Math.abs(camera.center[1])<=85;
const copy=(camera:MapCamera):MapCamera=>({...camera,center:[...camera.center]});
/** The URL is a bookmark, never the source of a renderer-to-renderer handoff. */
export class MapCameraHandoff {
  private readers:Partial<Record<MapViewMode,CameraReader>>={};
  private revision=0;
  constructor(private mode:MapViewMode,private camera:MapCamera){}
  register(mode:MapViewMode,reader:CameraReader|undefined){if(reader)this.readers[mode]=reader;else delete this.readers[mode];}
  publish(mode:MapViewMode,revision:number,camera:MapCamera){
    if(mode===this.mode&&revision===this.revision&&valid(camera))this.camera=copy(camera);
  }
  transition(mode:MapViewMode):MapCameraRequest {
    const actual=this.readers[this.mode]?.();if(actual&&valid(actual))this.camera=copy(actual);
    // No valid geographic centre (e.g. sky) explicitly retains the last anchor.
    this.mode=mode;this.revision++;return this.snapshot();
  }
  locate(camera:MapCamera):MapCameraRequest {if(valid(camera))this.camera=copy(camera);this.revision++;return this.snapshot();}
  recenterLocation(fix:LocationFix,width:number,height:number,bottomInset=0):MapCameraRequest {
    const actual=this.readers[this.mode]?.();if(actual&&valid(actual))this.camera=copy(actual);
    return {...this.locate(locationCamera(this.camera,fix,width,height,bottomInset)),origin:'LOCATION'};
  }
  zoomToMinimum(zoom:number):MapCameraRequest {
    const actual=this.readers[this.mode]?.();if(actual&&valid(actual))this.camera=copy(actual);
    return this.locate({...this.camera,zoom:Math.max(this.camera.zoom,zoom)});
  }
  snapshot():MapCameraRequest{return {...copy(this.camera),revision:this.revision};}
}

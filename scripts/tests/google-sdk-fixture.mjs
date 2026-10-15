// A deliberately non-rendering SDK contract fixture. Never use it for Google
// imagery, frame-time, pixel alignment or live-provider acceptance evidence.
export function installGoogleSdkFixture(){
  const fixture=window.__rockdevGoogleFixture={maps:[],creations:0,connections:0,disconnections:0,flights:0};
  class MapElement extends HTMLElement {
    #center={lng:0,lat:0};#range=1000;#heading=0;#tilt=55;#queued=false;
    get center(){return this.#center;}set center(value){this.#center=value;this.changed();}
    get range(){return this.#range;}set range(value){this.#range=value;this.changed();}
    get heading(){return this.#heading;}set heading(value){this.#heading=value;this.changed();}
    get tilt(){return this.#tilt;}set tilt(value){this.#tilt=value;this.changed();}
    constructor(options){super();Object.assign(this,options);fixture.creations++;fixture.maps.push(this);}
    connectedCallback(){fixture.connections++;this.style.display='block';this.style.background='#243b44';
      // Explicit synthetic layout contract only: real SDK attribution still
      // needs live validation. Shadow content does not affect overlay counts.
      if(!this.shadowRoot){const root=this.attachShadow({mode:'open'}),credit=document.createElement('div');
        credit.textContent='Synthetic native provider credits';credit.dataset.fixtureNativeCredits='true';
        credit.style.cssText='position:absolute;bottom:0;left:0;right:0;height:40px;background:white;color:black';root.append(credit);}
      this.changed();}
    disconnectedCallback(){fixture.disconnections++;}
    changed(){if(!this.isConnected||this.#queued)return;this.#queued=true;
      setTimeout(()=>{this.#queued=false;if(!this.isConnected)return;
        this.cameraPosition={lat:this.center.lat+this.range*1e-7,lng:this.center.lng,altitude:(this.center.altitude??0)+this.range};
        this.dispatchEvent(new Event('gmp-centerchange'));
        this.dispatchEvent(Object.assign(new Event('gmp-steadychange'),{isSteady:true}));
      },10);
    }
    flyCameraTo({endCamera}){fixture.flights++;Object.assign(this,endCamera);
      // The real quarterly SDK can move its geographic target while resolving
      // a relative-ground flight. A no-op camera mock hid the retained-handoff
      // defect; emulate that adjustment independently of Rockdev's correction.
      if(endCamera.altitudeMode==='RELATIVE_TO_GROUND')this.center={...endCamera.center,lat:endCamera.center.lat-.000052,altitude:125};
      this.changed();}
  }
  class Marker extends HTMLElement {constructor(options){super();Object.assign(this,options);}}
  class Pin extends HTMLElement {constructor(options){super();Object.assign(this,options);}}
  class Line extends HTMLElement {constructor(options){super();Object.assign(this,options);}}
  class Polygon extends HTMLElement {constructor(options){super();
    if('path' in options||'innerPaths' in options)throw Error('Set polygon geometry after construction');Object.assign(this,options);}}
  for(const [name,Type] of [['map',MapElement],['marker',Marker],['pin',Pin],['line',Line],['polygon',Polygon]])
    customElements.define('fixture-google-'+name,Type);
  const sdk={Map3DElement:MapElement,MarkerElement:Marker,Marker3DInteractiveElement:Marker,PinElement:Pin,
    Polyline3DElement:Line,Polyline3DInteractiveElement:Line,Polygon3DElement:Polygon,Polygon3DInteractiveElement:Polygon,
    AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND',RELATIVE_TO_GROUND:'RELATIVE_TO_GROUND'}};
  window.google={maps:{importLibrary:async()=>sdk}};
  window.rockdevGoogleMapsReady();
}

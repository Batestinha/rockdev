import {PMTiles} from 'pmtiles';
import Pbf from 'pbf';
const coverage={type:'Polygon',coordinates:[[[-9.6,36.9],[-6.1,36.9],[-6.1,42.2],[-9.6,42.2],[-9.6,36.9]]]};
const common={sourceVersion:'synthetic-osm-v1',coverage,minimumZoom:10,maximumZoom:15,defaultPriority:1,
  attribution:{text:'© OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright'},
  rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:true,redistributionAllowed:true,licenseUrl:'https://www.openstreetmap.org/copyright',reviewedAt:'2026-09-17T00:00:00.000Z',basisSha256:'a'.repeat(64),useRestrictions:[]},
  archiveByteSize:16384,archiveSha256:'a'.repeat(64)};
export const osmSources=[{...common,sourceId:'portugal-trails',title:'OSM trails',kind:'VECTOR_TRAILS_PMTILES',role:'TRAIL_OVERLAY',sourceLayer:'trails',junctionSourceLayer:'trail_junctions',sourceSnapshot:'2026-09-17T00:00:00.000Z',archiveUrl:'https://browser-fixture.invalid/trails.pmtiles'},
  {...common,sourceId:'portugal-vector',title:'OSM POIs',kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',vectorSchema:'PROTOMAPS',archiveUrl:'https://browser-fixture.invalid/pois.pmtiles'}];
const header=PMTiles.prototype.getHeader,metadata=PMTiles.prototype.getMetadata,tile=PMTiles.prototype.getZxy;
const synthetic=(p:PMTiles)=>p.source.getKey().startsWith('https://browser-fixture.invalid/');
PMTiles.prototype.getHeader=async function(){return synthetic(this)?{minZoom:10,maxZoom:15,minLon:-9.6,minLat:36.9,maxLon:-6.1,maxLat:42.2,centerZoom:14,centerLon:-9.091,centerLat:38.441,tileType:1} as any:header.call(this);};
PMTiles.prototype.getMetadata=async function(){return synthetic(this)?{vector_layers:['trails','pois','earth','landcover','landuse','water','buildings','boundaries','roads','places'].map(id=>({id,fields:{}}))}:metadata.call(this);};
function mvt(z:number,x:number,y:number) {
  const [lon,lat]=((globalThis as any).cesiumFixture?.osmCenter??[-9.091,38.441]) as [number,number];
  const n=2**z,px=(lon+180)/360*n,py=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n;
  if(Math.floor(px)!==x||Math.floor(py)!==y)return;
  const cx=Math.round((px-x)*4096),cy=Math.round((py-y)*4096),p=new Pbf();
  const layer=(name:string,type:number,props:Record<string,string|number>,geometry:number[])=>p.writeMessage(3,(_,l)=>{
    const count=type===1?((globalThis as any).cesiumFixture?.osmDensity??1):1;
    l.writeStringField(1,name);
    for(let index=0;index<count;index++)l.writeMessage(2,(_,f)=>{
      f.writeVarintField(1,index+1);f.writePackedVarint(2,Object.keys(props).flatMap((key,i)=>[i,count>1&&key==='name'?Object.keys(props).length+index:i]));f.writeVarintField(3,type);
      f.writePackedVarint(4,type===1&&count>1?[9,(cx+(index%30-15)*9)*2,(cy+(Math.floor(index/30)-15)*9)*2]:geometry);
    },null);
    for(const key of Object.keys(props))l.writeStringField(3,key);
    for(const value of Object.values(props))l.writeMessage(4,(_,v)=>typeof value==='number'?v.writeDoubleField(3,value):v.writeStringField(1,value),null);
    if(count>1)for(let i=0;i<count;i++)l.writeMessage(4,(_,v)=>v.writeStringField(1,`${props.name} – Praça ${i}`),null);
    l.writeVarintField(5,4096);l.writeVarintField(15,2);
  },null);
  layer('trails',2,{name:'Fixture trail',trailClass:'PATH',accessClass:'PUBLIC'},[9,(cx-100)*2,cy*2,10,400,0]);
  layer('pois',1,{name:'Fixture viewpoint',kind:'viewpoint',min_zoom:10},[9,cx*2,cy*2]);
  layer('places',1,{name:'Fixture village',kind:'village',min_zoom:10},[9,(cx+100)*2,(cy+100)*2]);
  return p.finish().slice().buffer;
}
PMTiles.prototype.getZxy=async function(z,x,y,signal){if(!synthetic(this))return tile.call(this,z,x,y,signal);const data=mvt(z,x,y);return data?{data}:undefined;};

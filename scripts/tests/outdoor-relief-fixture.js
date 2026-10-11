import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {catalogStyle,applyTerrainSource} from '../../apps/rockdev-web/src/PlaceMap.tsx';
import {outdoorMapLayers,installOutdoorImages} from '../../apps/rockdev-web/src/outdoor-map-style.ts';
import {DEFAULT_MAP_ANNOTATIONS} from '../../apps/rockdev-web/src/map-annotations.ts';
import {OUTDOOR_LANDSCAPES} from '@topomare/rockdev-contracts';

const catalog=await (await fetch('/fixture/catalog.json')).json(),errors=[];
for(const source of catalog.sources)if(source.archiveUrl)source.archiveUrl=new URL(new URL(source.archiveUrl).pathname,location.origin).href;
const annotations={...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:true};
const outdoor=catalog.sources.find(source=>'outdoorContract' in source).sourceId;
const contours=catalog.sources.filter(source=>source.role==='LIDAR_CONTOURS').map(source=>source.sourceId);
const map=new maplibregl.Map({container:'map',style:{version:8,sources:{},layers:[]},center:[-9.04,38.47],zoom:13,
  canvasContextAttributes:{preserveDrawingBuffer:true},attributionControl:false,fadeDuration:0});
map.on('error',e=>errors.push(String(e.error)));
const idle=()=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Map idle timeout: '+errors.join(';'))),120000);
  map.once('idle',()=>{clearTimeout(timer);resolve();});map.triggerRepaint();});
await new Promise(resolve=>map.once('load',resolve));
const pixels=()=>{const canvas=map.getCanvas(),gl=canvas.getContext('webgl2');const bytes=new Uint8Array(canvas.width*canvas.height*4);
  gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);return bytes;};
async function compareToggle(ids){
  const before=pixels();for(const id of ids)map.setLayoutProperty(id,'visibility','none');await idle();
  const after=pixels();let changed=0,total=0,absolute=0;
  for(let i=0;i<before.length;i+=4){const delta=Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2]);if(delta>=12)changed++;absolute+=delta;total++;}
  for(const id of ids)map.setLayoutProperty(id,'visibility','visible');await idle();
  return {changedFraction:changed/total,meanChannelDifference:absolute/total/3};
}
function counts(){const result={};for(const f of map.queryRenderedFeatures())result[f.layer.id]=(result[f.layer.id]??0)+1;return result;}
window.relief={ready:true,map,async pose(center,zoom,{plain=false,aerial=false}={}){
  document.querySelectorAll('.land-label').forEach(node=>node.remove());
  const shade=!plain&&!aerial;
  map.setStyle(catalogStyle(catalog,aerial?'ortofotos':'portugal-vector',[outdoor,...(plain?[]:contours)],false,true,annotations,shade),{diff:false});
  await new Promise(resolve=>map.once('style.load',resolve));installOutdoorImages(map);
  map.jumpTo({center,zoom,pitch:0,bearing:0});applyTerrainSource(catalog,map,false,shade);await idle();
  const visibleShade=map.getStyle().layers.filter(l=>l.type==='hillshade'&&l.layout?.visibility==='visible').map(l=>l.id);
  const comparison=visibleShade.length?await compareToggle(visibleShade):null;
  document.getElementById('caption').textContent=`${plain?'Plain':aerial?'Aerial':'Topographic'} · zoom ${zoom} · catalog v${catalog.schemaVersion}`;
  return {center,zoom,plain,aerial,visibleShade,comparison,counts:counts(),errors:[...errors]};
},async landscapes(){
  const features=OUTDOOR_LANDSCAPES.map((landscape,i)=>{const x=-9.015+(i%5)*.008,y=38.015-Math.floor(i/5)*.008;
    return {type:'Feature',properties:{natural:landscape.kinds[0]},geometry:{type:'Polygon',coordinates:[[[x,y],[x+.007,y],[x+.007,y-.007],[x,y-.007],[x,y]]]}};});
  const layers=outdoorMapLayers(catalog,annotations,true,true).filter(l=>l.id.endsWith(':landcover')||l.id.includes(':texture-')).map(layer=>{
    const {'source-layer':ignored,...rest}=layer;return {...rest,source:'landscapes'};});
  map.setStyle({version:8,sources:{landscapes:{type:'geojson',data:{type:'FeatureCollection',features}}},layers:[
    {id:'background',type:'background',paint:{'background-color':'#fffdf4'}},...layers]},{diff:false});
  await new Promise(resolve=>map.once('style.load',resolve));installOutdoorImages(map);
  map.jumpTo({center:[-8.995,38.004],zoom:14.25,pitch:0,bearing:0});await idle();
  for(let i=0;i<features.length;i++){const label=document.createElement('div'),point=map.project([features[i].geometry.coordinates[0][0][0]+.0035,features[i].geometry.coordinates[0][0][1]-.006]);
    label.className='land-label';label.textContent=OUTDOOR_LANDSCAPES[i].label;label.style.left=point.x+'px';label.style.top=point.y+'px';document.body.append(label);}
  document.getElementById('caption').textContent='Landscape colours and symbols · actual map fill patterns';
  const textures=layers.filter(l=>l.id.includes(':texture-')).map(l=>l.id);
  return {comparison:await compareToggle(textures),counts:counts(),textures:OUTDOOR_LANDSCAPES.map(l=>l.id),errors:[...errors]};
}};

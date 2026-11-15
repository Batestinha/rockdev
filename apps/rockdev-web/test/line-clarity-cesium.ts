import {Viewer,Cartesian3,HeadingPitchRange,Matrix4,Color,Cesium3DTileset,ClassificationType} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_OFFICIAL_ROUTE} from '@topomare/rockexplorer/map/vocabulary';
import type {OsmSceneFeature} from '../src/osm-overlay-features.js';
const viewer=new Viewer('map',{baseLayer:false,geocoder:false,baseLayerPicker:false,animation:false,timeline:false,homeButton:false,
 sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
 msaaSamples:1,contextOptions:{webgl:{alpha:false,antialias:false,preserveDrawingBuffer:true}}});
viewer.scene.globe.baseColor=Color.fromCssColorString('#b9bba8');viewer.scene.globe.enableLighting=false;
const errors:string[]=[];viewer.scene.renderError.addEventListener((_scene:unknown,e:Error)=>errors.push(e.message));
const overlays=new CesiumSceneOverlays(viewer,()=>0);
const coordinates=(i:number):[number,number][]=>[[-9.1514,38.7515-i*.00014],[-9.15,38.75154-i*.00014],[-9.1486,38.7515-i*.00014]];
const examples=[...OUTDOOR_DIFFICULTIES.map(d=>({highway:'path',sac_scale:d.tag,trail_visibility:'good'})),
 {highway:'path'},{highway:'path',trail_visibility:'bad'},{highway:'via_ferrata'},
 ...['motorway','primary','secondary','residential'].map(highway=>({highway,surface:'asphalt'})),
 {highway:'residential',surface:'gravel'},{highway:'residential'},{highway:'residential',access:'private'},
 {waterway:'stream'},{waterway:'stream',intermittent:'yes'}];
const features:OsmSceneFeature[]=examples.map((properties,i)=>({key:'example-'+i,kind:i<9?'TRAIL':i<16?'ROAD':'WATER',geometry:{type:'LineString',coordinates:coordinates(i)},properties}));
await overlays.syncOsm(features,{namesEnabled:false} as never);
const accessOverlay={sectorId:'s',parkings:[],onParking(){},onPaths(){},lines:[20,21,22].map((i)=>({lineId:'access-'+i,coordinates:coordinates(i),preferred:i===21,connectorRanges:i===22?[[0,2]]:[],choices:[{approachId:'a',pathId:String(i),name:'',preferred:i===21,preferenceTier:null}]}))};
overlays.sync({hierarchyPlaces:[],accessOverlay,thematicFeatures:[
 {key:'official',name:'',geometry:{type:'LineString',coordinates:coordinates(18)},color:OUTDOOR_OFFICIAL_ROUTE.color,opacity:1,highlight:false,authorityRoute:{},lineWidth:3},
 {key:'authored',name:'',geometry:{type:'LineString',coordinates:coordinates(19)},color:'#d44138',opacity:1,highlight:false,authoredTrail:{},lineWidth:3},
]} as never,{west:-9.16,east:-9.14,south:38.74,north:38.76,zoom:17});
const look=(height:number)=>{viewer.camera.lookAt(Cartesian3.fromDegrees(-9.15,38.75,height),new HeadingPitchRange(0,-.95,650));viewer.camera.lookAtTransform(Matrix4.IDENTITY);};
look(0);
let meshReady=false;
Object.assign(window,{nativeLines:{viewer,errors,overlays,ready:true,
 count:()=>overlays.osm.entities.values.length,meshLoaded:()=>meshReady,
 classification:()=>overlays.osm.entities.values.every(e=>e.polyline?.classificationType?.getValue(viewer.clock.currentTime)===ClassificationType.BOTH),
 async mesh(){const tiles=await Cesium3DTileset.fromUrl('/fixture/tileset.json');tiles.tileFailed.addEventListener((e:{message:string})=>errors.push(e.message));tiles.tileVisible.addEventListener(()=>{meshReady=true;});viewer.scene.primitives.add(tiles);viewer.scene.globe.show=false;look(100);return true;},
}});

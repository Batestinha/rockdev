// Explicit development harness. It never obtains a session or creates field truth.
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Input } from "antd";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { RockdevMapCatalogV4Schema, type GeographicSearchEntry } from "@topomare/rockdev-contracts";
import { PlaceMap } from "../src/PlaceMap.js";
import { PlaceSearchResults } from "../src/PlaceSearchResults.js";
import { MapLayerControl, type TerrainTool } from "../src/MapLayerControl.js";
import { DEFAULT_POI_CATEGORIES } from "../src/map-annotations.js";
import { installPersistentPmtilesProtocol, verifyAndMountNationalMapPack } from "../src/offline-pmtiles.js";

const fixture = (window as unknown as { mapFixture: Record<string, unknown> }).mapFixture = {};
const addControl = maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl = function (...args) {
  if(fixture.map!==this){fixture.mapErrors=[];this.on("error",event=>{const errors=fixture.mapErrors as string[];if(errors.length<30)errors.push(String(event.error));});
    if(!fixture.baseline)this.jumpTo({center:[-9.09066,38.44043],zoom:17.6,pitch:55,bearing:340});}
  fixture.map = this; return addControl.apply(this, args);
};
const catalog = RockdevMapCatalogV4Schema.parse(await fetch("/__map_test__/catalog").then(response => response.json()));
const css = document.createElement("style");
css.textContent = `body{margin:0;font-family:system-ui,sans-serif;background:#f5f5f0;color:#172b36}main{display:grid;grid-template-columns:minmax(700px,1fr) 340px;gap:16px;padding:16px}aside{max-height:870px;overflow:auto;background:white;padding:16px} .maplibregl-map{height:850px!important;min-height:850px}button,input{font:inherit}.site-detail-stack,.map-layer-control .ant-select{width:100%}.ant-list-item-meta-title .ant-btn{white-space:normal;text-align:left;height:auto}`;
document.head.append(css);
type Camera={center:[number,number];zoom:number;pitch:number;bearing:number};
/** Archived display bytes are confined to this explicit comparison harness. */
function BaselineMap({camera}:{camera:Camera}) {
  const container=useRef<HTMLDivElement>(null);
  const mapRef=useRef<maplibregl.Map>(),cameraRef=useRef(camera);cameraRef.current=camera;
  useEffect(()=>{
    let cancelled=false,map:maplibregl.Map|undefined;
    void fetch("/__map_test__/baseline").then(response=>response.json()).then(({terrain,imagery})=>{
      if(cancelled||!container.current)return;
      for(const source of [terrain,imagery])installPersistentPmtilesProtocol((scheme,handler)=>maplibregl.addProtocol(scheme,handler),source.archiveUrl,source.sourceVersion);
      map=new maplibregl.Map({container:container.current,...cameraRef.current,style:{version:8,
        sources:{imagery:{type:"raster",tiles:[catalog.sources.find(source=>source.sourceId==="ortofotos"&&source.kind==="XYZ_RASTER")!.urlTemplate],tileSize:256},
          terrain:{type:"raster-dem",url:`pmtiles://${terrain.archiveUrl}`,tileSize:256,encoding:"terrarium",maxzoom:terrain.maximumZoom}},
        layers:[{id:"archived-imagery",type:"raster",source:"imagery",paint:{"raster-fade-duration":0}},
          {id:"archived-hillshade",type:"hillshade",source:"terrain",paint:{"hillshade-exaggeration":.35,"hillshade-shadow-color":"#40382f"}}],
        terrain:{source:"terrain",exaggeration:terrain.displayExaggeration}}});
      mapRef.current=map;map.addControl(new maplibregl.NavigationControl(),"top-left");fixture.baselineSource=terrain;
    });
    return()=>{cancelled=true;map?.remove();};
  },[]);
  useEffect(()=>{mapRef.current?.jumpTo(camera);},[camera]);
  return <div ref={container}/>;
}
function Harness() {
  const [base,setBase]=useState("ortofotos"),[overlays,setOverlays]=useState<string[]>([]);
  const [terrain,setTerrain]=useState(true),[hillshade,setHillshade]=useState(false),[buildings,setBuildings]=useState(true);
  const [names,setNames]=useState(true),[pois,setPois]=useState(true),[categories,setCategories]=useState<string[]>([...DEFAULT_POI_CATEGORIES]);
  const [tool,setTool]=useState<TerrainTool>("NONE"),[q,setQ]=useState(""),[online,setOnline]=useState(true);
  const [selection,setSelection]=useState<GeographicSearchEntry>(),[revision,setRevision]=useState(0);
  const [pack,setPack]=useState<string>(),[searchVisible,setSearchVisible]=useState(false),[packError,setPackError]=useState<string>();
  const [baseline,setBaseline]=useState<Camera>();
  fixture.baseline=baseline;
  Object.assign(fixture,{catalog,setBase,setTerrain,setHillshade,setBuildings,setNames,setPois,setCategories,setQ,setOnline,setSearchVisible,
    setBaseline,
    selectGeographic:(entry:GeographicSearchEntry)=>{fixture.geographicSelection=entry;setSelection(entry);setRevision(value=>value+1);},
    mountPack:async(blob:Blob,name:string)=>{const mounted=await verifyAndMountNationalMapPack(new File([blob],name),catalog);setPack(mounted.outerSha256);return mounted;}});
  return <main><div>{baseline?<BaselineMap camera={baseline}/>:<PlaceMap hierarchyPlaces={[]} mapCatalog={catalog} baseSourceId={base} overlaySourceIds={overlays}
    terrainEnabled={terrain} hillshadeEnabled={hillshade} buildingsEnabled={buildings} namesEnabled={names} poisEnabled={pois} poiCategories={categories}
    terrainTool={tool} coordinatePicking={false} online={online} portablePackRevision={pack} onSelect={id=>{fixture.rockdevSelection=id;}}
    onCoordinatePick={()=>undefined} onViewportChange={viewport=>{fixture.viewport=viewport;}}
    geographicSelection={selection} geographicLocateRevision={revision} onBuildingSelect={facts=>{fixture.buildingFacts=facts;}}/>}
    <p>Development verification · actual map-source bytes · no production session · © OpenStreetMap contributors · DGT</p>
  </div><aside><h2>{baseline?"Archived display comparison":"Current map verification"}</h2><MapLayerControl catalog={catalog} baseSourceId={base} overlaySourceIds={overlays}
    terrainEnabled={terrain} terrainTool={tool} onBaseSourceChange={setBase} onOverlaySourceIdsChange={setOverlays}
    onTerrainEnabledChange={setTerrain} onTerrainToolChange={setTool} namesEnabled={names} onNamesEnabledChange={setNames}
    poisEnabled={pois} onPoisEnabledChange={setPois} poiCategories={categories} onPoiCategoriesChange={setCategories}
    buildingsEnabled={buildings} onBuildingsEnabledChange={setBuildings} hillshadeEnabled={hillshade} onHillshadeEnabledChange={setHillshade}/>
    <hr/><label>Open verification map bundle<input type="file" accept=".rockdev-map-pack" onChange={event=>{
      const file=event.target.files?.[0];if(!file)return;
      void verifyAndMountNationalMapPack(file,catalog).then(mounted=>{fixture.mountedPack=mounted;setPack(mounted.outerSha256);setPackError(undefined);})
        .catch(error=>setPackError(String(error)));
    }}/></label>{packError?<p role="alert">{packError}</p>:null}
    <button onClick={()=>setSearchVisible(value=>!value)}>Toggle search verification</button>
    {searchVisible?<><Input aria-label="Place search" value={q} onChange={event=>setQ(event.target.value)}/>
      <PlaceSearchResults q={q} kind={undefined} lifecycle={undefined} includeArchived={false} online={online} offlinePlaces={[]}
        refreshVersion={0} onSelectPlace={id=>{fixture.rockdevSelection=id;}} onSelectGeographic={entry=>{fixture.geographicSelection=entry;setSelection(entry);setRevision(value=>value+1);}}/></>:null}
  </aside></main>;
}
createRoot(document.getElementById("root")!).render(<Harness/>);

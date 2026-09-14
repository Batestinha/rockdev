// Test-only historical-to-current fixture construction. No runtime catalog loader imports this file.
import { createHash } from "node:crypto";
import { canonicalJson, rectangle, RockdevCoverageV4Schema, RockdevMapCatalogV4Schema,
  type GeographicBounds, type RockdevCoverageV4, type RockdevMapCatalogV3, type RockdevMapCatalogV4, type RockdevMapSourceV4, type RockdevTrailRoutingGraphV2 } from "@topomare/rockdev-contracts";

const REVIEWED_AT="2026-09-13T00:00:00.000Z";
const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const mainland=rectangle([-9.6,36.9,-6.1,42.2]);
const madeira=rectangle([-17.28712,32.384325,-16.265312,33.128891]);
const islands: [string,string,string,GeographicBounds,number][]=[
  ["sma","Santa Maria","3dbb1054-1690-43a5-b7d7-1835d5f64ef5",[-25.189143,36.925721,-25.008796,37.025104],5015],
  ["flo","Flores","f4a95aff-dd6b-42f1-88c0-e6c05cdbed0a",[-31.273040,39.368485,-31.118960,39.530847],5014],
  ["sjo","São Jorge","a569a16d-f0ba-4aa8-a2ea-6c53b8107f1b",[-28.323446,38.527067,-27.742065,38.764176],5015],
  ["gra","Graciosa","38ec45d9-7e1b-42b2-b933-98e33869f25b",[-28.074283,39.004258,-27.935997,39.100031],5015],
  ["fai","Faial","adf5fe96-38b6-46bd-8864-983783dbd998",[-28.839383,38.509319,-28.592891,38.648480],5015],
  ["cor","Corvo","216dbe14-ca2d-4910-9bc1-cc35bd85a660",[-31.132692,39.666421,-31.078612,39.728811],5014],
  ["pic","Pico","7c4080d4-bbe2-4237-ac68-1e5c9fd1a9d3",[-28.551963,38.373903,-28.021965,38.570019],5015],
  ["ter","Terceira","c88c3cd5-65ad-4d2d-8810-f67a8031f159",[-27.382072,38.626026,-27.038869,38.805510],5015],
  ["smg","São Miguel","210c75c4-a401-4cea-b7a0-abb33b895a77",[-25.862996,37.697389,-25.127039,37.914865],5015],
];
function rights(licenseUrl:string,offlineAllowed:boolean,nonCommercial=false,reviewedAt=REVIEWED_AT) {
  return {viewAllowed:true as const,offlineAllowed,analysisAllowed:offlineAllowed,redistributionAllowed:offlineAllowed,
    licenseUrl,reviewedAt,basisSha256:digest({licenseUrl,offlineAllowed,nonCommercial,reviewedAt}),
    useRestrictions:nonCommercial?["NON_COMMERCIAL" as const]:[]};
}
export function nationalCoverageSeed():RockdevCoverageV4[] {
  const dgtUrl="https://www.dgterritorio.gov.pt/novo-catalogo-de-ortofotos-de-portugal-continental-no-centro-de-dados-da-dgt";
  const madeiraUrl="https://www.madeira.gov.pt/drote/pesquisar/ctl/ReadInformcao/mid/12143/InformacaoId/246137/UnidadeOrganicaId/46/LiveSearch/mapas";
  const defaults={product:"ORTHOPHOTO",datePrecision:"YEAR",verticalDatum:null,minimumZoom:0,maximumZoom:22,detectorEligible:false,hosted:[]};
  return [
    {...defaults,sourceId:"dgt-ortofotos-2025",sourceVersion:"2025-rgb",title:"Portugal continental · DGT Ortofotos 2025",territory:"MAINLAND",
      coverage:mainland,acquiredAt:"2025-01-01T00:00:00.000Z",resolutionMetres:0.25,horizontalCrs:"EPSG:3763",
      attribution:{text:"© DGT · Ortofotos 2025 · CC BY 4.0",url:dgtUrl},rights:rights("https://creativecommons.org/licenses/by/4.0/",true),metadataUrl:dgtUrl,
      state:"READY",stateReason:null,online:{kind:"WMS_RASTER",baseUrl:"https://cartografia.dgterritorio.gov.pt/wms/ortos2025",version:"1.3.0",
        spatialReference:"EPSG:3857",layers:"Ortos2025-RGB",styles:"",format:"image/png",tileSize:256}},
    {...defaults,sourceId:"madeira-ortofotos-2023",sourceVersion:"2023-rgb",title:"Madeira, Porto Santo e Desertas · Ortofotos 2023",territory:"MADEIRA",
      coverage:madeira,acquiredAt:"2023-01-01T00:00:00.000Z",resolutionMetres:0.1,horizontalCrs:"EPSG:5016",
      attribution:{text:"© Governo Regional da Madeira · DROTe · Ortofotos 2023",url:madeiraUrl},rights:rights(madeiraUrl,false),metadataUrl:madeiraUrl,
      state:"READY",stateReason:"Online viewing; offline redistribution rights have not been established.",online:{kind:"WMS_RASTER",
        baseUrl:"https://geoportal-irig.madeira.gov.pt/postgresql/drote/public/ortos_2023/cgi-bin/qgis_mapserv.fcgi",version:"1.3.0",
        spatialReference:"CRS:84",layers:"ortos_2023",styles:"",format:"image/png",tileSize:256}},
    ...islands.map(([code,name,record,bounds,epsg])=>{
      const metadataUrl=`https://snig.dgterritorio.gov.pt/rndg/srv/api/records/${record}/formatters/xml`;
      const fogo=code==="smg";
      // Capabilities and decoded GetMap samples verified from the deployment host
      // on 2026-09-14. Transient outages belong to provider health, not this seed.
      // WMS draws the last listed layer on top; Fogo has separate 2021 imagery.
      return {...defaults,sourceId:`azores-${code}-ortofotos-2024`,sourceVersion:fogo?"2024-rgb-fogo-2021":"2024-rgb",
        title:fogo?`${name} · Ortofotos 2024 / Lagoa do Fogo 2021`:`${name} · Ortofotos 2024`,territory:"AZORES",
        coverage:rectangle(bounds),acquiredAt:fogo?null:"2024-01-01T00:00:00.000Z",datePrecision:fogo?"UNKNOWN":"YEAR",
        resolutionMetres:0.1,horizontalCrs:`EPSG:${epsg}`,
        attribution:{text:"© SRAAC/GRA",url:metadataUrl},rights:rights(metadataUrl,true,true,"2026-09-14T00:00:00.000Z"),metadataUrl,
        state:"READY",stateReason:fogo?"2024 island imagery; Lagoa do Fogo and its surroundings use 2021 imagery.":null,
        online:{kind:"WMS_RASTER",baseUrl:`https://ambiente.azores.gov.pt/qgisserver/${code}/orto2024/qgis_mapserv.fcgi`,version:"1.3.0",
          spatialReference:"CRS:84",layers:`ortofotomapa_2024_${code}${fogo?",ortofotomapa_2021_fogo":""}`,styles:"",format:"image/png",tileSize:256}};
    }),
  ].map(source=>RockdevCoverageV4Schema.parse(source));
}

/** An explicit v4 projection leaves historical catalog/pack bindings intact. */
export function nationalMapCatalog(legacy:RockdevMapCatalogV3,artifacts?:{
  terrain?:{revision:string;fileName:string;sha256:string;byteSize:number;maximumZoom:number;attribution:string};
  trails?:{source:RockdevMapSourceV4;graph:RockdevTrailRoutingGraphV2};
}):RockdevMapCatalogV4 {
  const coverage=nationalCoverageSeed();
  const dgt=coverage.find(s=>s.sourceId==="dgt-ortofotos-2025")!;
  for(const source of legacy.sources) {
    if(source.kind==="COMPOSITE_IMAGERY" && source.online.baseUrl==="https://cartografia.dgterritorio.gov.pt/wms/ortos2025") {
      dgt.hosted.push({archiveUrl:source.archiveUrl,archiveSha256:source.archiveSha256,archiveByteSize:source.archiveByteSize,
        coverage:source.coverage,minimumZoom:source.minimumZoom,maximumZoom:source.maximumZoom});
    }
  }
  const territories=[{id:"MAINLAND" as const,area:mainland},{id:"MADEIRA" as const,area:rectangle([-17.5,29.7,-15.7,33.3])},
    {id:"AZORES" as const,area:rectangle([-31.7,36.8,-24.7,39.9])}];
  const territory={type:"MultiPolygon" as const,coordinates:territories.map(t=>t.area)
    .flatMap(area=>area.type==="Polygon"?[area.coordinates]:area.coordinates)};
  const origin=new URL(legacy.sources.find(s=>"archiveUrl" in s)!.archiveUrl).origin;
  const sources:RockdevMapSourceV4[]=[...legacy.sources];
  if(artifacts?.terrain) {
    const t=artifacts.terrain,metadataUrl="https://registry.opendata.aws/copernicus-dem/";
    sources.push({sourceId:"portugal-copernicus-dsm",sourceVersion:t.revision,title:"Portugal · Copernicus GLO-30 surface model",
      role:"LIDAR_DEM",kind:"RASTER_DEM_PMTILES",minimumZoom:0,maximumZoom:t.maximumZoom,defaultPriority:1,
      coverage:rectangle([-32,29,-5.9,42.5]),encoding:"terrarium",tileSize:256,verticalDatum:"EPSG:3855 (EGM2008)",terrainModel:"DSM",
      resolutionClass:"BASE",nativeResolutionMetres:30,terrainPurpose:"VISUALIZATION",displayExaggeration:1,
      archiveUrl:`${origin}/maps/${t.fileName}`,archiveSha256:t.sha256,archiveByteSize:t.byteSize,
      attribution:{text:t.attribution,url:metadataUrl},rights:rights("https://spacedata.copernicus.eu/en/web/guest/collections/copernicus-digital-elevation-model/",true)});
  }
  if(artifacts?.trails)sources.unshift(artifacts.trails.source);
  for(const source of sources) {
    if(source.role==="IMAGERY_BASEMAP"||source.role==="LIDAR_SLOPE"||source.role==="LIDAR_CONTOURS")continue;
    const product=source.kind==="RASTER_DEM_PMTILES"?("terrainModel" in source&&source.terrainModel==="DSM"?"DSM":"DTM"):
      source.role==="VECTOR_BASEMAP"?"VECTOR":source.role==="TRAIL_OVERLAY"?"TRAILS":"GEOLOGY";
    const national=source.sourceId==="portugal-vector"||source.sourceId==="portugal-copernicus-dsm"||source===artifacts?.trails?.source;
    for(const t of national?territories:territories.slice(0,1)) {
      coverage.push(RockdevCoverageV4Schema.parse({sourceId:`${source.sourceId}:${t.id.toLowerCase()}`,sourceVersion:source.sourceVersion,
        title:source.title,territory:t.id,product,coverage:national?t.area:source.coverage,
        acquiredAt:source.kind==="VECTOR_TRAILS_PMTILES"?source.sourceSnapshot:null,datePrecision:source.kind==="VECTOR_TRAILS_PMTILES"?"INSTANT":"UNKNOWN",
        resolutionMetres:source.kind==="RASTER_DEM_PMTILES"?source.nativeResolutionMetres:null,
        horizontalCrs:source.kind==="RASTER_DEM_PMTILES"&&product==="DTM"?"EPSG:3763":"EPSG:4326",
        verticalDatum:source.kind==="RASTER_DEM_PMTILES"?source.verticalDatum:null,
        attribution:source.attribution,rights:source.rights,metadataUrl:source.attribution.url,
        minimumZoom:source.minimumZoom,maximumZoom:source.maximumZoom,state:"READY",stateReason:product==="DSM"?"Copernicus GLO-30 DSM, 2021 release; mainly 2011–2015 acquisitions with older infill. Visualization only.":null,
        detectorEligible:false,hosted:"archiveUrl" in source?[{archiveUrl:source.archiveUrl,archiveSha256:source.archiveSha256,
          archiveByteSize:source.archiveByteSize,coverage:source.coverage,minimumZoom:source.minimumZoom,maximumZoom:source.maximumZoom}]:[]}));
    }
  }
  for(const t of territories)if(!coverage.some(s=>s.product==="GEOLOGY"&&s.territory===t.id))coverage.push(RockdevCoverageV4Schema.parse({
    sourceId:`geology:${t.id.toLowerCase()}`,sourceVersion:"unconfigured",title:"Geological context",territory:t.id,product:"GEOLOGY",coverage:t.area,
    acquiredAt:null,datePrecision:"UNKNOWN",resolutionMetres:null,horizontalCrs:"EPSG:4326",verticalDatum:null,
    attribution:{text:"LNEG / regional geological providers",url:"https://www.lneg.pt/"},rights:rights("https://www.lneg.pt/",false),
    metadataUrl:"https://www.lneg.pt/",minimumZoom:0,maximumZoom:22,state:"UNAVAILABLE",stateReason:"No verified licensed geological source has been configured for this territory.",detectorEligible:false,hosted:[]}));
  const catalogVersion=`national-${digest({legacy:legacy.catalogVersion,coverage,routing:artifacts?.trails?.graph??null}).slice(0,32)}`;
  return RockdevMapCatalogV4Schema.parse({schemaVersion:4,contract:"topomare.rockdev.map-catalog.v4",catalogVersion,
    generatedAt:legacy.generatedAt,territory,use:"NON_COMMERCIAL",coverage,
    sources:[...sources,{sourceId:"ortofotos",sourceVersion:catalogVersion,title:"Ortofotos · Portugal",
      role:"IMAGERY_BASEMAP",kind:"XYZ_RASTER",mosaic:true,coverage:territory,minimumZoom:0,maximumZoom:22,defaultPriority:1000,
      tileSize:256,urlTemplate:`${origin}/api/v4/rockdev/map-tiles/ortofotos/${catalogVersion}/{z}/{x}/{y}.png`,
      attribution:{text:"© DGT · Governo Regional da Madeira · SRAAC/GRA",url:dgt.metadataUrl},
      rights:rights(dgt.metadataUrl,false,true)}],
    ...(artifacts?.trails?{trailRoutingGraph:artifacts.trails.graph}:legacy.trailRoutingGraph?{trailRoutingGraph:legacy.trailRoutingGraph}:{})});
}

import {MapLayerCatalogSchema,DiscoveryScanCoverageSchema} from '@topomare/rockdev-contracts';
export const emptyMapLayers=MapLayerCatalogSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-layers.v1',
  revision:'0',generatedAt:'2026-09-17T00:00:00.000Z',layers:[]});
export const emptyScanCoverage=DiscoveryScanCoverageSchema.parse({schemaVersion:7,contract:'topomare.rockdev.discovery-coverage.v7',
  generatedAt:'2026-09-17T00:00:00.000Z',cellSizeMetres:512,aggregated:false,summaryScope:'VISIBLE_CELLS',summary:null,features:[]});

const footprint={type:'Polygon',coordinates:[[[-9.2,38.3],[-9,38.3],[-9,38.6],[-9.2,38.6],[-9.2,38.3]]]};
export const rasterMapLayers=MapLayerCatalogSchema.parse({...emptyMapLayers,revision:'7',layers:[{
  id:'discovery-elevation',title:'Terrain elevation',kind:'ELEVATION',modality:'LIDAR',revision:'7',availability:'READY',
  minimumZoom:13,maximumZoom:19,tiles:'/api/v4/rockdev/map-layer-tiles/discovery-elevation/7/{z}/{x}/{y}.png',
  valueTiles:'/api/v4/rockdev/map-layer-tiles/discovery-elevation/7/{z}/{x}/{y}.values.png',encoding:'TERRARIUM',units:'m',
  legend:[{value:0,color:'#253494'},{value:100,color:'#41b6c4'}],sources:[{sourceId:'fixture-lidar',sourceVersion:'fixture-v1',sourceSha256:'a'.repeat(64),
    acquiredAt:'2026-01-01T00:00:00.000Z',nativeResolutionMetres:2,verticalDatum:'Fixture datum',attribution:'Synthetic data',license:'Fixture'}],
  cells:[{sourceSha256:'a'.repeat(64),footprint}],sourcesTruncated:false,footprint,offlineAllowed:true,delivery:'IMMUTABLE',
},{id:'lneg-geological-sheets',title:'LNEG · Cartas geológicas 1:50 000',kind:'GEOLOGY',modality:null,revision:'7',availability:'READY',
  minimumZoom:8,maximumZoom:17,tiles:'/api/v4/rockdev/map-layer-tiles/lneg-geological-sheets/7/{z}/{x}/{y}.png',
  legend:[],sources:[],cells:[],sourcesTruncated:false,footprint:null,offlineAllowed:false,delivery:'LIVE',
  provider:{title:'LNEG — Carta Geológica de Portugal',url:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/',
    attribution:'LNEG',scale:50000,note:'Published sheets; online only. Each sheet has its own legend and notes.'}}]});

import sharp from 'sharp';
import {z} from 'zod';
import {MapLayerDescriptorSchema,MapLayerInspectionSchema} from '@topomare/rockdev-contracts';

export const LNEG_LAYER_ID='lneg-geological-sheets';
const portal='https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/';
export function lnegLayer(revision:string) {
  return MapLayerDescriptorSchema.parse({id:LNEG_LAYER_ID,title:'LNEG · Cartas geológicas 1:50 000',kind:'GEOLOGY',
    modality:null,revision,availability:'READY',minimumZoom:8,maximumZoom:15,
    tiles:`/api/v4/rockdev/map-layer-tiles/${LNEG_LAYER_ID}/${revision}/{z}/{x}/{y}.png`,
    legend:[],sources:[],cells:[],sourcesTruncated:false,footprint:null,offlineAllowed:false,delivery:'LIVE',
    provider:{title:'LNEG — Carta Geológica de Portugal',attribution:'LNEG — Laboratório Nacional de Energia e Geologia, I.P.',
      url:portal,scale:50000,note:'Published sheet mosaic. Gaps are unpublished or unavailable sheets. Inspect a sheet for its own legend and explanatory notes. Live service; not an immutable survey measurement.'}});
}
async function boundedGet(url:URL,limit:number) {
  const response=await fetch(url,{signal:AbortSignal.timeout(12000),redirect:'error',headers:{accept:'application/json,image/png,image/jpeg'}});
  if(!response.ok||!response.body)throw Error(`LNEG service unavailable (${response.status})`);
  if(Number(response.headers.get('content-length'))>limit){await response.body.cancel();throw Error('LNEG response exceeds its byte budget');}
  const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>limit)throw Error('LNEG response exceeds its byte budget');parts.push(value);}}
  finally{await reader.cancel();}
  return Buffer.concat(parts);
}
const sheetResponse=z.object({features:z.array(z.object({attributes:z.object({
  Codigo:z.string().max(40),Nome:z.string().max(200),Ano:z.number().int().nullable(),
  Edicao:z.string().max(200).nullable(),Digital:z.string().max(100).nullable(),FileCarta:z.number().nullable(),FileNoticia:z.number().nullable(),
})})).max(8)});
const legendResponse=z.object({layers:z.array(z.object({layerId:z.number().int(),layerName:z.string().max(200),
  legend:z.array(z.object({label:z.string().max(500),contentType:z.string().max(80),imageData:z.string().max(40000),
    width:z.number().int(),height:z.number().int()}).passthrough()).max(100)}).passthrough()).max(32)}).passthrough();
export function parseLnegLegend(input:unknown) {
  const layers=legendResponse.parse(input).layers;
  const items=layers.filter(layer=>layer.layerId===4||layer.layerId===5).flatMap(layer=>layer.legend)
    .filter(item=>item.contentType==='image/png'&&item.width>0&&item.height>0&&item.width<=64&&item.height<=64&&
      item.imageData.length<=16_384&&/^[A-Za-z0-9+/]*={0,2}$/u.test(item.imageData))
    .map(item=>({label:item.label,image:`data:image/png;base64,${item.imageData}`}));
  return {source:'LNEG CGP50k sheet mosaic',scale:50000,items,
    note:'This key explains sheet-mosaic symbols. Lithology and age symbols vary by printed geological sheet; inspect a point to open its sheet and complete legend.'};
}

/** This allowlisted live display service never enters the discovery evidence pipeline. */
export class LnegMapService {
  private readonly cache=new Map<string,{at:number;bytes:Buffer}>();
  private readonly pending=new Map<string,Promise<Buffer>>();
  private legendCache?:{at:number;value:ReturnType<typeof parseLnegLegend>};
  async legend() {
    if(this.legendCache&&Date.now()-this.legendCache.at<86_400_000)return this.legendCache.value;
    const value=parseLnegLegend(JSON.parse((await boundedGet(new URL('https://sig.lneg.pt/server/rest/services/CGP50k/MapServer/legend?f=json'),512_000)).toString('utf8')));
    this.legendCache={at:Date.now(),value};return value;
  }
  async tile(z:number,x:number,y:number) {
    if(!Number.isInteger(z)||z<8||z>15||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)
      throw Error('LNEG tile coordinates are outside the supported range');
    const key=`${z}/${y}/${x}`,hit=this.cache.get(key);if(hit&&Date.now()-hit.at<300000)return hit.bytes;
    const existing=this.pending.get(key);if(existing)return existing;
    const task=(async()=>{
      const bytes=await boundedGet(new URL(`https://sig.lneg.pt/server/rest/services/CGP50k/MapServer/tile/${key}`),2*1024**2);
      const image=sharp(bytes,{limitInputPixels:256*256,failOn:'warning'}),meta=await image.metadata();
      if(meta.width!==256||meta.height!==256)throw Error('LNEG tile is not a 256-pixel map image');
      const png=await image.ensureAlpha().png().toBuffer();this.cache.set(key,{at:Date.now(),bytes:png});
      while(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);
      return png;
    })();this.pending.set(key,task);try{return await task;}finally{this.pending.delete(key);}
  }
  async inspect(revision:string,coordinates:[number,number][]) {
    if(coordinates.length!==1)throw Error('Inspect one geological location at a time');
    const coordinate=coordinates[0]!;
    const url=new URL('https://sig.lneg.pt/server/rest/services/geoPortal/CartografiaOficial/MapServer/2/query');
    url.search=new URLSearchParams({f:'json',geometry:JSON.stringify({x:coordinate[0],y:coordinate[1],spatialReference:{wkid:4326}}),
      geometryType:'esriGeometryPoint',inSR:'4326',spatialRel:'esriSpatialRelIntersects',returnGeometry:'false',
      outFields:'Codigo,Nome,Ano,Edicao,Digital,FileCarta,FileNoticia',resultRecordCount:'8'}).toString();
    const result=sheetResponse.parse(JSON.parse((await boundedGet(url,65536)).toString('utf8')));
    const sheets=result.features.map(({attributes:a})=>({code:a.Codigo.trim(),title:a.Nome,year:a.Ano,edition:a.Edicao,
      published:a.FileCarta===1,hasExplanatoryNotes:a.FileNoticia===1,url:portal+encodeURIComponent(a.Codigo.trim())}));
    return MapLayerInspectionSchema.parse({layerId:LNEG_LAYER_ID,revision,samples:[{coordinate,
      status:sheets.some(s=>s.published)?'COMPLETE':'UNAVAILABLE',value:null,sheets,retrievedAt:new Date().toISOString(),
      note:'Scale 1:50 000. Use the legend printed on each sheet. This image does not supply numeric lithology or field confirmation.'}]});
  }
}

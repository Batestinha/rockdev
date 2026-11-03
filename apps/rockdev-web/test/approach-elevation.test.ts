import {readFile} from 'node:fs/promises';
import {crc32,deflateSync} from 'node:zlib';
import {describe,expect,it,vi} from 'vitest';
import {RockdevMapCatalogV4Schema,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {approachElevationSource,measureApproachElevation} from '../src/approach-elevation.js';
import {rawTerrainPixels,displayTerrainPixels} from '../src/display-terrain-png.js';

const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(new URL('../../../scripts/tests/discovery-geospatial-fixture.json',import.meta.url),'utf8')).catalog);
const original=catalog.sources.find(source=>source.kind==='RASTER_DEM_PMTILES')!;
if(original.kind!=='RASTER_DEM_PMTILES')throw Error('Terrain fixture missing');
const tx=7777,ty=6310,world=2**14*256;
const coordinate=(x:number,y=100):[number,number]=>[(tx*256+x+.5)/world*360-180,
  Math.atan(Math.sinh(Math.PI*(1-2*(ty*256+y+.5)/world)))*180/Math.PI];
const source={...original,minimumZoom:14,maximumZoom:14,tileSize:256 as const,terrainModel:'DTM' as const,terrainPurpose:'VISUALIZATION' as const,nativeResolutionMetres:10,
  coverage:{type:'Polygon' as const,coordinates:[[coordinate(0,0),coordinate(255,0),coordinate(255,255),coordinate(0,255),coordinate(0,0)]]}};
const chunk=(name:string,data:Buffer)=>{const type=Buffer.from(name),length=Buffer.alloc(4),crc=Buffer.alloc(4);
  length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([length,type,data,crc]);};
function terrain(gap=false){
  const width=256,raw=Buffer.alloc((width*4+1)*width),header=Buffer.alloc(13);
  header.writeUInt32BE(width);header.writeUInt32BE(width,4);header[8]=8;header[9]=6;
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    const metres=100+Math.max(0,60-Math.abs(x-128)),encoded=Math.round((metres+32768)*256),offset=y*(width*4+1)+1+x*4;
    raw[offset]=encoded>>>16;raw[offset+1]=encoded>>>8&255;raw[offset+2]=encoded&255;raw[offset+3]=gap&&x>=120&&x<=135?0:255;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
describe('automatic approach elevation from immutable terrain tiles',()=>{
  it('decodes and samples a real hill PNG, accumulating ascent and descent instead of endpoint difference',async()=>{
    const bytes=terrain(),read=vi.fn(async()=>new Uint8Array(bytes));
    const result=await measureApproachElevation([coordinate(70),coordinate(185)],source,new AbortController().signal,read);
    expect(result.status).toBe('COMPLETE');expect(result.ascentMetres).toBeGreaterThan(50);expect(result.descentMetres).toBeGreaterThan(50);
    expect(result.source).toMatchObject({id:source.sourceId,version:source.sourceVersion,sha256:source.archiveSha256,displayProduct:true});
    expect(read.mock.calls.length).toBeLessThan(5);
  });
  it('preserves nodata alpha and withholds whole-path totals when the middle has no terrain',async()=>{
    const bytes=terrain(true),raw=await rawTerrainPixels(bytes),display=await displayTerrainPixels(bytes),offset=(100*256+125)*4;
    expect(raw.data[offset+3]).toBe(0);expect(display.data[offset+3]).toBe(255);
    const result=await measureApproachElevation([coordinate(70),coordinate(185)],source,new AbortController().signal,async()=>bytes);
    expect(result).toMatchObject({status:'PARTIAL',ascentMetres:null,descentMetres:null});expect(result.sampledFraction).toBeLessThan(1);
  });
  it('does not turn missing, corrupt or cancelled tile reads into plausible elevations',async()=>{
    const route=[coordinate(70),coordinate(185)];
    for(const read of [async()=>undefined,async()=>new Uint8Array([1,2]),async()=>{throw Error('offline');}]){
      expect(await measureApproachElevation(route,source,new AbortController().signal,read)).toMatchObject({status:'UNAVAILABLE',ascentMetres:null});
    }
    const controller=new AbortController();controller.abort();
    await expect(measureApproachElevation(route,source,controller.signal,async()=>terrain())).rejects.toThrow();
  });
  it('rejects surface models and sources that do not cover the complete approach',()=>{
    const at:[number,number]=[-9.1,38.45];
    const dem={...source,terrainModel:'DTM'},dsm={...source,terrainModel:'DSM'};
    expect(approachElevationSource({...catalog,sources:[dsm]} as RockdevMapCatalog,[at])).toBeUndefined();
    expect(approachElevationSource({...catalog,sources:[{...dem,rights:{...dem.rights,analysisAllowed:false}}]} as RockdevMapCatalog,[coordinate(70)])).toBeUndefined();
    expect(approachElevationSource({...catalog,sources:[dem]} as RockdevMapCatalog,[at,[0,0]])).toBeUndefined();
    expect(approachElevationSource({...catalog,sources:[{...dem,sourceId:'dgt-mainland-topographic-terrain',rights:{...dem.rights,analysisAllowed:false}}]} as RockdevMapCatalog,[coordinate(70)])?.sourceId).toBe('dgt-mainland-topographic-terrain');
    expect(approachElevationSource({...catalog,sources:[dem]} as RockdevMapCatalog,[coordinate(70)])?.sourceId).toBe(dem.sourceId);
    expect(approachElevationSource({...catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',navigationEnabled:false,navigationDatasets:[],sources:[dem]} as RockdevMapCatalog,[coordinate(70)])?.sourceId).toBe(dem.sourceId);
  });
  it('withholds totals when the path crosses a footprint hole even if both endpoints and the tile are valid',async()=>{
    const ring=(west:number,east:number)=>[coordinate(west,80),coordinate(east,80),coordinate(east,120),coordinate(west,120),coordinate(west,80)];
    const withHole={...source,coverage:{type:'Polygon' as const,coordinates:[ring(50,200),ring(115,140)]}};
    const result=await measureApproachElevation([coordinate(70),coordinate(185)],withHole,new AbortController().signal,async()=>terrain());
    expect(result).toMatchObject({status:'PARTIAL',ascentMetres:null,descentMetres:null});
    expect(result.sampledFraction).toBeGreaterThan(0);expect(result.sampledFraction).toBeLessThan(1);
  });
});

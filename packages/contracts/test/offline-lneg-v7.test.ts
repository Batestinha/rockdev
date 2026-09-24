import {describe,it,expect} from 'vitest';
import {OfflineLnegRegionSchema,offlineLnegContext} from '../src/geology-offline.js';
const polygon=(w:number,s:number,e:number,n:number)=>({type:'Polygon' as const,coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]});
const artifact=(digit:string)=>({key:`discovery/artifacts/sha256/${digit}${digit}/${digit.repeat(64)}`,
  sha256:digit.repeat(64),byteSize:100,mediaType:'image/png'});
const originals=([['RASTER','a'],['WORLD_FILE','b'],['PDF','c'],['LEGEND_IMAGE','d'],['TERMS','1']] as const)
  .map(([kind,digit])=>({kind,artifact:artifact(digit),url:'https://geoportal.lneg.pt/map',acquiredAt:'2026-09-24T12:00:00Z'}));
const map=(id:string,scale:50000|200000|1000000,footprint:ReturnType<typeof polygon>)=>({id,scale,title:id,
  sourcePage:'https://geoportal.lneg.pt/map',footprint,alignmentErrorMetres:1,
  georeference:{sourceCrs:'EPSG:3763',checkedControlPoints:3,report:artifact('f')},
  rights:{attribution:'LNEG',expression:'CC BY 4.0',offlineAllowed:true},originals,printedLegends:[artifact('d')],
  tiles:{artifact:artifact('e'),minimumZoom:8,maximumZoom:15}});
describe('frozen v7 LNEG selection',()=>{
  it('keeps OGC scale precedence and returns all matching local maps at a seam',()=>{
    const packet=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',
      revision:'12',releaseId:'22f42ff8-2c13-4d29-ad19-142d86e33f10',manifestSha256:'f'.repeat(64),
      bounds:{west:0,south:0,east:3,north:3},observedAt:'2026-09-24T12:00:00Z',
      features:[{unit:{collectionId:'50k',featureId:'a',scale:50000,name:'Fine',lithology:null,age:null},geometry:polygon(0,0,1,1)},
        {unit:{collectionId:'200k',featureId:'b',scale:200000,name:'Middle',lithology:null,age:null},geometry:polygon(0,0,2,2)},
        {unit:{collectionId:'1m',featureId:'c',scale:1000000,name:'Coarse',lithology:null,age:null},geometry:polygon(0,0,3,3)}],
      maps:[map('west',50000,polygon(0,0,.5,1)),map('east',50000,polygon(.5,0,1,1)),
        map('middle',200000,polygon(0,0,2,2)),map('coarse',1000000,polygon(0,0,3,3))]});
    expect(offlineLnegContext(packet,[.5,.5])).toMatchObject({selectedScale:50000,maps:[{id:'west'},{id:'east'}]});
    expect(offlineLnegContext(packet,[1.5,1.5])).toMatchObject({selectedScale:200000,maps:[{id:'middle'}]});
    expect(offlineLnegContext(packet,[2.5,2.5])).toMatchObject({selectedScale:1000000,maps:[{id:'coarse'}]});
    expect(offlineLnegContext(packet,[0,2.9]).selectedScale).toBe(1000000);
  });
});

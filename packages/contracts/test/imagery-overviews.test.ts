import {describe,it,expect} from 'vitest';
import {ImageryOverviewPayloadSchema,ImageryOverviewReceiptSchema,assertImageryOverviewParent} from '../src/rockdev-imagery-overviews.js';
import {FrozenPackImagerySchema} from '../src/rockdev-pack-imagery.js';
const artifact=(sha:string)=>({key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:256,mediaType:'application/vnd.pmtiles'});
const resources={cpuThreads:1,peakRssMiB:20,wallSeconds:1};
const product={kind:'IMAGERY',display:artifact('a'.repeat(64)),minimumZoom:13,maximumZoom:19,resolutionMetres:.25};
const parent={schemaVersion:1,contract:'topomare.rockdev.map-publication.v1',status:'COMPLETED',scanJobId:'10000000-0000-4000-8000-000000000001',
  sourceSha256:'b'.repeat(64),rasterSha256:'c'.repeat(64),derivation:'DISCOVERY_MAP_NATIVE_V1',modality:'VISUAL',
  coreBounds:[0,0,512,512],footprint:{type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]]]},
  validCorePixels:100,totalCorePixels:100,products:[product,{...product,kind:'COVERAGE'}],imageDigest:`sha256:${'d'.repeat(64)}`,resources};
const payload={derivation:'PUBLISHED_RGB_OVERVIEW_V1',publicationRevision:'3',sourceSha256:parent.sourceSha256,input:product.display,
  minimumSourceZoom:13,maximumSourceZoom:19};
const overview={revision:'4',receipt:{schemaVersion:1,contract:'topomare.rockdev.imagery-overview.v1',status:'COMPLETED',input:payload,
  display:artifact('e'.repeat(64)),minimumZoom:0,maximumZoom:12,tileCount:20,imageDigest:parent.imageDigest,resources}};
describe('display-only overview binding',()=>{
  it('rejects raw imagery and a substituted publication or source',()=>{
    expect(assertImageryOverviewParent(payload,'3',parent)).toEqual(payload);
    expect(()=>assertImageryOverviewParent(payload,'4',parent)).toThrow();
    expect(()=>assertImageryOverviewParent(payload,'3',{...parent,modality:'LIDAR'})).toThrow();
    expect(()=>assertImageryOverviewParent({...payload,input:artifact('f'.repeat(64))},'3',parent)).toThrow();
    expect(ImageryOverviewPayloadSchema.safeParse({...payload,input:{...payload.input,mediaType:'image/tiff'}}).success).toBe(false);
  });
  it('requires distinct lower-zoom output and freezes the overview revision',()=>{
    expect(ImageryOverviewReceiptSchema.safeParse(overview.receipt).success).toBe(true);
    expect(ImageryOverviewReceiptSchema.safeParse({...overview.receipt,maximumZoom:13}).success).toBe(false);
    expect(ImageryOverviewReceiptSchema.safeParse({...overview.receipt,display:payload.input}).success).toBe(false);
    const source={sourceId:'fixture',sourceVersion:'2025',sourceSha256:parent.sourceSha256,acquiredAt:null,nativeResolutionMetres:.25,
      verticalDatum:null,attribution:'DGT',license:'CC BY 4.0'};
    const pack={policy:'resolution-first-v1',localPublicationRevision:'4',publications:[{revision:'3',source,receipt:parent,overview,
      offlineAllowed:true,redistributionAllowed:true}]};
    expect(FrozenPackImagerySchema.safeParse(pack).success).toBe(true);
    expect(FrozenPackImagerySchema.safeParse({...pack,localPublicationRevision:'3'}).success).toBe(false);
    expect(FrozenPackImagerySchema.safeParse({...pack,publications:[{...pack.publications[0],source:{...source,license:'analysis only'}}]}).success).toBe(false);
  });
});

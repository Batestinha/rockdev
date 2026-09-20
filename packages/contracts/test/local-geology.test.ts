import {describe,it,expect} from 'vitest';
import {selectGeologyContext,type GeologyContextUnit} from '../src/rockdev-geology-context.js';
import {geologyContains,offlineGeologyContext,OfflineGeologyRegionSchema} from '../src/geology-offline.js';
import {CartaReleaseSchema} from '../src/lneg-carta-release.js';
const coarse:GeologyContextUnit={unitId:'coarse',sourceId:'verified-200k',sourceSha256:'a'.repeat(64),name:'Limestone',lithology:'limestone',age:null,scaleDenominator:200000,boundary:false};
const provisional={...coarse,unitId:'38-B:1',sourceId:'local-carta:38-B',scaleDenominator:50000,interpretation:'PROVISIONAL' as const,uncertaintyMetres:25};
const geometry={type:'Polygon' as const,coordinates:[[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]],[[-8.8,38.2],[-8.8,38.8],[-8.2,38.8],[-8.2,38.2],[-8.8,38.2]]]};
describe('local carta qualification and frozen context',()=>{
  it('separates provisional 50k interpretation from a coarser verified reference',()=>{
    expect(selectGeologyContext([coarse,provisional])).toMatchObject({interpretation:'PROVISIONAL',units:[{unitId:'38-B:1'}],referenceUnits:[{unitId:'coarse'}]});
    const fine={...coarse,unitId:'fine',scaleDenominator:25000};
    expect(selectGeologyContext([coarse,provisional,fine])).toMatchObject({interpretation:'VERIFIED',units:[{unitId:'fine'}],referenceUnits:[]});
    expect(selectGeologyContext([coarse,{...provisional,interpretation:'UNKNOWN'}])).toMatchObject({status:'MISSING',interpretation:'UNKNOWN',referenceUnits:[{unitId:'coarse'}]});
  });
  it('retains hole boundaries, contact uncertainty and unknown gaps in an offline region',()=>{
    expect(geologyContains([-9,38.5],geometry)).toBe(true);
    expect(geologyContains([-8.8,38.5],geometry)).toBe(true);
    expect(geologyContains([-8.5,38.5],geometry)).toBe(false);
    const region=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',revision:'7',releaseId:null,manifestSha256:null,
      bounds:{west:-9,south:38,east:-8,north:39},units:[{unit:coarse,geometry},{unit:provisional,geometry}],sheets:[],sourceSnapshots:[]});
    expect(offlineGeologyContext(region,[-8.99999,38.5])).toMatchObject({boundaryUncertain:true,interpretation:'PROVISIONAL'});
    expect(offlineGeologyContext(region,[-8.5,38.5])).toMatchObject({status:'MISSING'});
    expect(()=>offlineGeologyContext(region,[-7,38.5])).toThrow(/outside/);
  });
  it('rejects scan qualification without verified content and a retained review report',()=>{
    const packet={schemaVersion:1,contract:'topomare.rockdev.local-cartas.v1',id:'4c1d8ce0-23dd-4dd4-a0ec-a624493e8d12',manifestSha256:'a'.repeat(64),createdAt:'2026-09-20T00:00:00Z',
      derivation:'LNEG_SHEET_DIGEST_V1',status:'DOCUMENTS',rankingAllowed:false,exclusionAllowed:false,regions:[],sheets:[{code:'38-B',title:'Setúbal',edition:'1994',year:1994,
        sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/38-B',status:'DOCUMENTS',originals:[],legend:[],footprint:null,alignmentErrorMetres:null,tiles:null,diagnostics:[]}]};
    expect(CartaReleaseSchema.safeParse(packet).success).toBe(true);
    expect(CartaReleaseSchema.safeParse({...packet,rankingAllowed:true}).success).toBe(false);
    expect(CartaReleaseSchema.safeParse({...packet,status:'VERIFIED',exclusionAllowed:true}).success).toBe(false);
  });
});

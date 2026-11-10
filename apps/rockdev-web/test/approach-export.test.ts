import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {ApproachCreateRequestV3Schema,createApproachRecordV3} from '@topomare/rockdev-contracts';
import {approachCoordinateDecimal,exportApproachGpx,parkingDrivingLinks,shareApproachFile} from '../src/approach-export.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,observedAt='2026-09-30T00:00:00Z';
function fixture(){
  const coordinates:[number,number][]=[[-9,38],[-8.999,38.0001],[-8.999,38.0001],[-8.998,38]],sectorId=id(1);
  const approach=createApproachRecordV3(id(2),ApproachCreateRequestV3Schema.parse({approachId:id(3),mutationId:id(4),observedAt,
    name:'Capitão & Caminho',parkingId:id(5),segments:[{segmentId:id(6),sections:[{mode:'FREE',coordinates}]}],
    paths:[{pathId:id(7),segmentIds:[id(6)],notes:'Keep <left>\nThen climb.'}],owners:[{sectorId,pathId:id(7)}]}));
  const parking={parkingId:id(5),name:'Parking & meeting',location:{type:'Point' as const,coordinates:coordinates[0]!},
    provenance:{source:'MANUAL' as const},placeIds:[sectorId],aggregateRevision:1,geometryRevision:1};
  return {approach,sectorId,parking,pathId:id(7),coordinates};
}
afterEach(()=>vi.unstubAllGlobals());
describe('local walking path export',()=>{
  it('preserves the exact ordered path, named waypoints, Unicode and XML escaping offline',async()=>{
    vi.stubGlobal('fetch',vi.fn(()=>{throw Error('Export must work offline');}));
    const f=fixture(),file=exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking),xml=await file.text();
    expect(file.type).toBe('application/gpx+xml');expect(file.name).toBe(`Capitao-Caminho-${f.sectorId.slice(0,8)}-${f.pathId.slice(0,8)}.gpx`);
    expect(xml).toContain('version="1.1"');expect(xml).toContain('Capitão &amp; Caminho');
    expect(xml).toContain('Keep &lt;left&gt;\nThen climb.');
    const vertices=[...xml.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"\/>/gu)].map(m=>[Number(m[2]),Number(m[1])]);
    // The exact stored traversal, including harmless repeated vertices; export never applies spur smoothing.
    expect(vertices).toEqual(f.approach.paths[0]!.coordinates);
    expect(xml.match(/<wpt /gu)).toHaveLength(2);
    expect(xml).toContain('<wpt lat="38" lon="-9"><name>Parking &amp; meeting</name></wpt>');
    expect(xml).toContain('<wpt lat="38" lon="-8.998"><name>Capitão &amp; Caminho arrival</name></wpt>');
    expect(approachCoordinateDecimal(1e-7)).toBe('0.0000001');
    expect(approachCoordinateDecimal(-1.25e-8)).toBe('-0.0000000125');
    expect(approachCoordinateDecimal(1e21)).toBe('1000000000000000000000');
    expect(()=>exportApproachGpx(f.approach,id(10),f.pathId,f.parking)).toThrow('complete current Sector');
    f.parking.location.coordinates=[-9.0001,38];
    expect(()=>exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking)).toThrow('exact parking');
    f.parking.location.coordinates=f.coordinates[0]!;f.approach.name='Bad\ud800';
    expect(()=>exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking)).toThrow('Unicode');
  });
  it('uses exact parking coordinates and driving modes in both map links',()=>{
    const links=parkingDrivingLinks([-9.0850001,38.4450001]),google=new URL(links.google),apple=new URL(links.apple);
    expect(google.origin).toBe('https://www.google.com');
    expect(Object.fromEntries(google.searchParams)).toEqual({api:'1',destination:'38.4450001,-9.0850001',travelmode:'driving'});
    expect(apple.origin).toBe('https://maps.apple.com');
    expect(Object.fromEntries(apple.searchParams)).toEqual({daddr:'38.4450001,-9.0850001',dirflg:'d'});
  });
  it('rejects an unresolved route instead of exporting its stale stored projection',()=>{
    const f=fixture(),points=f.coordinates;
    f.approach.segments[0]!.sections=[{mode:'FOLLOW',coordinates:points,anchors:[points[0]!,points.at(-1)!],
      network:{releaseId:'retained-fixture',manifestSha256:'a'.repeat(64)},radiusMetres:10,steps:[],
      connectors:[{mode:'FREE',coordinates:[points[0]!,[-8,39]]}]}];
    expect(()=>exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking)).toThrow('complete current Sector');
  });
  it('shares files where supported and downloads after unsupported or failed sharing',async()=>{
    const f=fixture(),file=exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking),click=vi.fn(),share=vi.fn();
    const link={click,remove:vi.fn(),href:'',download:'',hidden:false};
    vi.stubGlobal('document',{createElement:()=>link,body:{append:vi.fn()}});
    vi.stubGlobal('window',{setTimeout:()=>0});
    vi.stubGlobal('navigator',{share,canShare:()=>true});
    expect(await shareApproachFile(file)).toBe('SHARED');expect(share).toHaveBeenCalledWith({files:[file]});
    share.mockRejectedValueOnce(new DOMException('Cancelled','AbortError'));
    expect(await shareApproachFile(file)).toBe('CANCELLED');expect(click).not.toHaveBeenCalled();
    share.mockRejectedValueOnce(new DOMException('Unavailable','NotAllowedError'));
    expect(await shareApproachFile(file)).toBe('DOWNLOADED');expect(link.download).toBe(file.name);
    vi.stubGlobal('navigator',{});expect(await shareApproachFile(file)).toBe('DOWNLOADED');
    vi.stubGlobal('navigator',{share,canShare:()=>{throw Error('Unsupported');}});
    expect(await shareApproachFile(file)).toBe('DOWNLOADED');expect(click).toHaveBeenCalledTimes(3);
  });
  it.skipIf(!process.env.ROCKDEV_GPX_XSD_FILE)('validates GPX 1.1 against the official XSD',async()=>{
    const f=fixture(),file=exportApproachGpx(f.approach,f.sectorId,f.pathId,f.parking),directory=await mkdtemp(join(tmpdir(),'rockdev-gpx-'));
    try{const path=join(directory,'walking.gpx');await writeFile(path,await file.text());
      execFileSync('xmllint',['--nonet','--noout','--schema',process.env.ROCKDEV_GPX_XSD_FILE!,path],{stdio:'pipe'});
    }finally{await rm(directory,{recursive:true,force:true});}
  });
});

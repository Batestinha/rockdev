import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {lookup} from 'node:dns/promises';
import {acquireScanningSource,publicIpv4,publicSourceUrl,readPublicSource,type SourceRead} from '../src/rockdev/scanning-source-adapters.js';
import {canonicalJson} from '@topomare/rockdev-contracts';

vi.mock('node:dns/promises',()=>({lookup:vi.fn()}));
const polygon={type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,38]]]};
const feature=(id:string|number)=>({type:'Feature',id,geometry:polygon,properties:{name:`Area ${id}`,OBJECTID:id}});
const collection=(ids:Array<string|number>,extra:Record<string,unknown>={})=>({type:'FeatureCollection',features:ids.map(feature),...extra});
const document=(value:unknown)=>{const bytes=JSON.stringify(value);return {value,sha256:createHash('sha256').update(bytes).digest('hex'),byteSize:Buffer.byteLength(bytes)};};
const acquire=(key:string,read:SourceRead)=>acquireScanningSource({key,kind:'LIVE_SERVICE',config:{url:'https://source.example/items'}},new AbortController().signal,read);

describe('public source network boundary',()=>{
  it.each(['8.8.8.8','1.1.1.1','193.136.10.1','169.1.1.1','198.51.99.1','203.0.112.1'])('permits public IPv4 %s',address=>expect(publicIpv4(address)).toBe(true));
  it.each(['0.1.2.3','10.1.2.3','127.0.0.1','100.64.0.1','100.127.255.254','169.254.74.1','172.16.0.1','172.31.255.255',
    '192.168.8.163','192.0.0.1','192.0.2.1','192.88.99.1','198.18.0.1','198.19.0.1','198.51.100.1','203.0.113.1',
    '224.0.0.1','255.255.255.255','256.1.1.1','127.1','01.2.3.4','::1'])('rejects non-public IPv4 %s',address=>expect(publicIpv4(address)).toBe(false));
  it.each(['http://source.example/data','https://user:pass@source.example/data','https://source.example:8080/data','https://source.example/data#fragment'])
    ('rejects unsafe URL %s',url=>expect(()=>publicSourceUrl(url)).toThrow(/credential-free HTTPS/));
  it('rejects a host with any private DNS answer before opening a socket',async()=>{
    vi.mocked(lookup).mockResolvedValueOnce([{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]);
    await expect(readPublicSource(new URL('https://source.example/data'),new AbortController().signal)).rejects.toThrow(/public addresses/);
  });
  it('aborts even when DNS resolution has not returned',async()=>{
    vi.mocked(lookup).mockImplementationOnce(()=>new Promise(()=>{}));
    const controller=new AbortController(),pending=readPublicSource(new URL('https://source.example/data'),controller.signal);
    controller.abort(Error('shutdown'));
    await expect(pending).rejects.toThrow('shutdown');
  });
});

describe('dataset-independent source acquisition',()=>{
  it('records page digests and accepts detailed source rings beyond drawing-editor limits',async()=>{
    const points=Array.from({length:20_001},(_,i)=>[-9+0.01*Math.cos(i*2*Math.PI/20_001),38+0.01*Math.sin(i*2*Math.PI/20_001)]);
    points.push(points[0]!);
    const value=collection(['one']);value.features[0]!.geometry={type:'Polygon',coordinates:[points]};
    const result=await acquire('geojson-http',async()=>document(value));
    expect(result.features[0]!.geometry.coordinates[0]).toHaveLength(20_002);
    expect(result.acquisition).toEqual({kind:'HTTP',pages:[{url:'https://source.example/items',sha256:document(value).sha256,byteSize:document(value).byteSize}]});
  });
  it('requires stable feature IDs, not array positions',async()=>{
    const value={type:'FeatureCollection',features:[{type:'Feature',geometry:polygon,properties:{name:'Unnamed identifier'}}]};
    await expect(acquire('geojson-http',async()=>document(value))).rejects.toThrow(/stable identifier/);
  });
  it('rejects paginated data presented as a single complete file',async()=>{
    await expect(acquire('geojson-http',async()=>document(collection([1],{numberMatched:2})))).rejects.toThrow(/paginated/);
  });
  it('follows same-origin OGC pages and verifies the complete inventory',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document(collection([1],{numberMatched:2,numberReturned:1,links:[{rel:'next',href:'?page=2'}]})))
      .mockResolvedValueOnce(document(collection([2],{numberMatched:2,numberReturned:1})));
    const result=await acquire('ogc-api-features',read);
    expect(result.features.map(item=>item.id)).toEqual(['1','2']);expect(read.mock.calls[1]![0].href).toBe('https://source.example/items?page=2');
  });
  it.each([
    {numberMatched:2},
    {numberReturned:2},
    {exceededTransferLimit:true},
    {links:[{rel:'next',href:'https://elsewhere.example/items'}]},
    {links:[{rel:'next',href:'https://source.example/items'}]},
    {links:[{rel:'next',href:'?page=2'},{rel:'next',href:'?page=3'}]},
  ])('rejects incomplete or unsafe OGC pagination %j',async extra=>{
    await expect(acquire('ogc-api-features',async()=>document(collection([1],extra)))).rejects.toThrow();
  });
  it('rejects duplicate feature IDs across otherwise complete pages',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document(collection([1],{numberMatched:2,links:[{rel:'next',href:'?page=2'}]})))
      .mockResolvedValueOnce(document(collection([1],{numberMatched:2})));
    await expect(acquire('ogc-api-features',read)).rejects.toThrow(/unique/);
  });
  it('bounds cumulative acquisition bytes before accepting a snapshot',async()=>{
    const read:SourceRead=async()=>({...document(collection([1],{links:[{rel:'next',href:'?page=2'}]})),byteSize:65*1024**2});
    await expect(acquire('ogc-api-features',read)).rejects.toThrow(/budget/);
  });
  it('acquires ArcGIS by a counted ID inventory with bounded chunks and a final inventory check',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1,2]}))
      .mockResolvedValueOnce(document(collection([1,2])))
      .mockResolvedValueOnce(document({objectIds:[2,1]}))
      .mockResolvedValueOnce(document({count:2}));
    const result=await acquire('arcgis-feature-service',read);expect(result.features).toHaveLength(2);
    expect(read.mock.calls[2]![0].searchParams.get('objectIds')).toBe('1,2');
    expect(read.mock.calls[2]![0].searchParams.get('outSR')).toBe('4326');
  });
  it('rejects a truncated ArcGIS ID inventory',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1]}));
    await expect(acquire('arcgis-feature-service',read)).rejects.toThrow(/incomplete/);expect(read).toHaveBeenCalledTimes(2);
  });
  it('rejects a final count change even when an upstream cap hides the additional IDs',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1,2]}))
      .mockResolvedValueOnce(document(collection([1,2])))
      .mockResolvedValueOnce(document({objectIds:[1,2]}))
      .mockResolvedValueOnce(document({count:3}));
    await expect(acquire('arcgis-feature-service',read)).rejects.toThrow(/changed/);
  });
  it.each([{ids:[1,1]},{ids:[1,3]}])('rejects a changed or duplicate final ArcGIS inventory %j',async({ids})=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1,2]}))
      .mockResolvedValueOnce(document(collection([1,2])))
      .mockResolvedValueOnce(document({objectIds:ids}));
    await expect(acquire('arcgis-feature-service',read)).rejects.toThrow(/changed/);
  });
  it('never fetches an unknown adapter',async()=>{
    const read=vi.fn<SourceRead>();await expect(acquire('future-adapter',read)).rejects.toThrow(/not installed/);expect(read).not.toHaveBeenCalled();
  });
  it('preserves business IDs, designation and metadata while validating the independent ArcGIS OID inventory',async()=>{
    const value=collection([4981]);value.features[0]!.properties={...value.features[0]!.properties,GlobalID:'stable-monsanto',tipo:'ZEC'} as typeof value.features[number]['properties'];
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({name:'REFLOA',copyrightText:'ICNF'}))
      .mockResolvedValueOnce(document({count:1})).mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[4981]}))
      .mockResolvedValueOnce(document(value)).mockResolvedValueOnce(document({objectIds:[4981]})).mockResolvedValueOnce(document({count:1}));
    const result=await acquireScanningSource({key:'arcgis-feature-service',kind:'LIVE_SERVICE',config:{url:'https://source.example/layer',idProperty:'GlobalID',readMetadata:true}},new AbortController().signal,read);
    expect(result.features[0]).toMatchObject({id:'stable-monsanto',properties:{OBJECTID:4981,tipo:'ZEC'}});
    expect(result.acquisition.metadata).toEqual({name:'REFLOA',copyrightText:'ICNF'});
  });
  it('splits transfer-limited pages and streams verified batches with a normalized digest',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1,2]}))
      .mockResolvedValueOnce(document(collection([1],{exceededTransferLimit:true})))
      .mockResolvedValueOnce(document(collection([1]))).mockResolvedValueOnce(document(collection([2])))
      .mockResolvedValueOnce(document({objectIds:[1,2]})).mockResolvedValueOnce(document({count:2}));
    const batches:unknown[][]=[];
    const result=await acquireScanningSource({key:'arcgis-feature-service',kind:'LIVE_SERVICE',config:{url:'https://source.example/layer'}},
      new AbortController().signal,read,async batch=>{batches.push(batch);});
    expect(batches.map(b=>b.length)).toEqual([1,1]);expect(result.features).toEqual([]);
    expect(result.staged).toEqual({featureCount:2,normalizedSha256:createHash('sha256').update(batches.flat().map(f=>canonicalJson(f)+'\n').join('')).digest('hex')});
  });
  it('does not accept ArcGIS error documents as empty or complete data',async()=>{
    await expect(acquire('arcgis-feature-service',async()=>document({error:{code:400,message:'Query failed'}}))).rejects.toThrow(/error response/);
  });
  it('supports an explicitly bounded complete-query layer without sacrificing its ID proof',async()=>{
    const read=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:2}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:[1,2]}))
      .mockResolvedValueOnce(document(collection([1,2]))).mockResolvedValueOnce(document({objectIds:[1,2]})).mockResolvedValueOnce(document({count:2}));
    const adapter={key:'arcgis-feature-service',kind:'LIVE_SERVICE' as const,config:{url:'https://source.example/points',queryMode:'ALL_FEATURES'}};
    expect((await acquireScanningSource(adapter,new AbortController().signal,read)).features).toHaveLength(2);
    expect(read.mock.calls[2]![0].searchParams.get('where')).toBe('1=1');
    expect(read.mock.calls[2]![0].searchParams.has('objectIds')).toBe(false);
    const oversized=vi.fn<SourceRead>().mockResolvedValueOnce(document({count:501}))
      .mockResolvedValueOnce(document({objectIdFieldName:'OBJECTID',objectIds:Array.from({length:501},(_,i)=>i)}));
    await expect(acquireScanningSource(adapter,new AbortController().signal,oversized)).rejects.toThrow(/500-feature/);
    expect(oversized).toHaveBeenCalledTimes(2);
  });
});

import {describe,expect,it,vi} from 'vitest';
import {readScanningSourceFile} from '../src/scanning-source-file.js';

const geometry={type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,38]]]};
const document={type:'FeatureCollection',features:[{type:'Feature',geometry,properties:{code:'unique-area',label:'Custom administrative area'}}]};
const file=(value:unknown)=>new File([JSON.stringify(value)],'source.geojson',{type:'application/geo+json'});
describe('structured source file import',()=>{
  it('uses configured stable identities and names and retains acquisition evidence',async()=>{
    const selected=file(document),result=await readScanningSourceFile(selected,{idProperty:'code',nameProperty:'label'});
    expect(result.features[0]).toMatchObject({id:'unique-area',name:'Custom administrative area',geometry});
    expect(result.acquisition).toEqual({kind:'FILE',name:'source.geojson',byteSize:selected.size,sha256:result.sha256});
  });
  it('rejects absent IDs instead of inventing an index identity',async()=>{
    await expect(readScanningSourceFile(file(document),{})).rejects.toThrow(/stable identifier/);
  });
  it('rejects duplicate IDs and incomplete feature collections',async()=>{
    await expect(readScanningSourceFile(file({...document,features:[...document.features,...document.features]}),{idProperty:'code'})).rejects.toThrow(/unique/);
    await expect(readScanningSourceFile(file({...document,numberMatched:2}),{idProperty:'code'})).rejects.toThrow(/incomplete/);
  });
  it('enforces the byte budget before reading the file',async()=>{
    const text=vi.fn();await expect(readScanningSourceFile({size:33*1024**2,text} as unknown as File,{})).rejects.toThrow(/32 MiB/);
    expect(text).not.toHaveBeenCalled();
  });
});

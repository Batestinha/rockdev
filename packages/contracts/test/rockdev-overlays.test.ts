import {describe,expect,it} from 'vitest';
import {ICNF_OVERLAY_SOURCES,ScanningDatasetPreviewRequestSchema,OverlayObjectRefSchema,ScanningSelectionCommandSchema} from '../src/index.js';
describe('thematic source and object contract',()=>{
  it('keeps source scopes distinct and preserves designation fields in the working habitats feed',()=>{
    expect(ICNF_OVERLAY_SOURCES).toHaveLength(18);
    expect(new Set(ICNF_OVERLAY_SOURCES.map(d=>d.url)).size).toBe(18);
    expect(ICNF_OVERLAY_SOURCES.find(d=>d.key==='icnf.natura-habitats')!.url).toContain('/SIC/MapServer/0');
    expect(ICNF_OVERLAY_SOURCES.find(d=>d.key==='icnf.refloa-rf')!.idProperty).toBe('GlobalID');
    expect(ICNF_OVERLAY_SOURCES.find(d=>d.key==='icnf.prof-subregions')!.idProperty).toBe('id');
    expect(ICNF_OVERLAY_SOURCES.find(d=>d.key==='icnf.peap-points')!.queryMode).toBe('ALL_FEATURES');
    expect(ICNF_OVERLAY_SOURCES.filter(d=>!d.publicationAllowed).map(d=>d.key)).toEqual(['icnf.zif']);
    expect(ICNF_OVERLAY_SOURCES.filter(d=>!d.selectable).map(d=>d.key)).toEqual(['icnf.peap-points']);
  });
  it('binds preview requests to either retained items or a whole snapshot, with a target revision',()=>{
    const id='10000000-0000-4000-8000-000000000001',wholeDataset={sourceId:id,snapshotId:id};
    const objects=[{kind:'SOURCE',sourceId:id,snapshotId:id,featureId:'a'}];
    const valid=(body:unknown)=>ScanningDatasetPreviewRequestSchema.safeParse(body).success;
    expect(valid({wholeDataset})).toBe(true);expect(valid({objects})).toBe(true);
    expect(valid({wholeDataset,objects})).toBe(false);expect(valid({})).toBe(false);
    expect(valid({objects,selectionId:id})).toBe(false);
    expect(valid({objects,selectionId:id,expectedRevision:1})).toBe(true);
    expect(valid({objects,geometry:{type:'Polygon',coordinates:[]}})).toBe(false);
  });
  it('rejects unversioned references and client-supplied scan geometry in object commands',()=>{
    const id='10000000-0000-4000-8000-000000000001',ref={kind:'SOURCE',sourceId:id,featureId:'arrabida'};
    expect(OverlayObjectRefSchema.safeParse(ref).success).toBe(false);
    const body={action:'ADD_OBJECTS',requestId:id,selectionId:id,expectedRevision:1,objects:[{...ref,snapshotId:id}]};
    expect(ScanningSelectionCommandSchema.safeParse(body).success).toBe(true);
    expect(ScanningSelectionCommandSchema.safeParse({...body,geometry:{type:'Polygon',coordinates:[]}}).success).toBe(false);
    expect(OverlayObjectRefSchema.safeParse({kind:'GEOLOGY',releaseId:id,collectionId:'c',featureId:'f'}).success).toBe(false);
  });
});

import {createHash,randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {attachedBoulderConfiguration} from '../src/discovery-history.js';
import {DiscoveryTrainingSnapshotSchema,RetainedDiscoveryTrainingSnapshotSchema,currentDiscoveryTrainingSnapshot,currentDiscoveryAnnotations} from '../src/rockdev-discovery-learning.js';

describe('retained boulder evidence',()=>{
  it('reads old training labels without changing the original artifact or admitting new retired labels',()=>{
    const snapshot={schemaVersion:1,contract:'topomare.rockdev.discovery-training-snapshot.v1',snapshotId:randomUUID(),
      cutoffAt:'2026-11-14T00:00:00Z',modality:'LIDAR',candidateKinds:['BOULDER','LOW_CLIFF'],scenes:[{
        sceneId:'retained',areaId:'area',spatialGroup:'frozen-group',partition:'TRAIN',modality:'LIDAR',sourceId:'source',sourceSha256:'a'.repeat(64),
        annotationSha256:'b'.repeat(64),raster:{key:'retained.tif',sha256:'c'.repeat(64),byteSize:100,mediaType:'image/tiff'},
        window:{column:0,row:0,width:32,height:32},fullyReviewed:false,reviewedRegions:[],
        annotations:[{observationId:randomUUID(),objectId:randomUUID(),revision:1,kind:'LOW_CLIFF',presence:true,box:[1,2,4,6]}],
      }]};
    const original=JSON.stringify(snapshot),digest=createHash('sha256').update(original).digest('hex');
    expect(DiscoveryTrainingSnapshotSchema.safeParse(snapshot).success).toBe(false);
    expect(RetainedDiscoveryTrainingSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    const current=currentDiscoveryTrainingSnapshot(snapshot);
    expect(current.candidateKinds).toEqual(['BOULDER']);
    expect(current.scenes[0]!.annotations[0]!.kind).toBe('BOULDER');
    expect(current.scenes[0]!.annotations[0]!.objectId).toBe(snapshot.scenes[0]!.annotations[0]!.objectId);
    expect(createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')).toBe(digest);
    const {fullyReviewed,reviewedRegions,annotations}=snapshot.scenes[0]!;
    expect(currentDiscoveryAnnotations({fullyReviewed,reviewedRegions,annotations}).annotations[0]!.kind).toBe('BOULDER');
  });
  it('preserves old height bounds and refuses contradictory replacements',()=>{
    const original={minimumLowCliffHeightMetres:2,maximumLowCliffHeightMetres:5};
    expect(attachedBoulderConfiguration(original)).toEqual({minimumAttachedBoulderHeightMetres:2,maximumAttachedBoulderHeightMetres:5});
    expect(original.maximumLowCliffHeightMetres).toBe(5);
    expect(()=>attachedBoulderConfiguration({...original,maximumAttachedBoulderHeightMetres:10})).toThrow('Conflicting');
  });
});

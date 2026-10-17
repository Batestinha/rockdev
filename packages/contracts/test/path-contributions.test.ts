import {describe,it,expect} from 'vitest';
import {TrailCreateRequestSchema,TrailUpdateRequestSchema,createTrailRecord} from '../src/rockdev-trails.js';
import {ApproachIdentityPatchV3Schema} from '../src/rockdev-access-v3.js';
import {buildOsmDiff,osmFeatureTags,type OsmFeature,type OsmReviewInput} from '../src/osm-contributions.js';
import {pathReadiness} from '../src/path-evidence.js';
import {traversePath} from '../src/approach-network.js';
const id='11111111-1111-4111-8111-111111111111',at='2026-10-17T12:00:00.000Z';
const feature:OsmFeature={featureKey:'path:'+id,revision:1,preset:'PATH',coordinates:[[-9,38],[-8.999,38.001]],metadata:{schemaVersion:1,segmentId:id,revision:1,classification:'PHYSICAL_PATH',
 sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'GPS',surveyedAt:'2026-10-17',notes:'private note',photoIds:[]},attributes:{highway:'path'},derivedFrom:[]}};
const review:OsmReviewInput={expectedRevision:1,comment:'Surveyed an existing footpath',publicRelease:true,target:null,junctions:[],tagChanges:{}};
describe('optional path names and contribution facts',()=>{
 it('normalizes omitted and blank create names, distinguishes patch omission from clearing',()=>{
  const fields={trailId:id,mutationId:id,observedAt:at,notes:'',difficulty:null,geometry:{type:'LineString',coordinates:feature.coordinates}};
  for(const name of [undefined,'  ',null])expect(TrailCreateRequestSchema.parse({...fields,...(name===undefined?{}:{name})}).name).toBeNull();
  const {trailId:_,...rest}=fields;expect(TrailUpdateRequestSchema.parse({...rest,expectedRevision:1})).not.toHaveProperty('name');
  expect(TrailUpdateRequestSchema.parse({...rest,expectedRevision:1,name:''}).name).toBeNull();
  expect(ApproachIdentityPatchV3Schema.parse({mutationId:id,observedAt:at,expectedIdentityRevision:1,name:' ',ownerContext:[]}).name).toBeNull();
  expect(ApproachIdentityPatchV3Schema.safeParse({mutationId:id,observedAt:at,expectedIdentityRevision:1,ownerContext:[]}).success).toBe(false);
 });
 it('exports actual physical facts without internal labels, private notes or inferred access',()=>{
  const tags=osmFeatureTags(feature);expect(tags).toEqual({highway:'path'});
  const diff=buildOsmDiff(feature,review,[]);expect(diff).toContain('<way id="-3"');expect(diff).not.toContain('name=');expect(diff).not.toContain('private note');expect(diff).not.toContain('access');
 });
 it('only reuses explicitly selected nodes, preserving real topology and unrelated target tags',()=>{
  const nodes=[{type:'node' as const,id:12,version:4,lon:-9,lat:38},{type:'node' as const,id:13,version:2,lon:-8.999,lat:38.001}];
  expect(buildOsmDiff(feature,review,nodes)).not.toContain('ref="12"');
  expect(buildOsmDiff(feature,{...review,junctions:[{vertex:0,nodeId:12}]},nodes)).toContain('ref="12"');
  const existing=[...nodes,{type:'way' as const,id:24,version:7,nodes:[12,13],tags:{highway:'path',bridge:'yes',name:'Real path'}}];
  const diff=buildOsmDiff(feature,{...review,target:{type:'way',id:24},tagChanges:{surface:'rock'}},existing);
  expect(diff).toContain('version="7"');expect(diff).toContain('k="bridge" v="yes"');expect(diff).toContain('k="name" v="Real path"');expect(diff).not.toContain('<create>');
 });
 it('keeps unknown and blocked sources ineligible; reversing or selecting a portion preserves pinned endpoints',()=>{
  expect(pathReadiness(feature.metadata)).toEqual([]);
  expect(pathReadiness({...feature.metadata,sources:[{...feature.metadata.sources[0]!,sourceId:'google-photorealistic',permission:'BLOCKED'}]}).length).toBeGreaterThan(0);
  const forward=traversePath(feature.coordinates,{fromFraction:0,toFraction:.5});expect(forward[0]).toEqual(feature.coordinates[0]);
  expect(traversePath(feature.coordinates,{fromFraction:.5,toFraction:0})).toEqual([...forward].reverse());
 });
 it('does not automatically label climbing potential as an actual climbing feature',()=>{
  expect(osmFeatureTags({...feature,preset:'ROCK',coordinates:[[-9,38]]})).toEqual({natural:'stone'});
  expect(osmFeatureTags({...feature,preset:'CLIMBING_BOULDER',coordinates:[[-9,38]]})).toMatchObject({natural:'stone',sport:'climbing'});
 });
});

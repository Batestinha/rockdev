import {z} from 'zod';
import {UuidSchema,GeoJsonPointSchema} from './common.js';
import {RockdevGeoJsonPolygonSchema} from './rockdev-map.js';
import {ScannerDetectorIdSchema} from './scanner-detectors.js';
export const ScannerBenchmarkObservationV1Schema=z.object({id:UuidSchema,
  detectors:z.array(ScannerDetectorIdSchema).min(1).max(7),scope:z.enum(['FEATURE','AREA']),presence:z.boolean(),
  geometry:RockdevGeoJsonPolygonSchema.nullable(),location:GeoJsonPointSchema.nullable(),
  provenance:z.object({origin:z.enum(['FIELD','SOURCE','USER_ASSERTION','SCANNER']),scannerDerived:z.boolean(),
    sourceReference:z.string().min(1).max(2000),positionalAccuracyMetres:z.number().nonnegative().nullable()}).strict(),
}).strict();
export const ScannerBenchmarkManifestV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.scanner-benchmark.v1'),
  id:UuidSchema,name:z.string().trim().min(1).max(240),
  cases:z.array(z.object({id:z.string().min(1).max(240),spatialGroup:z.string().min(1).max(240),
    partition:z.enum(['TRAIN','VALIDATION','TEST','BUFFER']),coverage:RockdevGeoJsonPolygonSchema.nullable(),
    fullyReviewedCoverage:z.boolean(),reviewedDetectors:z.array(ScannerDetectorIdSchema).max(7),
    observations:z.array(ScannerBenchmarkObservationV1Schema).max(1000)}).strict()).min(1).max(500),
}).strict().superRefine((v,c)=>{
  const groups=new Map<string,string>(),ids=new Set<string>(),observations=new Set<string>();
  for(const item of v.cases){
    if(ids.has(item.id))c.addIssue({code:'custom',message:'Benchmark case identities must be unique'});ids.add(item.id);
    if(groups.has(item.spatialGroup)&&groups.get(item.spatialGroup)!==item.partition)c.addIssue({code:'custom',message:'A geographic group cannot cross partitions'});
    groups.set(item.spatialGroup,item.partition);
    for(const o of item.observations){
      if(observations.has(o.id))c.addIssue({code:'custom',message:'A field observation can appear only once in a benchmark'});observations.add(o.id);
      if(o.detectors.some(d=>(['COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK'].includes(d)?'AREA':'FEATURE')!==o.scope))
        c.addIssue({code:'custom',message:'Observation scope must agree with the detector qualification unit'});
    }
    if(item.fullyReviewedCoverage&&(!item.coverage||item.observations.some(o=>!o.geometry||o.provenance.scannerDerived||o.provenance.origin!=='FIELD')))
      c.addIssue({code:'custom',message:'Fully reviewed coverage requires field-survey geometry independent of scanner predictions'});
  }
});
export type ScannerBenchmarkManifestV1=z.infer<typeof ScannerBenchmarkManifestV1Schema>;

import {z} from 'zod';
import {Sha256Schema,IsoDateTimeSchema,UuidSchema} from './common.js';
/** WEATHERED_BEDROCK was removed on 2026-11-12: LiDAR cannot tell bare rock from other terrain (user decision); exposed
 * bedrock comes from OpenStreetMap only. It was never qualified or activated and produced no candidate. */
export const SCANNER_DETECTORS=['STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','CLIFF_FACES'] as const;
export const ScannerDetectorIdSchema=z.enum(SCANNER_DETECTORS);
export const SCANNER_MODULAR_POLICY='modular-climbing-features-v1';
export const ScannerDetectionEvidenceV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.scanner-detection-evidence.v1'),
  policy:z.literal(SCANNER_MODULAR_POLICY),scope:z.enum(['FEATURE','AREA']),
  detectors:z.array(ScannerDetectorIdSchema).min(1).max(SCANNER_DETECTORS.length),
  pathways:z.array(z.enum(['DIRECT','ENVIRONMENT'])).min(1).max(2),
  observation:z.enum(['OBSERVED_GEOMETRY','INFERRED_ENVIRONMENT','MIXED']),
  evaluation:z.object({heightFit:z.number().min(0).max(1).nullable(),faceWidthMetres:z.number().nonnegative().nullable(),
    faceContinuity:z.number().min(0).max(1).nullable(),landing:z.enum(['MEASURED','UNRESOLVED']),
    featureConcentration:z.number().nonnegative().nullable(),geometryConfidence:z.number().min(0).max(1),
    access:z.literal('UNKNOWN')}).strict(),
  sourceSupport:z.object({eligiblePoints:z.number().int().nonnegative(),facePoints:z.number().int().nonnegative(),
    vegetationFraction:z.number().min(0).max(1),extent:z.enum(['OBSERVED','PARTIAL','INFERRED']),
    height:z.enum(['ESTIMATED','LOWER_BOUND','UNKNOWN'])}).strict(),
  qualification:z.record(ScannerDetectorIdSchema,Sha256Schema),
}).strict().superRefine((v,c)=>{
  if(new Set(v.detectors).size!==v.detectors.length||v.detectors.some(d=>!v.qualification[d]))c.addIssue({code:'custom',message:'Every detector must bind its own qualification receipt'});
  const environment=v.detectors.some(d=>d==='ROCKFALL_RECEIVING');
  const direct=v.detectors.some(d=>d!=='ROCKFALL_RECEIVING');
  if(environment!==v.pathways.includes('ENVIRONMENT')||direct!==v.pathways.includes('DIRECT'))c.addIssue({code:'custom',message:'Pathways must agree with contributing detectors'});
});
export type ScannerDetectionEvidenceV1=z.infer<typeof ScannerDetectionEvidenceV1Schema>;
export const ScannerDetectorSelectionV1Schema=z.object({policy:z.literal(SCANNER_MODULAR_POLICY),
  shadow:z.boolean().default(false),algorithmSha256:Sha256Schema,
  qualification:z.record(ScannerDetectorIdSchema,Sha256Schema)}).strict()
  .refine(v=>Object.keys(v.qualification).length>0,'Select at least one independently qualified detector');
export const ScannerQualificationV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.scanner-qualification.v1'),
  detector:ScannerDetectorIdSchema,policy:z.literal(SCANNER_MODULAR_POLICY),algorithmSha256:Sha256Schema,
  benchmarkSha256:Sha256Schema,configurationSha256:Sha256Schema,reviewedBy:UuidSchema,reviewedAt:IsoDateTimeSchema,
  qualificationUnit:z.enum(['FEATURE','AREA']),positiveExamples:z.number().int().nonnegative(),negativeExamples:z.number().int().nonnegative(),
  geographicGroups:z.number().int().nonnegative(),separationMetres:z.number().nonnegative(),
  precision:z.number().min(0).max(1),recall:z.number().min(0).max(1),
  partitionMetrics:z.object({VALIDATION:z.object({truePositives:z.number().int().nonnegative(),falsePositives:z.number().int().nonnegative(),falseNegatives:z.number().int().nonnegative()}).strict(),
    TEST:z.object({truePositives:z.number().int().nonnegative(),falsePositives:z.number().int().nonnegative(),falseNegatives:z.number().int().nonnegative()}).strict()}).strict(),
  maximumPeakRssMiB:z.number().positive(),maximumWindowSeconds:z.number().positive(),
  independentFieldEvidence:z.boolean(),fullyReviewedCoverage:z.boolean(),passed:z.boolean(),reasons:z.array(z.string().min(1).max(240)).max(40),
}).strict();
export const ScannerDetectorStatusV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.scanner-detector-status.v1'),
  policy:z.literal(SCANNER_MODULAR_POLICY),detectors:z.array(z.object({id:ScannerDetectorIdSchema,
    enabled:z.boolean(),qualificationSha256:Sha256Schema.nullable(),qualification:ScannerQualificationV1Schema.nullable()}).strict()).length(SCANNER_DETECTORS.length)}).strict();

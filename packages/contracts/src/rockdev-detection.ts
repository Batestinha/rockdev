// Portable detection: what the schedule's interface accepts. See services/api/src/rockdev/detection-schedule.ts.
import {z} from 'zod';
import {UuidSchema} from './common.js';

export const DETECTION_CONTRACT='topomare.rockdev.detection.v1' as const;
const Position=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
const Ring=z.array(Position).min(4).max(2000);
/** The ground someone selected: one outline or several, longitude first. */
export const DetectionAreaSchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('Polygon'),coordinates:z.array(Ring).min(1).max(20)}).strict(),
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(Ring).min(1).max(20)).min(1).max(50)}).strict()]);
export type DetectionArea=z.infer<typeof DetectionAreaSchema>;
export const DetectionCellStateSchema=z.enum(['WAITING','RUNNING','COMPLETED','FAILED','SUPERSEDED','CANCELLED']);
/**
 * How processing stands for a piece of ground and one detector. Besides the states of the work itself: there is no
 * data of the right kind (UNAVAILABLE_DATA), there is but it is too poor for this detector (INSUFFICIENT_QUALITY),
 * the data qualifies but this installation has nothing that can run the detector on it (NOT_RUNNABLE), or the
 * dataset is processed by the national scanner, which keeps its own queue (EXTERNAL).
 */
export const DetectionStateSchema=z.enum(['UNAVAILABLE_DATA','INSUFFICIENT_QUALITY','NOT_RUNNABLE','EXTERNAL','WAITING','RUNNING','COMPLETED','FAILED','SUPERSEDED']);
export const DetectionOverviewRequestSchema=z.object({geometry:DetectionAreaSchema}).strict();
export const DetectionPriorityRequestSchema=z.object({mutationId:UuidSchema,geometry:DetectionAreaSchema,note:z.string().trim().max(500).default('')}).strict();
export const DetectionPlanActionSchema=z.object({mutationId:UuidSchema,action:z.enum(['PAUSE','RESUME','CANCEL','REPROCESS'])}).strict();
export const DetectionControlsRequestSchema=z.object({expectedRevision:z.number().int().positive(),paused:z.boolean(),cellsPerHour:z.number().int().min(1).max(100_000)}).strict();
export const DetectionCoverageQuerySchema=z.object({west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-90).max(90),east:z.coerce.number().min(-180).max(180),
  north:z.coerce.number().min(-90).max(90),limit:z.coerce.number().int().min(1).max(4000).default(2000)}).strict();
